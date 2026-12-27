import type { AssistantMessage } from "@earendil-works/pi-ai";
import { sql } from "drizzle-orm";
import type { Db } from "./db.ts";
import { errorKind, log } from "./log.ts";
import { me } from "./profile.ts";
import { spending } from "./schema.ts";
import { addDays, dayOf } from "./time.ts";

/**
 * What a model call was for. event: a message that a service sent. compact: shortening a conversation. requests: sorting
 * what others wrote to the owner. check: a schedule that keeps an eye on something.
 */
export type Purpose = "owner" | "schedule" | "event" | "compact" | "requests" | "check";

export interface DaySpent {
	/** 2026-12-31, on the owner's calendar. */
	day: string;
	usd: number;
	calls: number;
	by: Record<string, number>;
}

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

	/** The last `count` days, today last, also those on which nothing was spent. */
	async days(count: number, now = new Date()): Promise<DaySpent[]> {
		const days = new Map<string, DaySpent>();
		for (let i = count - 1; i >= 0; i--) {
			const day = addDays(dayOf(now), -i);
			days.set(day, { day, usd: 0, calls: 0, by: {} });
		}
		const zone = me().timeZone;
		const { rows } = await this.#db.execute<{ day: string; purpose: string; calls: number; usd: number }>(sql`
			select to_char(at at time zone ${zone}, 'YYYY-MM-DD') as day, purpose, count(*)::int as calls, sum(usd) as usd
			from spending where at >= ${days.keys().next().value}::date::timestamp at time zone ${zone} group by 1, 2`);
		for (const { day, purpose, calls, usd } of rows) {
			const spent = days.get(day);
			if (!spent) continue;
			spent.usd += usd;
			spent.calls += calls;
			spent.by[purpose] = usd;
		}
		return [...days.values()];
	}
}
