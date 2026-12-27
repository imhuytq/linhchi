import { errorKind, log } from "../log.ts";
import { SINCE } from "../slack/intake.ts";
import type { Store } from "../store.ts";

const MINUTE = 60_000;
/** Timers are never exact; without this a round could come a whole tick late. */
const TOLERANCE = 2_000;

/** What can be followed all the time. Each is off until the owner turns it on. */
export const SOURCES = [
	{ name: "slack", every: MINUTE },
	{ name: "google", every: 5 * MINUTE },
] as const;
export type SourceName = (typeof SOURCES)[number]["name"];

/** Turns a source on or off. The running app notices within seconds. */
export async function follow(store: Store, name: SourceName, on: boolean): Promise<void> {
	// What was written while it was off stays unread.
	if (name === "slack" && on && !(await store.watching()).has(name)) await store.setSetting(SINCE, null);
	await store.setWatching(name, on);
}

export interface Watcher {
	check(): Promise<void>;
	/** Called again and again while it is off. */
	off?(): Promise<void>;
}

/** Looks at every source that is on. A slow or failing one does not hold up the others. */
export class Watchers {
	readonly #store: Store;
	readonly #watchers: Record<SourceName, Watcher>;
	readonly #busy = new Map<SourceName, Promise<void>>();
	readonly #last = new Map<SourceName, number>();
	#timer: NodeJS.Timeout | undefined;

	constructor(store: Store, watchers: Record<SourceName, Watcher>) {
		this.#store = store;
		this.#watchers = watchers;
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
		await Promise.all(this.#busy.values());
	}

	/** Starts what is due, without waiting for it. */
	async tick(now = Date.now()): Promise<void> {
		const on = await this.#store.watching();
		for (const { name, every } of SOURCES) {
			if (this.#busy.has(name)) continue;
			const { check, off } = this.#watchers[name];
			if (on.has(name)) {
				if (now - (this.#last.get(name) ?? 0) < every - TOLERANCE) continue;
				this.#last.set(name, now);
			} else this.#last.delete(name);
			const work = (async () => (on.has(name) ? check() : off?.()))()
				.catch((error) => log("watch.failed", { source: name, error: errorKind(error) }))
				.finally(() => this.#busy.delete(name));
			this.#busy.set(name, work);
		}
	}
}
