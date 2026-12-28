import { type Decider, sureOf } from "../engine/decider.ts";
import { errorKind, log } from "../log.ts";

/**
 * Whether texts hold a password or the like that has no shape a rule could find, such as one of plain words. Asked after
 * the rules in guard.ts, so what they find goes nowhere. When there is no answer, those rules stand alone.
 */
export async function secretsIn(decider: Decider, texts: string[]): Promise<boolean[]> {
	const none = texts.map(() => false);
	if (decider.mode === "off" || texts.length === 0) return none;
	try {
		const questions = texts.map((_, i) => [
			`text_${i + 1}`,
			{
				type: "bool" as const,
				instructions: `Does text_${i + 1} give away a secret itself: the password, PIN, code, key or token that someone would type in?`,
				criteria: {
					true: "The secret itself is written there, also when it is made of ordinary words",
					false:
						"It only talks about passwords, keys, codes or tokens, such as how a feature deals with them, their rules, or where they are kept",
				},
			},
		]);
		const state = Object.fromEntries(texts.map((text, i) => [`text_${i + 1}`, text]));
		const answers = await decider.decide("memory", state, Object.fromEntries(questions));
		return texts.map((_, i) => sureOf(answers, `text_${i + 1}`) === true);
	} catch (error) {
		log("secrets.failed", { error: errorKind(error) });
		return none;
	}
}
