import { say } from "./i18n/say.ts";

/** One line of at most `max` characters; "" when it is no text. */
export const line = (value: unknown, max: number) => {
	const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
	return text.length > max ? `${text.slice(0, max - 1).toWellFormed()}…` : text;
};

/** What a text is found by: its words in lower case, without accents. */
export const words = (text: string): Set<string> =>
	new Set(
		text
			.normalize("NFD")
			.replace(/[\u0300-\u036f]/g, "")
			.replace(/[đĐ]/g, "d")
			.toLowerCase()
			.match(/[a-z0-9]+/g),
	);

/** The JSON object in an answer; empty when there is none. */
export function jsonIn(answer: string): Record<string, unknown> {
	try {
		const body = JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1));
		return body && typeof body === "object" ? body : {};
	} catch {
		return {};
	}
}

const KEYS =
	/\b(?:xox[a-z]-[\w-]+|gh[pousr]_\w{20,}|github_(?:pat)_\w+|lin_api_\w+|glpat-[\w-]{16,}|sk-[\w-]{16,}|AKIA\w{16}|AIza[\w-]{30,}|eyJ[\w-]+\.[\w-]+\.[\w-]*)/g;
const NAMED = /((?:password|passwd|mật khẩu|mat khau|secret|token|api[_ -]?key)\s*(?:là|la|is|[:=])\s*)\S+/giu;
const IN_URL = /(\w+:\/\/[^\s:/@]+:)[^\s@]+@/g;

/** Whether a text holds something with the shape of a key. */
export const looksSecret = (text: string) => text.search(KEYS) >= 0 || /-----BEGIN [^-]*PRIVATE KEY-----/.test(text);

/** Hides what has the shape of a key, wherever it stands. */
export function hideKeys(text: string): string {
	const { hidden } = say();
	return text
		.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*-----|$)/g, hidden)
		.replace(KEYS, hidden)
		.replace(IN_URL, `$1${hidden}@`);
}

/** Hides what looks like a secret before a text goes to the model. Fewer leaks, not none. */
export const hideSecrets = (text: string): string => hideKeys(text).replace(NAMED, `$1${say().hidden}`);
