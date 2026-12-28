import type { Desk } from "../desk/desk.ts";
import { SINCE } from "../desk/intake.ts";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import { type Busy, type Inbox, SignInRequired, type Watch } from "../plugin.ts";
import type { AccountStore } from "./account-store.ts";
import type { OpenAccount } from "./accounts.ts";

const MINUTE = 60_000;
/** Timers are never exact; without this a round could come a whole tick late. */
const TOLERANCE = 2_000;
const SEEN = "seen";
/** Overlaps belong to no single account. */
const ALL = "";
const OVERLAPS = "overlaps";

/** What the last check of an account found: ids, versions and times, never titles or senders. */
interface Seen {
	failed?: boolean;
	things: Record<string, { version: string | number; gone?: { text: string; until: number } }>;
	busy: Busy[];
}

/** Turns following on or off. The running app notices within seconds. */
export async function follow(store: AccountStore, id: string, on: boolean): Promise<boolean> {
	const row = await store.get(id);
	if (!row) return false;
	// What was written while it was off stays unread.
	if (on && !row.following) await store.setState(id, SINCE, null);
	return store.follow(id, on);
}

export interface FollowingOptions {
	store: AccountStore;
	open(): readonly OpenAccount[];
	desk: Pick<Desk, "hear" | "kick" | "stop">;
	notify(text: string): Promise<void>;
	/** While true, nothing is looked at. What came in meanwhile is found afterwards, as after a time offline. */
	paused?(): boolean;
}

/** Looks after the accounts whose news the owner wants all the time. No model is involved except to sort requests. */
export class Following {
	readonly #o: FollowingOptions;
	readonly #live = new Map<string, NonNullable<Inbox["live"]>>();
	/** When each account was last looked at. */
	readonly #last = new Map<string, number>();
	#timer: NodeJS.Timeout | undefined;
	#busy: Promise<void> | undefined;
	#desk = 0;

	constructor(options: FollowingOptions) {
		this.#o = options;
	}

	start(everyMs = 15_000): void {
		const tick = () => void this.tick().catch((error) => log("watch.failed", { error: errorKind(error) }));
		this.#timer = setInterval(tick, everyMs);
		tick();
	}

	async stop(): Promise<void> {
		clearInterval(this.#timer);
		await this.idle();
	}

	async idle(): Promise<void> {
		await this.#busy;
	}

	/** Starts what is due, without waiting for the checks. */
	async tick(now = new Date()): Promise<void> {
		if (this.#o.paused?.()) {
			await this.#listen([]);
			this.#o.desk.stop();
			return;
		}
		const on = new Set((await this.#o.store.all()).filter((r) => r.following).map((r) => r.id));
		const followed = this.#o.open().filter((a) => on.has(a.id));
		await this.#listen(followed);

		const inboxes = followed.some((a) => a.parts.inbox);
		if (!inboxes) this.#o.desk.stop();
		else if (now.getTime() - this.#desk >= MINUTE - TOLERANCE) {
			this.#desk = now.getTime();
			this.#o.desk.kick();
		}

		if (this.#busy) return;
		for (const id of this.#last.keys()) if (!on.has(id)) this.#last.delete(id);
		const due = followed.flatMap((a) => {
			const { watch } = a.parts;
			const wait = (watch?.everyMinutes ?? 0) * MINUTE - TOLERANCE;
			if (!watch || now.getTime() - (this.#last.get(a.id) ?? 0) < wait) return [];
			this.#last.set(a.id, now.getTime());
			return [{ id: a.id, title: a.row.title, watch }];
		});
		if (due.length === 0) return;
		const watched = followed.filter((a) => a.parts.watch).map((a) => a.id);
		this.#busy = this.#look(due, watched, now)
			.catch((error) => log("watch.failed", { error: errorKind(error) }))
			.finally(() => {
				this.#busy = undefined;
			});
	}

	/** Keeps connections open to the inboxes that tell by themselves. An account that was opened again has a new one. */
	async #listen(followed: readonly OpenAccount[]): Promise<void> {
		const wanted = new Map(followed.flatMap((a) => (a.parts.inbox?.live ? [[a.id, a.parts.inbox.live] as const] : [])));
		for (const [id, live] of this.#live)
			if (wanted.get(id) !== live) {
				this.#live.delete(id);
				await live.stop();
			}
		for (const [id, live] of wanted)
			if (!this.#live.has(id)) {
				this.#live.set(id, live);
				live.start((message) => void this.#o.desk.hear(id, message));
			}
	}

	async #look(due: { id: string; title: string; watch: Watch }[], watched: string[], now: Date): Promise<void> {
		const { store } = this.#o;
		const found = await Promise.all(due.map((a) => this.#check(a, now)));
		const alerts = found.flatMap((f) => f.alerts);

		const first = new Set(found.filter((f) => f.first).map((f) => f.id));
		const fresh = new Map(found.map((f) => [f.id, f.seen]));
		const seen = await Promise.all(
			watched.map(async (id) => ({ id, seen: fresh.get(id) ?? (await store.state<Seen>(id, SEEN)) })),
		);
		const known = (await store.state<Record<string, string>>(ALL, OVERLAPS)) ?? {};
		const overlaps: Record<string, string> = {};
		const busy = seen
			.flatMap(({ id, seen: s }) => (s?.busy ?? []).map((b) => ({ ...b, account: id })))
			.filter((b) => b.end > now.getTime())
			.sort((a, b) => a.start - b.start || a.end - b.end);
		for (const [i, a] of busy.entries())
			for (const b of busy.slice(i + 1)) {
				if (b.start >= a.end) break;
				const key = `${a.account}:${a.key} ${b.account}:${b.key}`;
				overlaps[key] = `${a.start} ${b.start}`;
				const silent = first.has(a.account) || first.has(b.account);
				if (!silent && known[key] !== overlaps[key]) alerts.push(say().alerts.overlap(a.label, b.label));
			}

		if (alerts.length > 0) await this.#o.notify([...new Set(alerts)].join("\n"));
		// After showing them: a crash in between repeats an alert rather than losing it.
		for (const { id, seen: s } of found) await store.setState(id, SEEN, s);
		await store.setState(ALL, OVERLAPS, overlaps);
	}

	/** Never rejects. The first check of an account is silent: it only notes what there is. */
	async #check({ id, title, watch }: { id: string; title: string; watch: Watch }, now: Date) {
		const words = say().alerts;
		const old = await this.#o.store.state<Seen>(id, SEEN);
		const alerts: string[] = [];
		let result: Awaited<ReturnType<Watch["check"]>>;
		try {
			result = await watch.check(now);
		} catch (error) {
			const why = error instanceof SignInRequired ? words.signIn : errorKind(error);
			if (!old?.failed) alerts.push(words.failed(title, why));
			// What was known stays, so a temporary failure does not look like cancellations.
			const seen: Seen | null = old ? { ...old, failed: true } : null;
			return { id, first: false, alerts: old ? alerts : [], seen: seen as Seen };
		}
		if (old?.failed) alerts.push(words.works(title));
		const seen: Seen = { things: {}, busy: result.busy ?? [] };
		for (const { key, version, news, gone } of result.things) {
			seen.things[key] = { version, ...(gone ? { gone } : {}) };
			if (old && old.things[key]?.version !== version) alerts.push(news);
		}
		for (const [key, { gone }] of Object.entries(old?.things ?? {}))
			if (gone && !(key in seen.things) && gone.until > now.getTime()) alerts.push(gone.text);
		return { id, first: !old, alerts, seen };
	}
}
