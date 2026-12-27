import type { BoardCard } from "../channel.ts";
import type { Classify } from "../engine/ask.ts";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import type { Search } from "../memory/search.ts";
import type { Store } from "../store.ts";
import type { DeskStore, Item, Place } from "./desk-store.ts";
import { file, unread } from "./filing.ts";
import { byOthers, Reader } from "./reader.ts";
import { type Hit, isGone, type Slack } from "./slack.ts";
import type { LiveMessage } from "./slack-live.ts";
import type { Matter } from "./triage.ts";

const MINUTE = 60_000;
/** Search is asked again about the last minutes, in case a message was indexed late. */
const OVERLAP = 10 * MINUTE;
/** After a long pause, older messages are left alone. */
const CATCH_UP = 3 * 24 * 60 * MINUTE;
/** While Slack tells what is new, the search only looks for what that missed. */
const SWEEP = 10 * MINUTE;
/** How long nobody writes before it is read: people send "hi" first, then the matter, then the link. */
const QUIET = { soon: 10_000, dm: 25_000, other: MINUTE };
/** Read soon. Wrong guesses only cost a model call. */
const PRESSING =
	/(?<![\p{L}\d])(gấp|khẩn|sập|duyệt|prod|production|urgent|asap|hotfix|incident|approve|deploy|rollback|down)(?![\p{L}\d])/iu;
const MAX_WAIT = 5 * MINUTE;
const MAX_CALLS_PER_HOUR = 60;
/** With a pause that doubles each time, from one minute. */
const MAX_UNREADABLE = 3;
const MAX_ATTEMPTS = 8;

/** Settings, also changed by `npm run slack` and `npm run watch`. */
export const SINCE = "slack_since";
export const SKIPPED = "slack_skipped";

/** Leaves a person or a #channel alone, or reads them again. Returns all that are left alone. */
export async function skip(store: Store, name: string, on: boolean): Promise<string[]> {
	const wanted = name.trim().toLowerCase();
	const others = ((await store.setting<string[]>(SKIPPED)) ?? []).filter((s) => s !== wanted);
	const skipped = on ? [...others, wanted] : others;
	await store.setSetting(SKIPPED, skipped);
	return skipped;
}

/** Whether the owner asked to leave this place alone. `skipped`: a person's or a #channel's name. */
export const isSkipped = (label: string, skipped: readonly string[]) => {
	const name = label.toLowerCase();
	return skipped.some((s) => name === s || name === say().places.dm(s).toLowerCase());
};

const mentions = (me: string, text = "") => new RegExp(`<@${me}[>|]`).test(text);

export interface IntakeOptions {
	search: Search;
	store: Store;
	desk: DeskStore;
	slack: Slack;
	classify: Classify;
	/** Since when Slack tells at once what is new; undefined while it does not. */
	live?: () => Date | undefined;
	/** A request that is shown already has news. `card`: what to show instead of the request itself. */
	changed(item: Item, card?: BoardCard): Promise<void>;
}

/** Notices what is new on Slack, reads it once people stop writing, and files it. */
export class Intake {
	readonly #o: IntakeOptions;
	readonly #desk: DeskStore;
	readonly #reader: Reader;
	/** Messages already looked at, so the overlap costs nothing. */
	readonly #seen = new Set<string>();
	readonly #failures = new Map<string, { count: number; unreadable: number; retryAt: number }>();
	/** Places where something looks pressing. Forgotten by a restart, which only means the usual wait. */
	readonly #soon = new Set<string>();
	#sweptAt = 0;
	#calls: number[] = [];

	constructor(options: IntakeOptions) {
		this.#o = options;
		this.#desk = options.desk;
		this.#reader = new Reader(options.slack, options.classify);
	}

