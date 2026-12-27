/** Clocks and calendars of the owner's time zone, whatever the computer is set to. Summer time included. */
import { me } from "./profile.ts";

const MINUTE = 60_000;

interface Local {
	/** 2026-12-31 */
	day: string;
	/** 23:59 */
	time: string;
	second: string;
	/** 0 for Sunday. */
	weekday: number;
	/** Minutes ahead of UTC. */
	offset: number;
}

let format: { zone: string; at: Intl.DateTimeFormat } | undefined;
/** `date` as a clock and a calendar there show it. */
export function local(date: Date): Local {
	const zone = me().timeZone;
	if (format?.zone !== zone)
		format = {
			zone,
			at: new Intl.DateTimeFormat("en-US", {
				timeZone: zone,
				hourCycle: "h23",
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
				hour: "2-digit",
				minute: "2-digit",
				second: "2-digit",
			}),
		};
	const p = Object.fromEntries(format.at.formatToParts(date).map((x) => [x.type, x.value]));
	const [day, time] = [`${p.year}-${p.month}-${p.day}`, `${p.hour}:${p.minute}`];
	const shown = Date.parse(`${day}T${time}:${p.second}Z`);
	return {
		day,
		time,
		second: p.second!,
		weekday: new Date(shown).getUTCDay(),
		offset: Math.round((shown - date.getTime()) / MINUTE),
	};
}

/** The moment at which it is `time` there; the next one that exists where summer time skips it. */
export function at(day: string, time = "00:00"): Date {
	const shown = Date.parse(`${day}T${time}:00Z`);
	if (Number.isNaN(shown)) return new Date(Number.NaN);
	const before = local(new Date(shown - 24 * 60 * MINUTE)).offset;
	const found = [before, local(new Date(shown + 24 * 60 * MINUTE)).offset]
		.map((offset) => new Date(shown - offset * MINUTE))
		.find((d) => local(d).day === day && local(d).time === time);
	return found ?? new Date(shown - before * MINUTE);
}

/** 2026-12-31 */
export const dayOf = (date: Date): string => local(date).day;
/** The day `count` days after `day`. */
export const addDays = (day: string, count: number): string =>
	new Date(Date.parse(`${day}T00:00:00Z`) + count * 24 * 60 * MINUTE).toISOString().slice(0, 10);

/** Whether a day written as 2026-12-31 exists. */
export const isDay = (day: string): boolean => {
	const start = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : Number.NaN;
	return !Number.isNaN(start) && new Date(start).toISOString().startsWith(day);
};

/** +07:00 */
export function offset(date: Date): string {
	const minutes = local(date).offset;
	const two = (n: number) => String(n).padStart(2, "0");
	return `${minutes < 0 ? "-" : "+"}${two(Math.floor(Math.abs(minutes) / 60))}:${two(Math.abs(minutes) % 60)}`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** For the model, and the same whatever the language: [Mon 2026-12-14 18:31:36 +07]. */
export function stamp(date: Date): string {
	const { day, time, second, weekday } = local(date);
	return `[${WEEKDAYS[weekday]} ${day} ${time}:${second} ${offset(date).replace(/:00$/, "")}]`;
}

/** Hour and day, short: 18:31 14/12, or 18:31 14 Dec. */
export function when(date: Date): string {
	const { day, time } = local(date);
	const [, month, number] = day.split("-");
	if (me().language === "vi") return `${time} ${number}/${month}`;
	const name = new Date(`${day}T00:00:00Z`).toLocaleString("en", { month: "short", timeZone: "UTC" });
	return `${time} ${Number(number)} ${name}`;
}
