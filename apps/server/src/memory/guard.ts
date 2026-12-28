import { en } from "../i18n/en.ts";
import { say } from "../i18n/say.ts";
import { vi } from "../i18n/vi.ts";
import { hideKeys, hideSecrets } from "../text.ts";

export const MAX_LEN = 175;
export const MAX_DETAIL = 2000;
const CATEGORIES = ["personal", "work"] as const;
type Category = (typeof CATEGORIES)[number];
/** Labels of every language count, so notes stay valid when the owner changes theirs. */
const LABELS = [en, vi({ self: "", owner: "" })].flatMap(({ memory }) =>
	CATEGORIES.flatMap((category) => memory.labels[category].map((label) => ({ category, label }))),
);

// What is sensitive is a value, such as a password, and never a word, such as "password": the owner's work may well be the
// page for forgotten ones. These rules find most values, not all; the model is told to leave them out in the first place.

const PASSWORD =
	"mật khẩu|mat khau|mật mã|mat ma|passwords?|passwd|passphrase|passcode|mã truy cập|access code|pin|otp";
const NAME = `(?<![\\p{L}\\p{N}])(?:${PASSWORD}|token|secret|api[ _-]?key|key|khoá|khóa)(?![\\p{L}\\p{N}])`;
const NEAR = "[^.;]{0,40}?[\\s:=\"'“(]";
/** Mixes letters and digits as a password does, but is no algorithm, version, issue or measure, such as SHA256 or ABC-12. */
const MIXED =
	"(?!(?:(?:oauth|argon|sha-?|hs|rs|es|aes-?|base|utf-?|v)\\d[\\w.-]*|\\p{L}{2,10}-\\d+|\\d{1,2}-?\\p{L}+)(?![^\\s.,:)]))" +
	"(?=[^\\s/]*\\p{L})(?=[^\\s/]*\\d)[^\\s/]{6,}";
const rule = (body: string) => new RegExp(body, "giu");
/** In each, what comes before the value is the first group. */
const VALUES = [
	rule(`(${NAME}${NEAR})${MIXED}`),
	// "the password is hunter", but not "the password is required here".
	rule(`(${NAME}\\s*(?:(?:là|la|is)\\s|[:=])\\s*)[!-~]{3,}?(?=\\s*(?:nhé|nha|ạ)?\\s*(?:[,.;)\\n]|$))`),
	// Alone on the line below.
	rule(`(${NAME}[^\\n]*\\n\\s*)(?!https?:)[!-~]{4,}(?=[^\\S\\n]*(?:\\n|$))`),
	// A short code, but no year and no duration.
	rule(
		`((?<![\\p{L}\\p{N}])(?:${PASSWORD})(?![\\p{L}\\p{N}])${NEAR})(?<![\\w/-])(?!20[2-9]\\d(?!\\d))\\d{4,8}(?![\\w/-]|\\s*(?:giây|phút|giờ|ngày|lần|ký tự|người|ms|s|sec|min|hour|day|time|char|user))`,
	),
	// A key without a name, though not the id in an address of a page.
	rule("((?<![^\\s\"'“(:=]))(?=[\\w+/=-]*\\d)(?-i:(?=[\\w+/=-]*[a-z])(?=[\\w+/=-]*[A-Z]))[\\w+=-][\\w+/=-]{23,}"),
	// Numbers of accounts, cards, phones and people.
	rule(
		"((?<!\\d))(?:\\d{9,}|\\d{4}(?:[ -]\\d{4}){2,}|0\\d{2,3}[ .-]\\d{3}[ .-]\\d{3,4}|\\+\\d{2}[ .-]?\\d(?:[ .-]?\\d){7,})",
	),
	// Addresses for mail.
	rule("((?<![^\\s\"'“(:<]))[^\\s@\"'“(:<]+@[^\\s@]+\\.\\p{L}{2,}"),
	// What somebody earns.
	rule(
		"((?<!\\p{L})(?:lương|luong|thu nhập|salary|wages?|income)(?!\\p{L})[^.;\\n]{0,24}?)(?<![\\p{L}\\d])[$€£]?\\d[\\d.,]*\\s*(?:triệu|tr|nghìn|k|usd|vnd|eur|đ|đồng|\\$|€|£|m)(?!\\p{L})",
	),
];

/** Covers every sensitive value it finds and leaves the words around it. */
export function hideValues(input: string): string {
	const { hidden } = say();
	return VALUES.reduce((text, value) => text.replace(value, `$1${hidden}`), hideKeys(input.normalize("NFC")));
}
export const holdsValue = (text: string): boolean => hideValues(text) !== text.normalize("NFC");

/** A note that holds a sensitive value, which is only kept when the owner asks for exactly that. */
export class SensitiveValue extends Error {}

/** The note's category and label; throws a reason that is safe to show. Every conversation carries it, so it never has a value. */
export function classify(input: string): { category: Category; label: string; content: string } {
	const words = say().memory;
	if (input.includes("\n") || [...input].length > MAX_LEN) throw new Error(words.tooLong(MAX_LEN));
	const content = input.trim().normalize("NFC");
	const match = LABELS.find(({ label }) => content.startsWith(`${label}: `));
	if (!match) throw new Error(words.label(CATEGORIES.flatMap((c) => words.labels[c]).join(", ")));
	const body = content.slice(match.label.length + 2).trim();
	if (body.length < 2 || /[<>\p{Cc}]/u.test(body)) throw new Error(words.characters);
	if (holdsValue(body)) throw new SensitiveValue(words.valueInLine);
	return { ...match, content };
}

/** The longer part of a note. `asked`: the owner wants a sensitive value in it kept. Throws a reason that is safe to show. */
export function checkDetail(input: string, asked = false): string {
	const detail = input.replaceAll("\r\n", "\n").trim().normalize("NFC");
	const words = say().memory;
	if ([...detail].length > MAX_DETAIL) throw new Error(words.detailTooLong(MAX_DETAIL));
	if (!asked && holdsValue(detail)) throw new SensitiveValue(words.value);
	return detail;
}

const W = "[\\p{L}\\p{N}_]";
const MONEY = new RegExp(
	`(?<!${W})(?:lương|số tài khoản|stk|chuyển khoản|bank account|account number|thẻ tín dụng|credit card|cmnd|cccd|` +
		`hộ chiếu|passport|payroll|salary)(?!${W})`,
	"iu",
);
/**
 * Whether something that others said may be recorded at all. Nobody asked for it and anybody may have written it, so this
 * is stricter: also nothing about money or papers, and no links.
 */
export const mayKeep = (text: string): boolean =>
	!holdsValue(text) && hideSecrets(text) === text && !MONEY.test(text.normalize("NFC")) && !/:\/\/|\bwww\./.test(text);
