import { me } from "../profile.ts";
import { addDays, local, at as moment } from "../time.ts";
import type { ItemKind } from "./triage.ts";

const HOUR = 3600_000;

/** `at`, or the next moment the owner may be disturbed: on their working days, in their working hours. */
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

const FIRST: Record<ItemKind, number> = { ops: HOUR / 2, review: HOUR, question: HOUR / 2, note: 0 };
export const MAX_REMINDERS = 2;

/** When to remind the owner of a request for the first time. What is urgent does not wait for the office to open. */
export function firstReminder(kind: ItemKind, urgent: boolean, askedAt: Date): Date | null {
	if (kind === "note") return null;
	const at = new Date(askedAt.getTime() + FIRST[kind]);
	return urgent ? at : workTime(at);
}

/** The one after `count` reminders, or null: from then on only the morning report lists it. */
export function nextReminder(kind: ItemKind, urgent: boolean, count: number, now: Date): Date | null {
	if (count >= MAX_REMINDERS) return null;
	if (kind === "ops") {
		const at = new Date(now.getTime() + 2 * HOUR);
		return urgent ? at : workTime(at);
	}
	return workTime(moment(addDays(local(now).day, 1), me().opens));
}
