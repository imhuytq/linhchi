import type { ClassifierAnswer, ClassifierQuestion, JsonObject } from "@earendil-works/pi-ai";
import type { Purpose } from "../spending.ts";

/**
 * Decision models write no text: they answer questions with yes, no or a choice, and say how sure they are. That is
 * quick and cheap, so they sort things out before a model that writes has to read them.
 */

/** off: never asked. on: what it is sure of counts. */
export const MODES = ["off", "on"] as const;
export type Mode = (typeof MODES)[number];

export type Questions = Record<string, ClassifierQuestion>;
export type Answers = Record<string, ClassifierAnswer>;

export interface Decider {
	readonly mode: Mode;
	/** Rejects when there is no answer to every question. */
	decide(purpose: Purpose, state: JsonObject, questions: Questions): Promise<Answers>;
}

export const NO_DECIDER: Decider = {
	mode: "off",
	decide: () => Promise.reject(new Error("No decision model")),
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
