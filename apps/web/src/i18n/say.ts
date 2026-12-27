import type { SessionInfo } from "@linhchi/api";
import { en } from "./en.ts";
import { vi } from "./vi.ts";

type Words = ReturnType<typeof en>;

const NOBODY = { assistant: "", owner: "", calls: { self: "em", owner: "bạn" }, timeZone: undefined };
const make = ({ language, profile }: Pick<SessionInfo, "language" | "profile">) => {
	const { assistant, calls, timeZone } = profile ?? NOBODY;
	const names = { assistant, self: calls.self, owner: calls.owner };
	return {
		language,
		/** Undefined before signing in: that of the browser. */
		timeZone,
		assistant,
		words: language === "vi" ? vi(names) : en(names),
	};
};

let current = make({ language: navigator.language.startsWith("vi") ? "vi" : "en", profile: null });
/** The words and the clock in force. The page is drawn anew when they change, so reading them while drawing is enough. */
export const locale = () => current;
export const say = (): Words => current.words;

let key = "";
/** Takes over what the server says about language and names. Returns a key that changes with them. */
export function speak({ language, profile }: SessionInfo): string {
	const next = JSON.stringify([language, profile]);
	if (next !== key) {
		key = next;
		current = make({ language, profile });
		document.documentElement.lang = language;
		document.title = current.assistant || current.words.title;
	}
	return key;
}
