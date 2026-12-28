import { en } from "../i18n/en.ts";
import { say } from "../i18n/say.ts";
import { vi } from "../i18n/vi.ts";
import { hideSecrets } from "../text.ts";

// These rules reduce, not eliminate, the chance of storing secrets.
export const MAX_LEN = 175;
const CATEGORIES = ["personal", "work"] as const;
type Category = (typeof CATEGORIES)[number];
/** Labels of every language count, so notes stay valid when the owner changes theirs. */
const LABELS = [en, vi({ self: "", owner: "" })].flatMap(({ memory }) =>
	CATEGORIES.flatMap((category) => memory.labels[category].map((label) => ({ category, label }))),
);

const W = "[\\p{L}\\p{N}_]"; // Python's \w; JavaScript's \b and \w are ASCII only
const word = (body: string, flags = "u") => new RegExp(`(?<!${W})(?:${body})(?!${W})`, flags);

const WORK_TERMS = word(
	"cong ty|cong viec|du an|slack|work|deadline|team|nhom|phong ban|dong nghiep|project|company|" +
		"nha cung cap|bao cao noi bo|hop|lich hop|trien khai|doanh nghiep|nhan vien|doi tac|khach|giam doc|" +
		"repository|production|may chu",
);
/** Ordinary words at work, as in "the forgotten password page". In a private note they rather announce a secret. */
const TECHNICAL = word(
	`access code|passcode|api[ -]?key|apikey|signature|webhook secret|secret|password|passphrase|credential${W}*|key|` +
		`token|auth${W}*|bearer|otp|pin|cookie|session|mat khau|mat ma|khoa|bao mat|email|source code|ma nguon|ma truy cap`,
);
const SENSITIVE = [
	word(
		"tuyet mat|han che pho bien|khong chia se|restricted|proprietary|thong tin lien he|ho so nhan su|" +
			"bang luong|loi nhuan|bien loi nhuan|gia tri hop dong",
	),
	word(
		"confidential|private|internal|salary|client|customer|nda|contract|bi mat|" +
			"noi bo|nhay cam|tai khoan|khach hang|doi tac|thu nhap|hop dong|ngan sach|doanh thu|" +
			"tai chinh|chi phi|don gia|gia ban|gia mua|sdt|dien thoai|dia chi|" +
			"du lieu ca nhan|cmnd|cccd|ho chieu|so the|stk",
	),
	word(
		"account (?:number|details)|bank account|credit card|debit card|card number|social security|ssn|passport|" +
			"phone|address|wages?|income|budget|revenue|profit|price|customers|clients",
	),
	new RegExp(`\\p{Nd}{5}|${W}{15}|_|//|${W}\\.${W}|(?:\\p{Nd}[ .-]*){9}|[A-Za-z0-9+/]{24,}`, "u"),
];

const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");

// A name for a secret with something close behind it that looks like one: letters mixed with digits, or a short code.
const NEAR = "(?!\\w)[^.;\\n]{0,24}?(?<!\\w)";
const NAMED_VALUE = new RegExp(
	`(?<!\\w)(?:mat khau|mat ma|password|passwd|passphrase|passcode|pass|token|secret|key|khoa|ma truy cap|access code)${NEAR}` +
		"(?!oauth|argon|sha\\d|hs\\d|rs\\d|es\\d|base\\d)(?=\\w*[a-z])(?=\\w*\\d)\\w{6,}",
);
const CODE = new RegExp(`(?<!\\w)(?:pin|otp|passcode|mat khau|password)${NEAR}(?<![\\w/-])\\d{4,8}(?![\\w/-])`);
/** Whether a text holds a secret itself, and not only a word for one. It finds most, not all. */
export function holdsSecret(input: string): boolean {
	const text = input.normalize("NFC");
	return hideSecrets(text) !== text || NAMED_VALUE.test(plain(text)) || CODE.test(plain(text));
}

/** The note's category and label; throws a reason that is safe to show. */
export function classify(input: string): { category: Category; label: string; content: string } {
	const words = say().memory;
	if (input.includes("\n") || [...input].length > MAX_LEN) throw new Error(words.tooLong(MAX_LEN));
	const content = input.trim().normalize("NFC");
	const match = LABELS.find(({ label }) => content.startsWith(`${label}: `));
	if (!match) throw new Error(words.label(CATEGORIES.flatMap((c) => words.labels[c]).join(", ")));
	const body = content.slice(match.label.length + 2).trim();
	if (!/^[\p{L}\p{N}_ ,./()+–:%#&'’-]{2,175}$/u.test(body)) throw new Error(words.characters);
	const lower = content.toLowerCase();
	if (word("lương|luong").test(lower) || word("mật(?! (?:khẩu|mã))").test(lower)) throw new Error(words.salary);
	let text = plain(content);
	if (holdsSecret(content) || (match.category === "personal" && TECHNICAL.test(text))) throw new Error(words.sensitive);
	if (match.category === "personal" && WORK_TERMS.test(text)) throw new Error(words.isWork);
	// Technology names, versions, times and dates are fine; other dotted names, addresses and long digit runs are not.
	text = text.replace(/\b(node|next|vue|react|express|nuxt)\.js\b/g, "$1js").replace(/(?<!\w)\.net\b/g, "dotnet");
	if (/\d+\.\d+\.\d+\.\d+/.test(text)) throw new Error(words.address);
	text = text
		.replace(/\bv?\d{1,3}(?:\.\d{1,3}){1,2}\b(?!\.\d)/g, "version")
		.replace(/\b\d{1,2}[:/]\d{1,2}(?:\/\d{2,4})?\b/g, "time");
	if (SENSITIVE.some((pattern) => pattern.test(text))) throw new Error(words.sensitive);
	return { ...match, content };
}

export const MAX_DETAIL = 2000;
/**
 * The longer part of a note is only opened when needed, and has room for ordinary words such as email or token. So only
 * what has the shape of a secret is refused. Throws a reason that is safe to show.
 */
export function checkDetail(input: string): string {
	const detail = input.replaceAll("\r\n", "\n").trim().normalize("NFC");
	const words = say().memory;
	if ([...detail].length > MAX_DETAIL) throw new Error(words.detailTooLong(MAX_DETAIL));
	if (holdsSecret(detail)) throw new Error(words.secret);
	return detail;
}

const PRIVATE = word(
	"so tai khoan|stk|chuyen khoan|bank account|account number|the tin dung|" +
		"credit card|cmnd|cccd|ho chieu|passport|bang luong|payroll|salary",
);
/** Whether something that others said may be recorded at all: no secrets, money, ways to reach people, or addresses. */
export const mayKeep = (text: string): boolean =>
	!holdsSecret(text) &&
	!word("lương").test(text.toLowerCase().normalize("NFC")) &&
	!PRIVATE.test(plain(text)) &&
	!/(?:\p{Nd}[ .-]*){9}|\S@\S+\.\S|:\/\/|\bwww\./u.test(text);
