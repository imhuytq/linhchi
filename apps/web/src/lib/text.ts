import { locale, say } from "@/i18n/say";

/** Formatters for the owner's language and clock, made again when those change. */
function make({ language, timeZone }: ReturnType<typeof locale>) {
	const tag = language === "vi" ? "vi" : "en-GB";
	const month = language === "vi" ? ("numeric" as const) : ("short" as const);
	const dates = (options: Intl.DateTimeFormatOptions, zone = timeZone, by = tag) =>
		new Intl.DateTimeFormat(by, { ...(zone ? { timeZone: zone } : {}), ...options });
	const time = { hour: "2-digit", minute: "2-digit" } as const;
	const day = { day: "numeric", month } as const;
	return {
		clock: dates(time),
		day: dates(day),
		full: dates({ weekday: "short", ...day, ...time }),
		year: dates({ year: "numeric" }),
		input: dates({ dateStyle: "short", timeStyle: "short" }, timeZone, "sv-SE"),
		date: dates(day, "UTC"),
		cents: new Intl.NumberFormat(tag, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
		mills: new Intl.NumberFormat(tag, { maximumFractionDigits: 4 }),
		whole: new Intl.NumberFormat(tag),
	};
}
let made: { of: ReturnType<typeof locale>; as: ReturnType<typeof make> } | undefined;
function formats() {
	const now = locale();
	if (made?.of !== now) made = { of: now, as: make(now) };
	return made.as;
}

/** 14:05, or 14:05 26/12 on another day. */
export function when(at: string): string {
	const { clock, day } = formats();
	const date = new Date(at);
	const time = clock.format(date);
	return day.format(date) === day.format(new Date()) ? time : `${time} ${day.format(date)}`;
}

/** The year is said only when it is not this one. */
export const fullTime = (at: string) => {
	const { full, year } = formats();
	const date = new Date(at);
	const on = year.format(date);
	return on === year.format(new Date()) ? full.format(date) : `${full.format(date)} (${on})`;
};

/** As a datetime-local input takes it. */
export const inputTime = (at: string) => formats().input.format(new Date(at)).replace(" ", "T");

/** 2026-12-31 → 31/12, or 31 Dec */
export const dayName = (date: string) => formats().date.format(new Date(`${date}T00:00:00Z`));

/** Asia/Ho_Chi_Minh → Ho Chi Minh */
export const clockPlace = () => (locale().timeZone ?? "UTC").split("/").at(-1)!.replaceAll("_", " ");

/** Amounts below a cent keep the digits that say something. */
export const usd = (amount: number) => {
	const { cents, mills } = formats();
	return (amount > 0 && amount < 0.01 ? mills : cents).format(amount);
};
export const whole = (n: number) => formats().whole.format(n);

export function ago(at: string): string {
	const words = say();
	const minutes = Math.max(1, Math.round((Date.now() - Date.parse(at)) / 60_000));
	if (minutes < 60) return words.minutes(minutes);
	return minutes < 48 * 60 ? words.hours(Math.round(minutes / 60)) : words.days(Math.round(minutes / 60 / 24));
}

/** Button labels are made for Telegram, which has no icons of its own. */
export const plain = (label: string) => label.replace(/^[^\p{L}\p{N}@]+/u, "");

/** google_work__search_threads → google work: search threads */
export const toolLabel = (name: string) =>
	name
		.replace("__", ": ")
		.replace(/^(\w+): \1_/, "$1: ")
		.replaceAll(/[_-]/g, " ");

/** The second form is that of older messages. */
const REPLY = /^\[(?:↩|Trả lời thẻ) R(\d+)\] /;
/** A message about a request carries its number in front. */
export function aboutRequest(text: string): { request: string | undefined; text: string } {
	const found = REPLY.exec(text);
	return { request: found?.[1], text: found ? text.slice(found[0].length) : text };
}
