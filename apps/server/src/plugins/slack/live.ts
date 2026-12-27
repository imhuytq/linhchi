import { SocketModeClient } from "@slack/socket-mode";
import { errorKind, type Heard, type Hit, log } from "../../plugin.ts";

/** The parts of Slack's client that are used, so tests can do without a connection. */
export interface LiveClient {
	// biome-ignore lint/suspicious/noExplicitAny: the shape depends on the event.
	on(event: string, listener: (value: any) => void): unknown;
	start(): Promise<unknown>;
	disconnect(): Promise<unknown>;
}

const SECOND = 1000;
const MAX_PAUSE = 10 * 60 * SECOND;
const KINDS: Record<string, Hit["kind"]> = { im: "dm", mpim: "group", channel: "channel", group: "channel" };
/** Everything else, such as an edit or someone joining, is not a new message. */
const NEW = [undefined, "thread_broadcast", "file_share", "me_message", "bot_message"];
const TS = /^\d{10}\.\d{6}$/;

/** Undefined when it is not a new message. */
export function liveMessage(event: Record<string, unknown> | undefined, me: string): Heard | undefined {
	const { type, subtype, channel, channel_type, ts, thread_ts, user, bot_id, text } = event ?? {};
	const kind = KINDS[String(channel_type)];
	if (type !== "message" || !NEW.includes(subtype as string | undefined) || !kind) return undefined;
	if (typeof channel !== "string" || typeof ts !== "string" || !TS.test(ts)) return undefined;
	return {
		channel,
		kind,
		ts,
		thread: typeof thread_ts === "string" && TS.test(thread_ts) && thread_ts !== ts ? thread_ts : undefined,
		mine: user === me,
		bot: !!bot_id || subtype === "bot_message",
		text: typeof text === "string" ? text : "",
		mentionsOwner: typeof text === "string" && text.includes(`<@${me}>`),
	};
}

/** Slack's client logs whole messages at some levels, and addresses that let anyone connect. */
const silent = {
	debug() {},
	info() {},
	warn() {},
	error() {},
	setLevel() {},
	setName() {},
	getLevel: () => "error" as never,
};

/** Its own reconnecting is off: when that fails, the error reaches nobody and ends the whole program. */
const connection = (appToken: string): LiveClient =>
	new SocketModeClient({
		appToken,
		autoReconnectEnabled: false,
		logger: silent,
		clientOptions: { retryConfig: { retries: 0 }, rejectRateLimitedCalls: true, timeout: 20 * SECOND },
	});

/** Slack tells at once when a message arrives, over a connection that this program opens. */
export class SlackLive {
	readonly #open: () => LiveClient;
	readonly #me: () => Promise<string>;
	#hear: (message: Heard) => void = () => {};
	#client: LiveClient | undefined;
	#connectedAt: Date | undefined;
	#timer: NodeJS.Timeout | undefined;
	#failures = 0;

	/** `me`: the owner's id, asked once for each connection. */
	constructor(appToken: string, me: () => Promise<string>, open = () => connection(appToken)) {
		this.#me = me;
		this.#open = open;
	}

	/** Since when nothing was missed; undefined while there is no connection. */
	since(): Date | undefined {
		return this.#connectedAt;
	}

	/** Keeps a connection open until stop(). */
	start(hear: (message: Heard) => void): void {
		this.#hear = hear;
		if (!this.#client && !this.#timer) void this.#connect();
	}

	async stop(): Promise<void> {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		const client = this.#client;
		this.#client = undefined;
		this.#connectedAt = undefined;
		// Without an answer from the other side, leaving must not take forever.
		if (client)
			await Promise.race([
				client.disconnect().catch(() => {}),
				new Promise((resolve) => setTimeout(resolve, 2 * SECOND).unref()),
			]);
	}

	async #connect(): Promise<void> {
		this.#timer = undefined;
		const client = this.#open();
		this.#client = client;
		const me = this.#me();
		me.catch(() => {}); // start() below waits for it too
		client.on("slack_event", ({ ack, type, body }) => {
			// At once, or Slack sends it again. What is lost after this is found by the next search.
			ack?.()?.catch?.(() => {});
			if (type !== "events_api") return;
			me.then((id) => {
				const message = liveMessage(body?.event, id);
				if (message && this.#client === client) this.#hear(message);
			}).catch(() => {});
		});
		client.on("disconnected", () => this.#lost(client));
		try {
			await me;
			await client.start();
			if (this.#client !== client) return;
			this.#connectedAt = new Date();
			this.#failures = 0;
			log("slack.live", { connected: true });
		} catch (error) {
			this.#lost(client, error);
		}
	}

	/** Slack ends every connection after some hours, so this is normal. */
	#lost(client: LiveClient, error?: unknown): void {
		if (this.#client !== client) return;
		this.#client = undefined;
		this.#connectedAt = undefined;
		const pause = Math.min(SECOND * 2 ** this.#failures++, MAX_PAUSE);
		const code = (error as { data?: { error?: unknown } } | undefined)?.data?.error;
		log("slack.live", {
			connected: false,
			...(error ? { error: typeof code === "string" ? code : errorKind(error) } : {}),
			retryInSeconds: pause / SECOND,
		});
		this.#timer = setTimeout(() => void this.#connect(), pause);
	}
}
