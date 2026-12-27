import { and, eq } from "drizzle-orm";
import type { Db } from "./db.ts";
import { copies } from "./schema.ts";

export interface Shown {
	home: string;
	ref: string;
}

/** Cards of channels that the main conversation shows as well. The key says what it is, such as item:12. */
export class Copies {
	readonly #db: Db;
	constructor(db: Db) {
		this.#db = db;
	}

	get(key: string): Shown | undefined {
		return this.#db.select({ home: copies.home, ref: copies.ref }).from(copies).where(eq(copies.key, key)).get();
	}

	/** What a card shows. */
	at(home: string, ref: string): string | undefined {
		const at = and(eq(copies.home, home), eq(copies.ref, ref));
		return this.#db.select({ key: copies.key }).from(copies).where(at).get()?.key;
	}

	set(key: string, shown: Shown): void {
		this.#db
			.insert(copies)
			.values({ key, ...shown })
			.onConflictDoUpdate({ target: copies.key, set: shown })
			.run();
	}

	/** Forgets it. Returns where it was. */
	take(key: string): Shown | undefined {
		return this.#db.delete(copies).where(eq(copies.key, key)).returning({ home: copies.home, ref: copies.ref }).get();
	}
}
