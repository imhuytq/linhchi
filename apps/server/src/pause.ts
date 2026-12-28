import { log } from "./log.ts";
import type { Store } from "./store.ts";

const PAUSED = "paused_since";

/**
 * Whether everything that the owner did not start stands still: schedules, checks, news of the accounts, webhooks.
 * What they ask for in a chat goes on as usual, and so does what was under way already.
 */
export class Pause {
	readonly #store: Pick<Store, "setSetting">;
	since: Date | undefined;

	private constructor(store: Pick<Store, "setSetting">, since: Date | undefined) {
		this.#store = store;
		this.since = since;
	}

	static async open(store: Pick<Store, "setting" | "setSetting">): Promise<Pause> {
		const since = await store.setting<string | null>(PAUSED);
		return new Pause(store, since ? new Date(since) : undefined);
	}

	get on(): boolean {
		return this.since !== undefined;
	}

	async set(on: boolean, now = new Date()): Promise<void> {
		if (on === this.on) return;
		await this.#store.setSetting(PAUSED, on ? now.toISOString() : null);
		this.since = on ? now : undefined;
		log("pause.set", { on });
	}
}