	/** A message that Slack told about. Returns what to read and how long to wait for more, unless it is not for the owner. */
	async hear(message: LiveMessage, now: Date): Promise<{ key: string; quiet: number } | undefined> {
		if (!(await this.#o.store.setting<string>(SINCE))) return undefined;
		const { id: me } = await this.#o.slack.me();
		const key = await this.#note(message, me, now);
		if (!key) return undefined;
		const mentioned = message.kind === "channel" && mentions(me, message.text);
		if (message.user !== me && (mentioned || PRESSING.test(message.text.normalize("NFC")))) this.#soon.add(key);
		return { key, quiet: this.#soon.has(key) ? QUIET.soon : message.kind === "dm" ? QUIET.dm : QUIET.other };
	}

	async #skipped(channel: string): Promise<boolean> {
		const skipped = (await this.#o.store.setting<string[]>(SKIPPED)) ?? [];
		return skipped.length > 0 && isSkipped(await this.#o.slack.place(channel), skipped);
	}

	/** Notes which conversations have something new. */
	async discover(now: Date): Promise<void> {
		const { slack, store } = this.#o;
		const since = await store.setting<string>(SINCE);
		if (!since) return store.setSetting(SINCE, now.toISOString()); // from now on; nothing old is read
		// Not needed while Slack tells by itself, except now and then, and for the time before it was connected.
		const live = this.#o.live?.()?.getTime();
		if (live !== undefined && live < this.#sweptAt && now.getTime() - this.#sweptAt < SWEEP) return;
		const from = new Date(Math.max(Date.parse(since) - OVERLAP, now.getTime() - CATCH_UP));
		const { hits, until } = await slack.discover(from, now);
		const { id: me } = await slack.me();
		for (const hit of hits) {
			await this.#note(hit, me, now);
		}
		if (this.#seen.size > 10_000) this.#seen.clear();
		await store.setSetting(SINCE, until.toISOString());
		this.#sweptAt = now.getTime();
	}

	/** Marks the conversation of a new message to be read. Returns its key, or undefined when it is not for the owner. */
	async #note(hit: Hit & { text?: string }, me: string, now: Date): Promise<string | undefined> {
		const id = `${hit.channel}:${hit.ts}`;
		if (this.#seen.has(id)) return undefined;
		// In a channel every message can start a thread. Direct conversations go on outside threads.
		const thread = hit.thread ?? (hit.kind === "channel" ? hit.ts : null);
		const key = thread ? `${hit.channel}:${thread}` : hit.channel;
		const wanted =
			!hit.bot &&
			!(await this.#skipped(hit.channel)) &&
			(hit.kind !== "channel" || (await this.#concerns(me, hit, thread!, key)));
		if (wanted) await this.#desk.markNew({ key, channel: hit.channel, thread_ts: thread, kind: hit.kind }, hit.ts, now);
		this.#seen.add(id);
		return wanted ? key : undefined;
	}

	/** Whether the owner is mentioned in a channel thread or takes part in it. */
	async #concerns(me: string, hit: Hit & { text?: string }, thread: string, key: string): Promise<boolean> {
		if (hit.user === me || mentions(me, hit.text)) return true;
		// Nothing else belongs to it yet, so there is nothing to ask Slack.
		if (hit.text !== undefined && !hit.thread) return false;
		if ((await this.#desk.places([key])).has(key)) return true;
		const { channel } = hit;
		const messages = await this.#o.slack.read(channel, thread, thread).catch((error) => {
			if (isGone(error)) return [];
			throw error;
		});
		return messages.some((m) => m.user === me || mentions(me, m.text));
	}

	async readNew(now: Date): Promise<void> {
		for (const place of await this.#desk.duePlaces(now, QUIET, [...this.#soon], MAX_WAIT)) {
			this.#soon.delete(place.key);
			if (await this.#skipped(place.channel)) {
				await this.#desk.markHandled(place.key, place.latest_ts, now);
				continue;
			}
			if ((this.#failures.get(place.key)?.retryAt ?? 0) > now.getTime()) continue;
			this.#calls = this.#calls.filter((at) => at > now.getTime() - 60 * MINUTE);
			if (this.#calls.length >= MAX_CALLS_PER_HOUR) return log("slack.busy", { calls: this.#calls.length });
			try {
				await this.#readPlace(place, now);
			} catch (error) {
				if (isGone(error)) await this.#desk.markHandled(place.key, place.latest_ts, now);
				else this.#failed(place.key, false, now, error); // the other places go on
			}
		}
	}

	/** Puts a place off for a while. True when it was tried often enough. */
	#failed(key: string, unreadable: boolean, now: Date, error?: unknown): boolean {
		const failure = this.#failures.get(key) ?? { count: 0, unreadable: 0, retryAt: 0 };
		failure.count++;
		if (unreadable) failure.unreadable++;
		failure.retryAt = now.getTime() + 2 ** Math.min(failure.count - 1, 6) * MINUTE;
		this.#failures.set(key, failure);
		log("slack.read_failed", { attempts: failure.count, error: unreadable ? "unreadable" : errorKind(error) });
		return failure.unreadable >= MAX_UNREADABLE || failure.count >= MAX_ATTEMPTS;
	}

	async #readPlace(place: Place, now: Date): Promise<void> {
		const first = await this.#reader.lines(place);
		const { until } = first;
		const open = await this.#desk.openRequests();
		// The owner's own words matter only as an answer to something, perhaps to a request made elsewhere.
		const others = first.lines.some((l) => l.isNew && byOthers(l));
		const answers = open.length > 0 && first.lines.some((l) => l.isNew && l.mine);
		if (!others && !answers) return this.#desk.markHandled(place.key, until, now);

		const label = await this.#o.slack.place(place.channel);
		const topics = await this.#desk.workTopics();
		const own =
			place.topic_id && !topics.some((t) => t.id === place.topic_id) && (await this.#desk.topic(place.topic_id));
		if (own) topics.push(own);
		const said = first.lines.filter((l) => l.isNew).map((l) => l.text);
		topics.push(
			...(await this.#desk.forgottenTopics(
				said.join("\n"),
				topics.map((t) => t.id),
			)),
		);
		const known = {
			open,
			topics,
			label,
			settled: await this.#desk.settledLately(),
			past: others ? await this.#past(said.join("\n"), place) : [],
			habits: await this.#desk.habitLines(),
			corrections: await this.#desk.corrections(),
		};
		let { lines } = first;
		let matters: Matter[] | undefined;
		let failure: unknown;
		try {
			const called = () => this.#calls.push(now.getTime());
			({ matters, lines } = await this.#reader.matters(place, lines, known, now, called));
		} catch (error) {
			failure = error;
		}
		if (!matters) {
			if (!this.#failed(place.key, !failure, now, failure)) return;
			matters = others ? [unread(label)] : []; // say so rather than drop it unseen
		}
		this.#failures.delete(place.key);

		const { changed, added } = await this.#desk.atomically(async (desk) => {
			const result = await file(desk, { place, label, lines, matters, open, topics, past: known.past, now });
			await desk.markHandled(place.key, until, now);
			return result;
		});
		log("slack.read", { messages: lines.filter((l) => l.isNew).length, matters: matters.length, added });
		for (const { item, card } of changed) await this.#o.changed(item, card);
	}

	/** Requests settled earlier that share words with what was just said. Whether one is alike is for the model. */
	async #past(text: string, place: Place): Promise<Item[]> {
		const { rows } = await this.#o.search.items({ text: text.slice(0, 2000), open: false, limit: 6 });
		// What this very thread said before is no news.
		return rows.filter((i) => i.kind !== "note" && !(place.thread_ts && i.place_key === place.key)).slice(0, 5);
	}
}
