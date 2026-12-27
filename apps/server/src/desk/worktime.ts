import { me } from "../profile.ts";
import { addDays, local, at as moment } from "../time.ts";
import type { ItemKind } from "./triage.ts";

const HOUR = 3600_000;

/** Whether the owner set no limits. */
const isAlways = () => {
	const { workdays, opens, closes } = me();
	return workdays.length === 7 && opens === "00:00" && closes === "24:00";
};

/** `at`, or the next moment the owner may be disturbed: on the days and in the hours they chose. */
export function workTime(at: Date): Date {
	const { workdays, opens, closes } = me();
	const now = local(at);
	const isWorkday = (day: string) => workdays.includes(new Date(`${day}T00:00:00Z`).getUTCDay());
	if (isWorkday(now.day) && now.time >= opens && now.time < closes) return at;
	let day = now.time < opens ? now.day : addDays(now.day, 1);
	while (!isWorkday(day)) day = addDays(day, 1);
	return moment(day, opens);
}
export const isWorkTime = (at: Date) => workTime(at).getTime() === at.getTime();

export const MAX_REMINDERS = 2;

/** When to remind the owner of a request for the first time. What is urgent does not wait for their hours. */
export function firstReminder(kind: ItemKind, urgent: boolean, askedAt: Date): Date | null {
	if (kind === "note") return null;
	return urgent ? new Date(askedAt.getTime() + HOUR / 2) : workTime(new Date(askedAt.getTime() + HOUR));
}

/** The one after `count` reminders, or null: from then on only the list of what waits has it. */
export function nextReminder(urgent: boolean, count: number, now: Date): Date | null {
	if (count >= MAX_REMINDERS) return null;
	if (urgent) return new Date(now.getTime() + 2 * HOUR);
	return workTime(moment(addDays(local(now).day, 1), isAlways() ? "09:00" : me().opens));
}
