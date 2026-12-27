import { me } from "../profile.ts";
import { en } from "./en.ts";
import { vi } from "./vi.ts";

/** Everything a person may read. What only the model reads is in English, next to the code that sends it. */
export type Messages = typeof en;

let made: { key: string; messages: Messages } | undefined;
/** The words of the owner's language, with the forms of address they chose. Read each time: they can change it. */
export function say(): Messages {
	const { language, calls } = me();
	const key = `${language} ${calls.self} ${calls.owner}`;
	if (made?.key !== key) made = { key, messages: language === "vi" ? vi(calls) : en };
	return made.messages;
}
