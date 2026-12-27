/** Schedules in words. What cannot be said simply stays a cron pattern. */
import { say } from "@/i18n/say";

/** Monday first. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0];

export interface Repeat {
	every: "day" | "workday" | "week" | "custom";
	/** 08:00 */
	time: string;
	days: number[];
	cron: string;
}

const AT = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6](?:,[0-6])*)$/;

export function readCron(cron: string): Repeat {
	const [, minute, hour, on] = AT.exec(cron.trim()) ?? [];
	if (!minute || !hour || !on) return { every: "custom", time: "08:00", days: [1], cron };
	const time = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
	if (on === "*") return { every: "day", time, days: [1], cron };
	if (on === "1-5") return { every: "workday", time, days: [1], cron };
	return { every: "week", time, days: on.split(",").map(Number), cron };
}

export function writeCron({ every, time, days, cron }: Repeat): string {
	if (every === "custom") return cron.trim();
	const [hour, minute] = time.split(":").map(Number);
	const on = every === "day" ? "*" : every === "workday" ? "1-5" : [...days].sort().join(",");
	return `${minute} ${hour} * * ${on}`;
}

export function sayCron(cron: string): string {
	const { schedules: words, weekdays } = say();
	const { every, time, days } = readCron(cron);
	if (every === "day") return words.everyDay(time);
	if (every === "workday") return words.everyWorkday(time);
	if (every === "week")
		return words.onDays(
			WEEK.filter((d) => days.includes(d)).map((d) => weekdays[d]!),
			time,
		);
	if (cron === "* * * * *") return words.everyMinute;
	const minutes = /^\*\/(\d+) \* \* \* \*$/.exec(cron)?.[1];
	if (minutes) return words.everyMinutes(minutes);
	const minute = /^(\d+) \* \* \* \*$/.exec(cron)?.[1];
	if (minute) return words.everyHour(minute);
	return `Cron ${cron}`;
}
