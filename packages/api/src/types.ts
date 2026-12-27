/** What the server and the apps tell each other. */

export interface ThreadInfo {
	id: string;
	title: string | null;
	/** Telegram shows it too, so answers appear there as well. */
	telegram: boolean;
	/** The piece of work it is about. */
	topic: number | null;
	lastAt: string | null;
	pending: number;
}
export interface ThreadList {
	threads: ThreadInfo[];
	/** The one for bank notifications, schedules and alerts. */
	notices: string;
}
export interface MessageInfo {
	id: number;
	role: "user" | "assistant";
	/** user: who wrote it. assistant: "notice" when no model wrote it. */
	origin: string | null;
	at: string;
	text: string;
	tools: string[];
	failed: boolean;
}
export interface MessageList {
	messages: MessageInfo[];
	/** Sent, but the assistant has not got to them yet. */
	queued: { id: number; text: string }[];
	/** The assistant is working on an answer. */
	running: boolean;
}
export interface ApprovalInfo {
	id: string;
	thread: string;
	/** write: runs a tool once approved. confirm: a question from a service that waits for the answer. */
	kind: "write" | "confirm";
	tool: string;
	preview: string;
	/** The change is too long for the preview; fetch it from /approvals/:id/diff. */
	longDiff: boolean;
	at: string;
}
export interface TopicInfo {
	id: number;
	title: string;
	about: string;
	/** One of the standing topics for quick requests, not a piece of work. */
	fixed: boolean;
	closed: boolean;
	activeAt: string;
	open: number;
}
export interface DeskButton {
	label: string;
	/** Sent back as it is to /desk/press. */
	data: string;
}
export interface DraftInfo {
	id: number;
	/** What led to it, such as what the bots found. */
	intro: string;
	text: string;
}
export interface RequestInfo {
	id: number;
	/** null: the assistant does not know where it belongs, and `buttons` are the choices. */
	topic: number | null;
	kind: "review" | "ops" | "question" | "note";
	urgent: boolean;
	summary: string;
	detail: string;
	/** Word for word what was written. */
	excerpt: string;
	from: string;
	place: string;
	at: string;
	waitsOn: "owner" | "them";
	/** Why the assistant thinks this is what was meant. */
	basis: string;
	unclear: boolean;
	ask: string;
	/** Pull requests that bots are looking at, as owner/repo#number. */
	reviewing: string[];
	links: { label: string; url: string }[];
	buttons: DeskButton[];
	drafts: DraftInfo[];
}
export interface ClosedRequest {
	id: number;
	summary: string;
	from: string;
	at: string;
	done: boolean;
	outcome: string;
}
export interface DeskInfo {
	/** False without Slack. */
	on: boolean;
	topics: TopicInfo[];
	requests: RequestInfo[];
}
export interface TopicDetail {
	topic: TopicInfo;
	/** Its conversation; null until something was posted there. */
	thread: string | null;
	recent: ClosedRequest[];
}
export interface ScheduleInfo {
	id: number;
	title: string;
	/** remind: shows the text. do: the model works on it. watch: a tool looks, and only a change goes to the model. */
	kind: "remind" | "do" | "watch";
	text: string;
	/** Shows what waits for the owner first. */
	withRequests: boolean;
	/** In the owner's time zone. Either this or `onceAt` is set. */
	cron: string | null;
	onceAt: string | null;
	paused: boolean;
	nextAt: string | null;
	/** Will run within seconds, as the owner asked. */
	soon: boolean;
	/** watch: what it looks with, and when to stop. */
	tool: string | null;
	until: string | null;
	/** Model runs in the next 24 hours, when each run is one. */
	perDay: number;
}
/** What the owner fills in. Times are in the owner's time zone; `at` is 2026-12-31 15:00. */
export interface ScheduleInput {
	kind?: "remind" | "do";
	title: string;
	text: string;
	cron?: string;
	at?: string;
	with_requests?: boolean;
	until?: string;
}
export interface MemoryInfo {
	notes: { id: number; content: string; at: string }[];
	/** What a note may start with, followed by ": ". */
	labels: { personal: readonly string[]; work: readonly string[] };
	maxLength: number;
	/** proposed: the assistant asks whether it is so; answered with the buttons habit:yes:ID and habit:no:ID. */
	habits: { id: number; subject: string; rule: string; proposed: boolean }[];
}
export interface ScriptInfo {
	name: string;
	about: string;
	language: string;
	at: string;
}
export interface SettingsInfo {
	model: string;
	/** Followed all the time. `ready`: false when what it needs is missing. */
	sources: { name: string; title: string; on: boolean; ready: boolean }[];
	/** Since when Slack tells at once what is new; null when it is only searched every minute. */
	slackLive: string | null;
	/** People and #channels that are not read. */
	skipped: string[];
	services: {
		name: string;
		title: string;
		state: "ready" | "connecting" | "sign_in" | "down" | "missing";
		tools: number;
		/** What to sign in to with `npm run connect`. */
		account: string | null;
	}[];
}
export interface CostInfo {
	/** Today last. Days are the owner's. `by`: owner, schedule, bank, compact, slack, check, or earlier. */
	days: { day: string; usd: number; calls: number; by: Record<string, number> }[];
}
export interface SessionInfo {
	signedIn: boolean;
	/** token: with the key of this machine. access: Cloudflare does it. */
	by: "token" | "access";
	language: "vi" | "en";
	/** null before signing in. */
	profile: Pick<ProfileInfo, "assistant" | "owner" | "calls" | "timeZone"> | null;
}
/** Who the assistant works for. The server explains each field. */
export interface ProfileInfo {
	assistant: string;
	owner: string;
	language: "vi" | "en";
	calls: { self: string; owner: string };
	timeZone: string;
	/** 0 for Sunday. */
	workdays: number[];
	opens: string;
	closes: string;
	about: string;
	reviewBots: string;
	google: { name: string; email: string; groups: ("gmail" | "calendar" | "files")[] }[];
	slackKey: string;
	ledger: { url: string; web: string } | null;
	cloud: { project: string; serviceAccount: string } | null;
}
/** `restart`: accounts are opened when the app starts, so what changed there counts from then on. */
export interface ProfileSaved {
	restart: boolean;
}
/** Says what changed; the reader fetches it. Only text being written is carried along. */
export type ServerEvent =
	| { type: "message"; thread: string; id: number }
	| { type: "live"; thread: string; text: string | null }
	| { type: "run"; thread: string; running: boolean }
	| { type: "approval"; thread: string; id: string }
	| { type: "desk" };
