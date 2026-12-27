import { type Account, type Busy, type Thing, texts, type Watch, when } from "../../plugin.ts";

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const CALENDAR = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const MINUTE = 60_000;

const words = texts({
	en: {
		mail: (account: string) => `${account}: new important mail.`,
		event: (event: string) => `New or changed event: ${event}`,
		soon: (event: string) => `Starting soon: ${event}`,
		gone: (account: string) => `An event was cancelled or moved in the calendar ${account}`,
	},
	vi: () => ({
		mail: (account) => `${account}: có thư quan trọng mới.`,
		event: (event) => `Lịch mới hoặc thay đổi: ${event}`,
		soon: (event) => `Sắp họp: ${event}`,
		gone: (account) => `Sự kiện đã huỷ hoặc đổi giờ trong lịch ${account}`,
	}),
});

interface Event {
	id: string;
	etag: string;
	status?: string;
	transparency?: string;
	start?: { dateTime?: string };
	end?: { dateTime?: string };
	attendees?: { self?: boolean; responseStatus?: string }[];
}

/** Important mail (24 h), events (48 h) and those about to start. Only ids, versions and times are kept. */
export function watchGoogle(account: Pick<Account, "title" | "fetch" | "signal">, groups: readonly string[]): Watch {
	async function pages<T>(base: string, params: Record<string, string>, items: string): Promise<T[]> {
		const all: T[] = [];
		const url = new URL(base);
		for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
		for (;;) {
			const signal = AbortSignal.any([account.signal, AbortSignal.timeout(30_000)]);
			const response = await account.fetch(base)(url.href, { signal });
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const page = (await response.json()) as Record<string, unknown>;
			all.push(...((page[items] as T[] | undefined) ?? []));
			if (!page.nextPageToken) return all;
			url.searchParams.set("pageToken", page.nextPageToken as string);
		}
	}
	return {
		everyMinutes: 5,
		async check(now) {
			const { title } = account;
			const [mail, events] = await Promise.all([
				groups.includes("gmail")
					? pages<{ id: string }>(GMAIL, { q: "in:inbox is:important newer_than:1d", maxResults: "100" }, "messages")
					: [],
				groups.includes("calendar")
					? pages<Event>(
							CALENDAR,
							{
								timeMin: now.toISOString(),
								timeMax: new Date(now.getTime() + 48 * 60 * MINUTE).toISOString(),
								singleEvents: "true",
								maxResults: "250",
							},
							"items",
						)
					: [],
			]);
			const things: Thing[] = mail.map((m) => ({ key: `mail:${m.id}`, version: 1, news: words().mail(title) }));
			const busy: Busy[] = [];
			for (const e of events) {
				if (e.status === "cancelled" || !e.start?.dateTime || !e.end?.dateTime) continue;
				const start = Date.parse(e.start.dateTime);
				const end = Date.parse(e.end.dateTime);
				const label = `${title} ${when(new Date(start))}`;
				const gone = { text: words().gone(title), until: end };
				things.push({ key: `event:${e.id}`, version: e.etag, news: words().event(label), gone });
				if (start > now.getTime() && start <= now.getTime() + 15 * MINUTE)
					things.push({ key: `soon:${e.id}`, version: start, news: words().soon(label) });
				const declined = e.attendees?.find((x) => x.self)?.responseStatus === "declined";
				if (e.transparency !== "transparent" && !declined) busy.push({ key: e.id, start, end, label });
			}
			return { things, busy };
		},
	};
}
