import type { AssistantMessage } from "@earendil-works/pi-ai";
import type pg from "pg";
import { errorKind, log } from "./log.ts";
import { me } from "./profile.ts";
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
	readonly #pool: pg.Pool;
	constructor(pool: pg.Pool) {
		this.#pool = pool;
	}

	/** Never rejects: an answer matters more than its price. */
	async add(purpose: Purpose, { model, usage }: Pick<AssistantMessage, "model" | "usage">): Promise<void> {
		if (usage.totalTokens === 0) return;
		try {
			await this.#pool.query(
				`insert into spending (purpose, model, input, output, cache_read, cache_write, usd)
				 values ($1, $2, $3, $4, $5, $6, $7)`,
				[purpose, model, usage.input, usage.output, usage.cacheRead, usage.cacheWrite, usage.cost.total],
			);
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
		const { rows } = await this.#pool.query(
			`select to_char(at at time zone $2, 'YYYY-MM-DD') as day, purpose, count(*)::int as calls, sum(usd) as usd
			 from spending where at >= $1::date::timestamp at time zone $2 group by 1, 2`,
			[days.keys().next().value, me().timeZone],
		);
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
