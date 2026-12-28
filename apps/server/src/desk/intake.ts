import type { AccountStore } from "../accounts/account-store.ts";
import type { CodeHosts } from "../accounts/code-hosts.ts";
import type { Classify } from "../engine/ask.ts";
import type { Decider } from "../engine/decider.ts";
import { errorKind, log } from "../log.ts";
import { mayKeep } from "../memory/guard.ts";
import type { Search } from "../memory/search.ts";
import { secretsIn } from "../memory/secrets.ts";
import { type BoardCard, type Heard, type Hit, type Inbox, PlaceGone } from "../plugin.ts";
import { refsIn } from "../refs.ts";
import type { DeskStore, Item, Place } from "./desk-store.ts";
import { keep } from "./facts.ts";
import { file, unread } from "./filing.ts";
import { byOthers, type Knowledge, type Line, Reader } from "./reader.ts";
import { compare, decidedNote, type Sorted, settle, sort } from "./sorting.ts";
import type { Fact, Matter } from "./triage.ts";

const MINUTE = 60_000;
/** Search is asked again about the last minutes, in case a message was indexed late. */
const OVERLAP = 10 * MINUTE;
/** After a long pause, older messages are left alone. */
const CATCH_UP = 3 * 24 * 60 * MINUTE;
/** While a service tells what is new, the search only looks for what that missed. */
const SWEEP = 10 * MINUTE;
/** How long nobody writes before it is read: people send "hi" first, then the matter, then the link. */
const QUIET = { soon: 10_000, dm: 25_000, other: MINUTE };
/** Read soon. Wrong guesses only cost a model call. */
const PRESSING = /(?<![\p{L}\d])(gấp|khẩn|sập|duyệt|urgent|asap|hotfix|incident|approve|down)(?![\p{L}\d])/iu;
const MAX_WAIT = 5 * MINUTE;
const MAX_CALLS_PER_HOUR = 60;
/** With a pause that doubles each time, from one minute. */
const MAX_UNREADABLE = 3;
const MAX_ATTEMPTS = 8;

/** What is remembered for each account: since when to look for news, and whom to leave alone. */
export const SINCE = "since";
export const SKIPPED = "skipped";

/** Leaves a person or a #channel alone, or reads them again. Returns all that are left alone. */
export async function skip(accounts: AccountStore, account: string, name: string, on: boolean): Promise<string[]> {
	const wanted = name.trim().toLowerCase();
	const others = ((await accounts.state<string[]>(account, SKIPPED)) ?? []).filter((s) => s !== wanted);
	const skipped = on ? [...others, wanted] : others;
	await accounts.setState(account, SKIPPED, skipped);
	return skipped;
}

/** Whether the owner asked to leave this place alone. `skipped`: a person's or a #channel's name. */
export const isSkipped = (label: string, skipped: readonly string[]) => {
	const name = label.toLowerCase();
	// A direct conversation is named after the person, in the middle of a few words.
	return skipped.some((s) => name === s || (!s.startsWith("#") && !name.startsWith("#") && name.endsWith(` ${s}`)));
};

export interface IntakeOptions {
	search: Search;
	accounts: Pick<AccountStore, "state" | "setState">;
	desk: DeskStore;
	/** Undefined while the account is closed. */
	inbox(account: string): Inbox | undefined;
	classify: Classify;
	decider: Decider;
	code: Pick<CodeHosts, "any">;
	/** A request that is shown already has news. `card`: what to show instead of the request itself. */
	changed(item: Item, card?: BoardCard): Promise<void>;
}

/** Notices what is new in the inboxes, reads it once people stop writing, and files it. */
export class Intake {
	readonly #o: IntakeOptions;
	readonly #desk: DeskStore;
	/** Messages already looked at, so the overlap costs nothing. */
	readonly #seen = new Set<string>();
	readonly #failures = new Map<string, { count: number; unreadable: number; retryAt: number }>();
	/** Places where something looks pressing. Forgotten by a restart, which only means the usual wait. */
	readonly #soon = new Set<string>();
	/** When each account was last searched. */
	readonly #sweptAt = new Map<string, number>();
	#calls: number[] = [];

	constructor(options: IntakeOptions) {
		this.#o = options;
		this.#desk = options.desk;
	}

