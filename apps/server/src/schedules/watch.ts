import { say } from "../i18n/say.ts";
import { errorKind } from "../log.ts";
import { me } from "../profile.ts";
import { SignInRequired, type TokenSource } from "../services/oauth.ts";
import type { Store } from "../store.ts";
import { when } from "../time.ts";

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const CALENDAR = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const KEY = "watch";
const MINUTE = 60_000;

export interface WatchedAccount {
	name: string;
	mail: boolean;
	calendar: boolean;
	/** Adds the account's token. */
	fetch: (url: string) => Promise<Response>;
}

export const watchedAccounts = (sources: ReadonlyMap<string, TokenSource>): WatchedAccount[] =>
	me().google.flatMap(({ name, groups }) => {
		const source = sources.get(`google-${name}`);
		const mail = groups.includes("gmail");
		const calendar = groups.includes("calendar");
		if (!source || !(mail || calendar)) return [];
		return [
			{
				name,
				mail,
				calendar,
				fetch: (url: string) => source.fetchFor(url)(url, { signal: AbortSignal.timeout(30_000) }),
			},
		];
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
type Seen = Record<string, unknown>;

async function pages<T>(
	account: WatchedAccount,
	base: string,
	params: Record<string, string>,
	items: string,
): Promise<T[]> {
	const all: T[] = [];
	const url = new URL(base);
	for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
	for (;;) {
		const response = await account.fetch(url.href);
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const page = (await response.json()) as Record<string, unknown>;
		all.push(...((page[items] as T[] | undefined) ?? []));
		if (!page.nextPageToken) return all;
		url.searchParams.set("pageToken", page.nextPageToken as string);
	}
}

/**
 * Finds what is new in mail and calendars without a model: important mail (24 h), new or changed events (48 h), events
 * about to start, overlaps between accounts, accounts that fail or recover. Keeps only ids, versions and times, and
 * alerts never carry titles or senders. The first check is a silent baseline.
 */
export class Watch {
	readonly #store: Store;
	readonly #accounts: readonly WatchedAccount[];
	#next: Seen | undefined;

	constructor(store: Store, accounts: readonly WatchedAccount[]) {
		this.#store = store;
		this.#accounts = accounts;
	}

	async check(now = new Date()): Promise<string[]> {
		const words = say().alerts;
		const old = await this.#store.setting<Seen>(KEY);
		const seen: Seen = {};
		const alerts: string[] = [];
		const events: { start: number; end: number; key: string; label: string }[] = [];
		const healthy = new Set<string>();
		const note = (key: string, version: unknown, text: string) => {
			seen[key] = version;
			if (old && JSON.stringify(old[key]) !== JSON.stringify(version)) alerts.push(text);
		};

		const results = await Promise.allSettled(
			this.#accounts.map(async (a) => ({
				mail: a.mail
					? await pages<{ id: string }>(
							a,
							GMAIL,
							{ q: "in:inbox is:important newer_than:1d", maxResults: "100" },
							"messages",
						)
					: [],
				calendar: a.calendar
					? await pages<Event>(
							a,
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
			})),
		);
		for (const [i, { name }] of this.#accounts.entries()) {
			const result = results[i]!;
			if (result.status === "rejected") {
				const { reason } = result;
				const why = reason instanceof SignInRequired ? words.signIn : errorKind(reason);
				seen[`failed:${name}`] = 1;
				if (!old?.[`failed:${name}`]) alerts.push(words.failed(name, why));
				// Keep what was known, so a temporary failure does not look like cancellations.
				const own = (key: string) =>
					key.startsWith(`${name}:`) ||
					key.startsWith(`soon:${name}:`) ||
					(key.startsWith("overlap:") && key.includes(`${name}:event:`));
				for (const [key, value] of Object.entries(old ?? {})) if (own(key)) seen[key] = value;
				continue;
			}
			healthy.add(name);
			if (old?.[`failed:${name}`]) alerts.push(words.works(name));
			for (const m of result.value.mail) note(`${name}:mail:${m.id}`, 1, words.mail(name));
			for (const e of result.value.calendar) {
				if (e.status === "cancelled" || !e.start?.dateTime || !e.end?.dateTime) continue;
				const start = Date.parse(e.start.dateTime);
				const end = Date.parse(e.end.dateTime);
				const key = `${name}:event:${e.id}`;
				const label = `${name} ${when(new Date(start))}`;
				note(key, [e.etag, end], words.event(label));
				if (start > now.getTime() && start <= now.getTime() + 15 * MINUTE)
					note(`soon:${key}`, start, words.soon(label));
				const declined = e.attendees?.find((x) => x.self)?.responseStatus === "declined";
				if (e.transparency !== "transparent" && !declined) events.push({ start, end, key, label });
			}
		}
		for (const [key, value] of Object.entries(old ?? {})) {
			const account = key.split(":", 1)[0]!;
			if (
				!(key in seen) &&
				key.startsWith(`${account}:event:`) &&
				healthy.has(account) &&
				(value as [string, number])[1] > now.getTime()
			)
				alerts.push(words.gone(account));
		}
		events.sort((a, b) => a.start - b.start || a.end - b.end);
		for (const [i, a] of events.entries())
			for (const b of events.slice(i + 1)) {
				if (b.start >= a.end) break;
				note(`overlap:${a.key}${b.key}`, [a.start, b.start], words.overlap(a.label, b.label));
			}
		this.#next = seen;
		return [...new Set(alerts)];
	}

	/** Records what the last check saw. */
	async save(): Promise<void> {
		if (this.#next) await this.#store.setSetting(KEY, this.#next);
	}
}
