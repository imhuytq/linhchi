import type { AssistantMessage } from "@earendil-works/pi-ai";
import { count, gte, sql } from "drizzle-orm";
import type { Db } from "./db.ts";
import { errorKind, log } from "./log.ts";
import { spending } from "./schema.ts";
import { addDays, at, dayOf } from "./time.ts";

/**
 * What a model call was for. event: a message that a service sent. compact: shortening a conversation. requests: sorting
 * what others wrote to the owner. check: a schedule that keeps an eye on something, or a newly chosen model.
 * memory: whether a note holds a password.
 */
export type Purpose = "owner" | "schedule" | "event" | "compact" | "requests" | "check" | "memory";

export interface DaySpent {
	/** 2026-12-31, on the owner's calendar. */
	day: string;
	usd: number;
	calls: number;
	by: Record<string, number>;
}

/** In every time zone a day begins at the start of a quarter of an hour. */
const QUARTER_MS = 15 * 60_000;
const quarter = sql<number>`${spending.at} / ${sql.raw(String(QUARTER_MS))}`;

/** What each model call cost, by list price. */
export class Spending {
	readonly #db: Db;
	constructor(db: Db) {
		this.#db = db;
	}

	/** Never rejects: an answer matters more than its price. */
	async add(purpose: Purpose, { model, usage }: Pick<AssistantMessage, "model" | "usage">): Promise<void> {
		if (usage.totalTokens === 0) return;
		try {
			await this.#db.insert(spending).values({
				...{ purpose, model, input: usage.input, output: usage.output },
				...{ cache_read: usage.cacheRead, cache_write: usage.cacheWrite, usd: usage.cost.total },
			});
		} catch (error) {
			log("spending.failed", { error: errorKind(error) });
		}
	}

	/** The last `length` days, today last, also those on which nothing was spent. */
	async days(length: number, now = new Date()): Promise<DaySpent[]> {
		const days = new Map<string, DaySpent>();
		for (let i = length - 1; i >= 0; i--) {
			const day = addDays(dayOf(now), -i);
			days.set(day, { day, usd: 0, calls: 0, by: {} });
		}
		const rows = await this.#db
			.select({ quarter, purpose: spending.purpose, calls: count(), usd: sql<number>`sum(${spending.usd})` })
			.from(spending)
			.where(gte(spending.at, at(addDays(dayOf(now), 1 - length))))
			.groupBy(quarter, spending.purpose);
		for (const { quarter, purpose, calls, usd } of rows) {
			const spent = days.get(dayOf(new Date(quarter * QUARTER_MS)));
			if (!spent) continue;
			spent.usd += usd;
			spent.calls += calls;
			spent.by[purpose] = (spent.by[purpose] ?? 0) + usd;
		}
		return [...days.values()];
	}
}