	/** A message that a service told about. Returns what to read and how long to wait for more, unless it is not for the owner. */
	async hear(account: string, message: Heard, now: Date): Promise<{ key: string; quiet: number } | undefined> {
		const inbox = this.#o.inbox(account);
		if (!inbox || !(await this.#o.accounts.state<string>(account, SINCE))) return undefined;
		const key = await this.#note(account, inbox, message, now);
		if (!key) return undefined;
		const mentioned = message.kind === "channel" && message.mentionsOwner;
		if (!message.mine && (mentioned || PRESSING.test(message.text.normalize("NFC")))) this.#soon.add(key);
		return { key, quiet: this.#soon.has(key) ? QUIET.soon : message.kind === "dm" ? QUIET.dm : QUIET.other };
	}

	async #skipped(account: string, inbox: Inbox, channel: string): Promise<boolean> {
		const skipped = (await this.#o.accounts.state<string[]>(account, SKIPPED)) ?? [];
		return skipped.length > 0 && isSkipped(await inbox.place(channel), skipped);
	}

	/** Notes which conversations of an account have something new. */
	async discover(account: string, now: Date): Promise<void> {
		const { accounts } = this.#o;
		const inbox = this.#o.inbox(account);
		if (!inbox) return;
		const since = await accounts.state<string>(account, SINCE);
		if (!since) return accounts.setState(account, SINCE, now.toISOString()); // from now on; nothing old is read
		// Not needed while the service tells by itself, except now and then, and for the time before it was connected.
		const live = inbox.live?.since()?.getTime();
		const sweptAt = this.#sweptAt.get(account) ?? 0;
		if (live !== undefined && live < sweptAt && now.getTime() - sweptAt < SWEEP) return;
		const from = new Date(Math.max(Date.parse(since) - OVERLAP, now.getTime() - CATCH_UP));
		const { hits, until } = await inbox.discover(from, now);
		for (const hit of hits) await this.#note(account, inbox, hit, now);
		if (this.#seen.size > 10_000) this.#seen.clear();
		await accounts.setState(account, SINCE, until.toISOString());
		this.#sweptAt.set(account, now.getTime());
	}

	/** Marks the conversation of a new message to be read. Returns its key, or undefined when it is not for the owner. */
	async #note(account: string, inbox: Inbox, hit: Hit | Heard, now: Date): Promise<string | undefined> {
		const id = `${account}:${hit.channel}:${hit.ts}`;
		if (this.#seen.has(id)) return undefined;
		// In a channel every message can start a thread. Direct conversations go on outside threads.
		const thread = hit.thread ?? (hit.kind === "channel" ? hit.ts : null);
		const key = `${account}:${hit.channel}${thread ? `:${thread}` : ""}`;
		const wanted =
			!hit.bot &&
			!(await this.#skipped(account, inbox, hit.channel)) &&
			(hit.kind !== "channel" || (await this.#concerns(inbox, hit, thread!, key)));
		if (wanted) {
			const { channel, kind } = hit;
			this.#desk.markNew({ key, account, channel, thread_ts: thread, kind }, hit.ts, now);
		}
		this.#seen.add(id);
		return wanted ? key : undefined;
	}

	/** Whether the owner is mentioned in a channel thread or takes part in it. */
	async #concerns(inbox: Inbox, hit: Hit | Heard, thread: string, key: string): Promise<boolean> {
		if (hit.mine || ("mentionsOwner" in hit && hit.mentionsOwner)) return true;
		// Nothing else belongs to it yet, so there is nothing to ask the service.
		if ("text" in hit && !hit.thread) return false;
		if (this.#desk.places([key]).has(key)) return true;
		const messages = await inbox.read(hit.channel, thread, thread).catch((error) => {
			if (error instanceof PlaceGone) return [];
			throw error;
		});
		return messages.some((m) => m.mine || m.mentionsOwner);
	}

	/** `accounts`: those that are followed. */
	async readNew(accounts: readonly string[], now: Date): Promise<void> {
		for (const place of this.#desk.duePlaces(now, QUIET, [...this.#soon], MAX_WAIT)) {
			const inbox = accounts.includes(place.account) ? this.#o.inbox(place.account) : undefined;
			if (!inbox) continue; // read once it is followed again
			this.#soon.delete(place.key);
			if (await this.#skipped(place.account, inbox, place.channel)) {
				this.#desk.markHandled(place.key, place.latest_ts, now);
				continue;
			}
			if ((this.#failures.get(place.key)?.retryAt ?? 0) > now.getTime()) continue;
			this.#calls = this.#calls.filter((at) => at > now.getTime() - 60 * MINUTE);
			if (this.#calls.length >= MAX_CALLS_PER_HOUR) return log("desk.busy", { calls: this.#calls.length });
			try {
				await this.#readPlace(place, inbox, now);
			} catch (error) {
				if (error instanceof PlaceGone) this.#desk.markHandled(place.key, place.latest_ts, now);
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
		log("desk.read_failed", { attempts: failure.count, error: unreadable ? "unreadable" : errorKind(error) });
		return failure.unreadable >= MAX_UNREADABLE || failure.count >= MAX_ATTEMPTS;
	}

	async #readPlace(place: Place, inbox: Inbox, now: Date): Promise<void> {
		const reader = new Reader(inbox, this.#o.classify, this.#o.code.any);
		const first = await reader.lines(place);
		const { until } = first;
		const open = this.#desk.openRequests();
		// The owner's own words matter only as an answer to something, perhaps to a request made elsewhere.
		const others = first.lines.some((l) => l.isNew && byOthers(l));
		const answers = open.length > 0 && first.lines.some((l) => l.isNew && l.message.mine);
		if (!others && !answers) return this.#desk.markHandled(place.key, until, now);

		const label = await inbox.place(place.channel);
		const [channels, ideas] = [this.#desk.openTopics(), this.#desk.ideas()];
		const said = first.lines.filter((l) => l.isNew).map((l) => l.text);
		const done = this.#desk.closedIn(place);
		const isNews = (i: Item) => !done.some((d) => d.id === i.id);
		const known = {
			open,
			channels,
			ideas,
			label,
			settled: this.#desk.settledLately().filter(isNews),
			done,
			past: others ? (await this.#past(said.join("\n"), place)).filter(isNews) : [],
			facts: this.#desk.heardIn(place.key),
			habits: this.#desk.habitLines(),
			corrections: this.#desk.corrections(),
		};
		const { decider } = this.#o;
		const sorting =
			decider.mode === "off" ? undefined : this.#sort(reader, { place, lines: first.lines, known, now, others });
		const sorted = decider.mode === "on" ? await sorting : undefined;
		if (sorted?.skip) {
			this.#failures.delete(place.key);
			this.#desk.markHandled(place.key, until, now);
			await decider.record("requests", [{ question: "skip", said: true, sure: true, agreed: null }]);
			return log("desk.skipped", { messages: said.length });
		}

		let { lines } = first;
		let matters: Matter[] | undefined;
		let facts: Fact[] = [];
		let failure: unknown;
		try {
			const called = () => this.#calls.push(now.getTime());
			({ matters, facts, lines } = await reader.matters(
				place,
				lines,
				known,
				now,
				called,
				sorted && decidedNote(sorted),
			));
			if (matters && sorted) matters = settle(matters, sorted);
		} catch (error) {
			failure = error;
		}
		const answered = matters;
		if (!matters) {
			if (!this.#failed(place.key, !failure, now, failure)) return;
			matters = others ? [unread(label)] : []; // say so rather than drop it unseen
			facts = [];
		}
		this.#failures.delete(place.key);

		// What the rules refuse is left out first, so that it is not sent to yet another service.
		facts = facts.filter((f) => mayKeep(`${f.text} ${f.aliases}`));
		const secret = await secretsIn(
			decider,
			facts.map((f) => f.text),
		);
		facts = facts.filter((_, i) => !secret[i]);
		const me = facts.length > 0 ? await inbox.owner() : "";
		const { changed, added, kept } = this.#desk.atomically((desk) => {
			const result = file(desk, {
				place,
				service: inbox.service,
				label,
				lines,
				matters,
				open,
				topics: [...channels, ...ideas],
				past: known.past,
				now,
			});
			const kept = keep(desk, { place, label, me, lines, facts });
			desk.markHandled(place.key, until, now);
			return { ...result, kept };
		});
		log("desk.read", { messages: lines.filter((l) => l.isNew).length, matters: matters.length, added, kept });
		for (const { item, card } of changed) await this.#o.changed(item, card);
		if (decider.mode === "try" && answered) {
			const recorded = changed.length + added + kept > 0;
			// Not waited for: this is only to compare.
			void sorting?.then((s) => s && decider.record("requests", compare(s, answered, recorded)));
		}
	}

	/** What a decision model makes of the new messages. Undefined when it cannot tell: then they are read as usual. */
	async #sort(
		reader: Reader,
		about: { place: Place; lines: Line[]; known: Knowledge; now: Date; others: boolean },
	): Promise<Sorted | undefined> {
		const { place, lines, known, now, others } = about;
		const fresh = lines.filter((l) => l.isNew);
		try {
			const input = await reader.input(place, lines, known, now);
			// What a pull request or issue belongs to is known for certain.
			input.threadTopic ??= this.#desk.topicOfRefs(refsIn(fresh.map((l) => l.text).join("\n"))) ?? null;
			const sorted = await sort(this.#o.decider, input, this.#o.code.any, others);
			// It cannot see files, and who calls the owner by name is always heard.
			const mustRead = fresh.some((l) => byOthers(l) && (l.message.mentionsOwner || l.message.enclosed.length > 0));
			return { ...sorted, skip: sorted.skip && !mustRead };
		} catch (error) {
			log("desk.sort_failed", { error: errorKind(error) });
			return undefined;
		}
	}

	/** Requests settled earlier that share words with what was just said. Whether one is alike is for the model. */
	async #past(text: string, place: Place): Promise<Item[]> {
		const { rows } = await this.#o.search.items({ text: text.slice(0, 2000), open: false, limit: 6 });
		// What this very thread said before is no news.
		return rows.filter((i) => i.kind !== "note" && !(place.thread_ts && i.place_key === place.key)).slice(0, 5);
	}
}
