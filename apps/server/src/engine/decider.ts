import type { ClassifierAnswer, ClassifierQuestion, JsonObject } from "@earendil-works/pi-ai";
import { and, count, eq, sql } from "drizzle-orm";
import type { Db } from "../db.ts";
import { errorKind, log } from "../log.ts";
import { decisions } from "../schema.ts";
import type { Purpose } from "../spending.ts";

/**
 * Decision models write no text: they answer questions with yes, no or a choice, and say how sure they are. That is
 * quick and cheap, so they sort things out before a model that writes has to read them.
 */

/** off: never asked. try: asked as well, only to compare the answers. on: what it is sure of counts. */
export const MODES = ["off", "try", "on"] as const;
export type Mode = (typeof MODES)[number];

export type Questions = Record<string, ClassifierQuestion>;
export type Answers = Record<string, ClassifierAnswer>;

/** One answer, for the comparison. Holds nothing of what was read. */
export interface Outcome {
	question: string;
	said: boolean;
	sure: boolean;
	/** Whether the model that writes came to the same. null: nobody else was asked. */
	agreed: boolean | null;
}

export interface Decider {
	readonly mode: Mode;
	/** Rejects when there is no answer to every question. */
	decide(purpose: Purpose, state: JsonObject, questions: Questions): Promise<Answers>;
	/** Never rejects. */
	record(purpose: Purpose, outcomes: Outcome[]): Promise<void>;
}

export const NO_DECIDER: Decider = {
	mode: "off",
	decide: () => Promise.reject(new Error("No decision model")),
	record: async () => {},
};

/** From here on an answer counts. Below, the model that writes reads for itself, as if nobody had been asked. */
const SURE = 0.9;

/** Yes or no, or undefined when it is not sure. */
export function sureOf(answers: Answers, question: string): boolean | undefined {
	const answer = answers[question];
	if (answer?.type !== "bool") return undefined;
	return answer.probability >= SURE ? true : answer.probability <= 1 - SURE ? false : undefined;
}

/** The option it is sure of. */
export function choiceOf(answers: Answers, question: string): string | undefined {
	const answer = answers[question];
	if (answer?.type !== "choice") return undefined;
	return (answer.probabilities[answer.choice] ?? 0) >= SURE ? answer.choice : undefined;
}

/** Whether what `said` says is what `other` says. */
export const compared = <T>(question: string, said: T | undefined, other: T, yes = Boolean(said)): Outcome => ({
	question,
	said: yes,
	sure: said !== undefined,
	agreed: said === undefined ? null : said === other,
});

/** How the answers of a decision model compare with those of the model that writes. */
export class Decisions {
	readonly #db: Db;
	constructor(db: Db) {
		this.#db = db;
	}

	async add(model: string, purpose: Purpose, outcomes: Outcome[]): Promise<void> {
		if (outcomes.length === 0) return;
		try {
			await this.#db.insert(decisions).values(outcomes.map((o) => ({ ...o, model, purpose })));
		} catch (error) {
			log("decisions.failed", { error: errorKind(error) });
		}
	}

	/** Of one model, for each question. `right`: of those it was sure of and that could be compared. */
	summary(model: string) {
		const when = (condition: ReturnType<typeof sql>) => sql<number>`coalesce(sum(${condition}), 0)`;
		const { said, sure, agreed } = decisions;
		return this.#db
			.select({
				purpose: decisions.purpose,
				question: decisions.question,
				total: count(),
				yes: when(sql`${said}`),
				compared: when(sql`${sure} and ${agreed} is not null`),
				right: when(sql`${sure} and ${agreed} is 1`),
			})
			.from(decisions)
			.where(and(eq(decisions.model, model)))
			.groupBy(decisions.purpose, decisions.question);
	}
}
