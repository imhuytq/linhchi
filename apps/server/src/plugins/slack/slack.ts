import { type CatalogTool, type Hit, type Image, type Inbox, type InboxMessage, PlaceGone } from "../../plugin.ts";
import { isAnswer, linkedMessages, plainText } from "./text.ts";
import { words } from "./words.ts";

export interface SlackFile {
	name?: string;
	mimetype?: string;
	thumb_720?: string;
	url_private?: string;
}
export interface SlackMessage {
	ts: string;
	thread_ts?: string;
	user?: string;
	bot_id?: string;
	subtype?: string;
	text?: string;
	files?: SlackFile[];
	/** Previews of links, and messages passed on from elsewhere. */
	attachments?: { text?: string; fallback?: string; title?: string; author_name?: string }[];
	reactions?: { name: string; users?: string[] }[];
}

/** The messages in one page of Slack's search results, which come as text written for a model. */
export function parseHits(results: string, me: string): Hit[] {
	return results
		.split(/^### Result \d+ of \d+$/m)
		.slice(1)
		.flatMap((block) => {
			// Only the lines above the message itself: its text could imitate them.
			const head = /^[\s\S]*?^Permalink: .*$/m.exec(block)?.[0] ?? "";
			const channel = /^Channel: (.*) \(ID: ([CDG][A-Z0-9]+)\)/m.exec(head);
			const from = /^From: .*\(ID: (\w+)\)(.*)$/m.exec(head);
			const ts = /^Message_ts: (\d{10}\.\d{6})$/m.exec(head)?.[1];
			if (!channel || !from || !ts) return [];
			const thread = /[?&]thread_ts=(\d{10}\.\d{6})/.exec(head)?.[1];
			return [
				{
					channel: channel[2]!,
					kind: channel[1] === "DM" ? "dm" : channel[1] === "Group DM" ? "group" : "channel",
					ts,
					thread,
					mine: from[1] === me,
					bot: from[2]!.includes("[BOT]"),
				} satisfies Hit,
			];
		});
}

/** The conversation is not there for the owner any more. */
const GONE = ["channel_not_found", "thread_not_found", "not_in_channel", "message_not_found", "missing_scope"];
const isGone = (error: unknown) => GONE.includes(String((error as { code?: unknown }).code));
const gone = (error: unknown): never => {
	throw isGone(error) ? new PlaceGone() : error;
};
/** Everything else, such as someone joining, is not a message by a person. */
const KEPT = ["thread_broadcast", "file_share", "me_message", "bot_message"];
/** The key is refused, so only a new one helps. */
const REFUSED = ["invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired"];
export const isRefused = (error: unknown) => REFUSED.includes(String((error as { code?: unknown }).code));

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const MAX_PAGES = 30;

/** Reads Slack as the owner. Finding what is new takes one search a minute; asking all conversations would take hundreds. */
export class Slack implements Pick<Inbox, "owner" | "place" | "link" | "discover" | "read" | "message" | "images"> {
	readonly service = "Slack";
	readonly #token: string;
	readonly #search: () => CatalogTool | undefined;
	readonly #fetch: typeof fetch;
	readonly #names = new Map<string, Promise<string>>();
	#me: Promise<{ id: string; url: string }> | undefined;

	constructor(token: string, search: () => CatalogTool | undefined, fetchFn: typeof fetch = fetch) {
		this.#token = token;
		this.#search = search;
		this.#fetch = fetchFn;
	}

	// biome-ignore lint/suspicious/noExplicitAny: the shape depends on the method.
	async #call(method: string, query: Record<string, string> = {}): Promise<any> {
		for (let attempt = 0; ; attempt++) {
			const response = await this.#fetch(`https://slack.com/api/${method}?${new URLSearchParams(query)}`, {
				headers: { authorization: `Bearer ${this.#token}` },
				redirect: "error",
				signal: AbortSignal.timeout(20_000),
			});
			if (response.status === 429 && attempt < 2) {
				const wait = Math.min(Number(response.headers.get("retry-after")) || 5, 30);
				await new Promise((resolve) => setTimeout(resolve, wait * 1000));
				continue;
			}
			const body = await response.json();
			if (!body.ok) throw Object.assign(new Error("Slack refused"), { code: String(body.error) });
			return body;
		}
	}

	#remember<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
		const known = cache.get(key);
		if (known) return known;
		const loading = load();
		cache.set(key, loading);
		loading.catch(() => cache.delete(key));
		return loading;
	}

	/** The owner's id, and the address of the workspace. */
	me(): Promise<{ id: string; url: string }> {
		this.#me ??= this.#call("auth.test").then(
			(r) => ({ id: r.user_id, url: r.url }),
			(error) => {
				this.#me = undefined;
				throw error;
			},
		);
		return this.#me;
	}

	async owner(): Promise<string> {
		return this.person((await this.me()).id);
	}

	person(id: string): Promise<string> {
		return this.#remember(this.#names, id, async () => {
			const { user } = await this.#call("users.info", { user: id });
			return user.profile?.display_name || user.real_name || user.name || id;
		});
	}

	/** What the owner would call the conversation. */
	place(channel: string): Promise<string> {
		return this.#remember(this.#names, channel, async () => {
			const { channel: info } = await this.#call("conversations.info", { channel }).catch((error) => {
				if (isGone(error)) return { channel: { name: channel } };
				throw error;
			});
			if (info.is_im) return words().dm(await this.person(info.user));
			if (!info.is_mpim) return `#${info.name}`;
			const me = (await this.me()).id;
			const { members } = await this.#call("conversations.members", { channel, limit: "20" });
			const others = await Promise.all(members.filter((m: string) => m !== me).map((m: string) => this.person(m)));
			return words().group(others.join(", "));
		});
	}

	async link(channel: string, ts: string, thread: string | null): Promise<string> {
		const { url } = await this.me();
		const reply = thread && thread !== ts ? `?thread_ts=${thread}&cid=${channel}` : "";
		return `${url}archives/${channel}/p${ts.replace(".", "")}${reply}`;
	}

	/** Messages in the owner's conversations since `since`, oldest first. `until`: how far the search got. */
	async discover(since: Date, now = new Date()): Promise<{ hits: Hit[]; until: Date }> {
		const search = this.#search();
		if (!search) throw new Error("Slack search is not connected");
		const { id: me } = await this.me();
		const hits: Hit[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const result = await this.#page(search, {
				keywords: [],
				natural_language_query: "",
				filters: `after:${day(since.getTime() - 2 * 86_400_000)}`, // the tool wants a filter; `after` is the exact one
				after: String(Math.floor(since.getTime() / 1000)),
				sort: "timestamp",
				sort_dir: "asc",
				limit: 20,
				only_my_channels: true,
				include_context: false,
				...(cursor ? { cursor } : {}),
			});
			if (!result) {
				if (hits.length === 0) throw new Error("Slack search failed");
				break; // too many searches at once: keep what was found and go on from there next time
			}
			const body = JSON.parse(result) as { results?: string; pagination_info?: string };
			hits.push(...parseHits(body.results ?? "", me));
			cursor = /cursor `([^`]+)`/.exec(body.pagination_info ?? "")?.[1];
			if (!cursor) return { hits, until: now };
		}
		const last = hits.at(-1);
		return { hits, until: last ? new Date(Number(last.ts) * 1000) : now };
	}

	/** Undefined when the search failed. */
	async #page(search: CatalogTool, args: Record<string, unknown>): Promise<string | undefined> {
		try {
			const result = await search.execute("discover", args);
			return result.isError ? undefined : result.content.map((c) => (c.type === "text" ? c.text : "")).join("");
		} catch {
			return undefined;
		}
	}

	/** A picture, small enough for the model. Undefined without the right to read files (files:read). */
	async #image(file: SlackFile): Promise<Image | undefined> {
		const url = file.thumb_720 ?? file.url_private;
		if (!url || !file.mimetype?.startsWith("image/") || new URL(url).host !== "files.slack.com") return undefined;
		try {
			const response = await this.#fetch(url, {
				headers: { authorization: `Bearer ${this.#token}` },
				redirect: "error", // to the sign-in page
				signal: AbortSignal.timeout(20_000),
			});
			const mimeType = response.headers.get("content-type")?.split(";")[0] ?? "";
			if (!response.ok || !/^image\/(png|jpeg|gif|webp)$/.test(mimeType)) return undefined;
			const data = Buffer.from(await response.arrayBuffer());
			return data.length > 3_000_000 ? undefined : { data: data.toString("base64"), mimeType };
		} catch {
			return undefined;
		}
	}

	async images(channel: string, ts: string, thread: string | null): Promise<(Image | undefined)[]> {
		const message = await this.#one(channel, ts, thread).catch(() => undefined);
		return Promise.all((message?.files ?? []).slice(0, 2).map((f) => this.#image(f)));
	}

	/** What the core needs to know, without Slack's markup and ids. */
	async #plain(messages: SlackMessage[]): Promise<InboxMessage[]> {
		const { id: me } = await this.me();
		const mentioned = messages.flatMap((m) =>
			[m.text, ...(m.attachments ?? []).map((a) => a.text ?? a.fallback)].flatMap((t) =>
				[...(t ?? "").matchAll(/<@(\w+)/g)].map((x) => x[1]!),
			),
		);
		const load = async (id: string) => [id, await this.person(id).catch(() => id)] as const;
		const ids = new Set([...mentioned, ...messages.flatMap((m) => m.user ?? [])]);
		const names = new Map(await Promise.all([...ids].map(load)));
		return messages.map((m) => {
			const text = plainText(m.text ?? "", names);
			const reactions = m.reactions?.filter((r) => r.users?.includes(me)).map((r) => r.name) ?? [];
			return {
				ts: m.ts,
				mine: m.user === me,
				bot: !!m.bot_id,
				author: (m.user && names.get(m.user)) || "",
				text,
				enclosed: enclosed(m, names),
				mentionsOwner: m.text?.includes(`<@${me}>`) ?? false,
				// With a preview, what it links to is there already.
				links: m.attachments?.length ? [] : linkedMessages(text),
				reactions,
				answered: reactions.some(isAnswer),
			};
		});
	}

	async read(channel: string, thread: string | null, since: string): Promise<InboxMessage[]> {
		const all = await this.#raw(channel, thread, since).catch(gone);
		return this.#plain(all.filter((m) => !m.subtype || KEPT.includes(m.subtype)));
	}

	async message(channel: string, ts: string, thread: string | null): Promise<InboxMessage | undefined> {
		const found = await this.#one(channel, ts, thread).catch(gone);
		return found && (await this.#plain([found]))[0];
	}

	/** A thread, or a direct conversation without its threads, oldest first. */
	async #raw(channel: string, thread: string | null, since: string): Promise<SlackMessage[]> {
		const all: SlackMessage[] = [];
		let cursor = "";
		for (let page = 0; page < 10; page++) {
			const body = thread
				? await this.#call("conversations.replies", { channel, ts: thread, limit: "200", cursor })
				: await this.#call("conversations.history", { channel, oldest: since, limit: "200", cursor });
			all.push(...body.messages);
			cursor = body.response_metadata?.next_cursor ?? "";
			if (!cursor) break;
		}
		if (thread) return all;
		// A reply also sent to the conversation is read with its thread.
		return all.filter((m) => !m.thread_ts || m.thread_ts === m.ts).reverse();
	}

	/** Undefined when it was deleted. */
	async #one(channel: string, ts: string, thread: string | null): Promise<SlackMessage | undefined> {
		try {
			const { messages } =
				thread && thread !== ts
					? await this.#call("conversations.replies", {
							channel,
							ts: thread,
							oldest: ts,
							latest: ts,
							inclusive: "true",
						})
					: await this.#call("conversations.history", { channel, oldest: ts, latest: ts, inclusive: "true" });
			return messages.find((m: SlackMessage) => m.ts === ts);
		} catch (error) {
			if ((error as { code?: string }).code === "thread_not_found") return undefined;
			throw error;
		}
	}
}

/** Files by name, and messages passed on. */
function enclosed(message: SlackMessage, names: ReadonlyMap<string, string>): string[] {
	const { image, file, noName, quoted } = words();
	const files = (message.files ?? [])
		.slice(0, 5)
		.map((f) => `[${f.mimetype?.startsWith("image/") ? image : file}: ${(f.name ?? noName).slice(0, 100)}]`);
	const passed = (message.attachments ?? []).slice(0, 3).flatMap((a) => {
		const text = plainText([a.title, a.text ?? a.fallback].filter(Boolean).join(": "), names);
		return text ? [quoted(a.author_name ?? "", text.slice(0, 500))] : [];
	});
	return [...files, ...passed];
}
