/** Who this assistant works for, and how. One installation serves one person, so there is one profile in force. */
import type { Store } from "./store.ts";

export const LANGUAGES = ["vi", "en"] as const;
export type Language = (typeof LANGUAGES)[number];
export const GOOGLE_GROUPS = ["gmail", "calendar", "files"] as const;
export type GoogleGroup = (typeof GOOGLE_GROUPS)[number];

export interface GoogleAccount {
	/** Short, as it appears in tool names: work, personal. */
	name: string;
	email: string;
	groups: GoogleGroup[];
}

export interface Profile {
	/** The assistant's name. */
	assistant: string;
	/** What the owner is called. */
	owner: string;
	language: Language;
	/** How the two address each other in Vietnamese, such as em and anh. English has only I and you. */
	calls: { self: string; owner: string };
	/** An IANA name, such as Asia/Ho_Chi_Minh. */
	timeZone: string;
	/** When the owner may be disturbed: days with 0 for Sunday, and hours as 09:00. */
	workdays: number[];
	opens: string;
	closes: string;
	/** Anything else the assistant should always know, in the owner's words. */
	about: string;
	/** What to write on a pull request to have bots review it. Empty: no such button. */
	reviewBots: string;
	google: GoogleAccount[];
	/** File in secrets/ with the Slack user token. */
	slackKey: string;
	/** An ezBookkeeping server: its MCP address, and where the owner opens it. */
	ledger: { url: string; web: string } | null;
	/** Google Cloud, read as a service account from a virtual machine there. */
	cloud: { project: string; serviceAccount: string } | null;
}

const KEY = "profile";
/** Where no profile was chosen yet: the language and the time zone of the computer. */
const { locale, timeZone } = Intl.DateTimeFormat().resolvedOptions();
export const DEFAULT: Profile = {
	assistant: "Assistant",
	owner: "",
	language: locale.startsWith("vi") ? "vi" : "en",
	calls: { self: "em", owner: "anh" },
	timeZone,
	workdays: [1, 2, 3, 4, 5],
	opens: "09:00",
	closes: "18:00",
	about: "",
	reviewBots: "@claude review",
	google: [],
	slackKey: "slack-user-token",
	ledger: null,
	cloud: null,
};

let current = DEFAULT;
/** The profile in force. */
export const me = (): Profile => current;
export function setProfile(profile: Profile): void {
	current = profile;
}

/** Puts the stored profile in force. False when there is none yet. */
export async function loadProfile(store: Store): Promise<boolean> {
	const stored = await store.setting<Partial<Profile>>(KEY);
	if (!stored) return false;
	setProfile({ ...DEFAULT, ...stored });
	return true;
}

export async function saveProfile(store: Store, profile: Profile): Promise<void> {
	await store.setSetting(KEY, profile);
	setProfile(profile);
}

/** What is wrong with a field, worded by the language files. */
export type Wrong = keyof Profile;

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number, min = 1) => {
	const clean = typeof value === "string" ? value.replaceAll("\0", "").trim() : undefined;
	return clean !== undefined && clean.length >= min && clean.length <= max ? clean : undefined;
};
/** One line without anything that could be read as a tag. */
const name = (value: unknown) => {
	const clean = text(value, 40);
	return clean && /^[\p{L}\p{M}\p{N} .'’-]+$/u.test(clean) ? clean : undefined;
};
const url = (value: unknown) => {
	const parsed = typeof value === "string" ? URL.parse(value.trim()) : null;
	return parsed && /^https?:$/.test(parsed.protocol) && !parsed.username ? parsed.href : undefined;
};
const zone = (value: unknown) => {
	try {
		return typeof value === "string" ? new Intl.DateTimeFormat("en", { timeZone: value }) && value : undefined;
	} catch {
		return undefined;
	}
};

/** One check for each field; undefined for what cannot be used. */
const CHECKS: { [K in keyof Profile]: (value: unknown) => Profile[K] | undefined } = {
	assistant: name,
	owner: name,
	language: (v) => LANGUAGES.find((l) => l === v),
	calls: (v) => {
		const [self, owner] = isObject(v) ? [name(v.self), name(v.owner)] : [];
		return self && owner ? { self: self.toLowerCase(), owner: owner.toLowerCase() } : undefined;
	},
	timeZone: zone,
	workdays: (v) =>
		Array.isArray(v) && v.length > 0 && v.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)
			? [...new Set(v as number[])].sort()
			: undefined,
	opens: (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : undefined),
	closes: (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : undefined),
	about: (v) => text(v, 4000, 0),
	reviewBots: (v) => text(v, 200, 0),
	google: (v) => {
		if (!Array.isArray(v) || v.length > 10) return undefined;
		const accounts = v.flatMap((a): GoogleAccount[] => {
			const groups = GOOGLE_GROUPS.filter((g) => isObject(a) && Array.isArray(a.groups) && a.groups.includes(g));
			if (!isObject(a) || groups.length === 0) return [];
			if (!/^[a-z][a-z0-9]{0,19}$/.test(String(a.name)) || !/^[^\s@<>]+@[^\s@<>]+$/.test(String(a.email))) return [];
			return [{ name: String(a.name), email: String(a.email).toLowerCase(), groups }];
		});
		const names = new Set(accounts.map((a) => a.name));
		return accounts.length === v.length && names.size === v.length ? accounts : undefined;
	},
	slackKey: (v) => (/^[a-z0-9][a-z0-9-]{0,60}$/.test(String(v)) ? String(v) : undefined),
	ledger: (v) => {
		if (v === null) return null;
		const [api, web] = isObject(v) ? [url(v.url), url(v.web)] : [];
		return api && web ? { url: api, web } : undefined;
	},
	cloud: (v) => {
		if (v === null) return null;
		if (!isObject(v) || !/^[a-z][a-z0-9-]{4,29}$/.test(String(v.project))) return undefined;
		const account = String(v.serviceAccount);
		return /^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(account)
			? { project: String(v.project), serviceAccount: account }
			: undefined;
	},
};

/** `base` with the given fields changed, or the first field that cannot be used. */
export function changeProfile(input: Record<string, unknown>, base: Profile): { profile: Profile } | { wrong: Wrong } {
	const profile = { ...base };
	const set = <K extends keyof Profile>(key: K): boolean => {
		const value = CHECKS[key](input[key] === undefined ? base[key] : input[key]);
		if (value === undefined) return false;
		profile[key] = value;
		return true;
	};
	for (const key of Object.keys(CHECKS) as Wrong[]) if (!set(key)) return { wrong: key };
	return profile.opens < profile.closes ? { profile } : { wrong: "closes" };
}
