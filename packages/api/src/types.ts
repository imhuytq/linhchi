/** What the server and the apps tell each other. */

export interface ThreadInfo {
	id: string;
	title: string | null;
	/** Telegram shows it too, so answers appear there as well. */
	channel: string | null;
	/** The channel it is. */
	topic: number | null;
	lastAt: string | null;
	pending: number;
}
export interface ThreadList {
	threads: ThreadInfo[];
	/** The main conversation, where everything comes together. */
	main: string;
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
	/** doing: approved, and not over yet. failed: it went wrong or its end is not known. cancelled: never answered. */
	state: "pending" | "doing" | "done" | "failed" | "denied" | "cancelled";
	at: string;
	/** When it was answered or given up. */
	answeredAt: string | null;
}
/** A channel. In the code it is a topic, as "channel" is a chat app such as Telegram there. */
export interface TopicInfo {
	id: number;
	title: string;
	/** What belongs there; new messages are filed by it. */
	about: string;
	/** Its conversation. */
	thread: string;
	/** Nothing new is filed there until it is opened again. */
	closed: boolean;
	activeAt: string;
	/** Requests that wait for the owner. */
	open: number;
	/** What came in since the owner last looked. */
	news: number;
}
export interface TopicList {
	/** The conversation where everything comes together. */
	main: { thread: string; news: number };
	topics: TopicInfo[];
	/** Matters that keep coming up; answered with the buttons topic:make:ID and topic:no:ID. */
	proposals: { id: number; title: string; about: string; mentions: number }[];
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
	/** The channel it is in; null: only in the main conversation. */
	topic: number | null;
	/** The assistant could not choose between channels, and asks. */
	unsure: boolean;
	kind: "request" | "review" | "note";
	urgent: boolean;
	summary: string;
	detail: string;
	/** Word for word what was written. */
	excerpt: string;
	from: string;
	place: string;
	at: string;
	waitsOn: "owner" | "them";
	/** The owner answered, and said they would still do it. */
	promised: boolean;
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
	kind: RequestInfo["kind"];
	summary: string;
	detail: string;
	/** Word for word what was written. */
	excerpt: string;
	from: string;
	place: string;
	at: string;
	/** null: only noted, so there was nothing to close. */
	closedAt: string | null;
	done: boolean;
	outcome: string;
	links: RequestInfo["links"];
}
export interface DeskInfo {
	/** Whether messages of other people are read at all. */
	on: boolean;
	requests: RequestInfo[];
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
	/** The channel that gets the results. Null, or when it is closed: the main conversation. */
	topic: number | null;
	/** Every run since then failed. After a day and 10 runs it is turned off. */
	failingSince: string | null;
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
	/** Null: the main conversation. */
	topic?: number | null;
}
export interface MemoryInfo {
	notes: {
		id: number;
		content: string;
		/** Background and reasons; "" when there is no more to say. */
		detail: string;
		/** The same without passwords and other sensitive values, for places where others may look on. */
		shown: string;
		/** The conversation it was learned in; null when the owner wrote it down themselves. */
		thread: string | null;
		at: string;
	}[];
	/** What a note may start with, followed by ": ". */
	labels: { personal: readonly string[]; work: readonly string[] };
	maxLength: number;
	maxDetail: number;
	/** proposed: the assistant asks whether it is so; answered with the buttons habit:yes:ID and habit:no:ID. */
	habits: { id: number; subject: string; rule: string; proposed: boolean }[];
}
/** Lasting facts that others said where the owner was present, the latest or best matching ones first. */
export interface HeardList {
	total: number;
	heard: { id: number; content: string; by: string; place: string; at: string; link: string | null }[];
}
export interface ScriptInfo {
	name: string;
	about: string;
	language: string;
	at: string;
}
export interface SkillsInfo {
	/** Where the server looks for them. */
	folder: string;
	skills: { name: string; description: string }[];
	/** Folders that are no skill, and why. */
	wrong: { name: string; why: string }[];
}
/** Whether schedules, checks and news of the accounts stand still. What the owner asks for in a chat goes on. */
export interface PauseInfo {
	since: string | null;
}
export interface SettingsInfo {
	/** The model that writes. */
	model: string;
}
export interface ModelOption {
	id: string;
	name: string;
	/** USD for a million tokens, by list price; 0 when it is free or not known. */
	input: number;
	output: number;
	/** How many tokens it takes in at once. */
	context: number;
}
export type ModelDetail = "account" | "gateway" | "resource" | "region" | "address" | "context";
/** The two models the owner chose, and what there is to choose from. */
export interface ModelsInfo {
	/** Every account at a service, and every service that has none yet. */
	providers: {
		/** That of the service for its first account. */
		id: string;
		/** With the name, when it has one. */
		title: string;
		service: { id: string; title: string };
		/** Given by the owner, to tell the accounts of one service apart. */
		name: string;
		/** A server of the owner: it says itself what it has, needs a key only if it asks for one, and has one model here. There is only one. */
		own: boolean;
		/** The key itself is never sent. */
		hasKey: boolean;
		/** Nothing is missing, so its models can be chosen. */
		ready: boolean;
		/** What works with it now, so it cannot be deleted. */
		usedBy: ("writer" | "decider")[];
		/** What the service needs besides the key. `value` is empty when it is still missing. */
		details: { id: ModelDetail; value: string; optional: boolean }[];
		/** Models that write and use tools. */
		writers: ModelOption[];
		/** Models that only decide. */
		deciders: ModelOption[];
	}[];
	writer: { provider: string; model: string };
	decider: { provider: string; model: string } | null;
	/** Of the one that decides. on: what it is sure of counts. */
	mode: "off" | "on";
}
/** A service that can be connected, with the form for an account of it. */
export interface PluginInfo {
	id: string;
	title: string;
	about: string;
	help: string | null;
	/** Why it cannot work on this machine. */
	unusable: string | null;
	fields: PluginField[];
	/** The owner must register an app with the service once. */
	app: { help: string; ready: boolean } | null;
}
export interface PluginField {
	key: string;
	type: "text" | "url" | "number" | "choice" | "choices" | "secret";
	label: string;
	help: string | null;
	options: { value: string; label: string }[];
	optional: boolean;
	default: string | number | string[] | null;
}
export interface AccountInfo {
	id: string;
	plugin: string;
	title: string;
	enabled: boolean;
	state: "off" | "setup" | "sign_in" | "connecting" | "ready" | "down" | "newer" | "unknown";
	/** The state in words. */
	said: string;
	settings: Record<string, string | number | string[]>;
	/** Secret fields that are stored. What they hold is never told. */
	secrets: string[];
	/** Whether it is signed in to in the browser, and why that did not work the last time. */
	signIn: boolean;
	signInProblem: string | null;
	/** Watched all the time; null when there is nothing to watch. */
	following: boolean | null;
	/** Since when the service tells at once what is new; null when it is only searched now and then. */
	liveSince: string | null;
	/** People and #channels that are not read; null when it has no conversations. */
	skipped: string[] | null;
	webhooks: string[];
	tools: {
		name: string;
		title: string;
		access: "read" | "direct" | "write" | "off";
		/** What the owner decided; null: as the plugin says. */
		choice: "off" | "ask" | "read" | null;
		/** The plugin does not know the tool, so the owner may say that it only reads. */
		free: boolean;
	}[];
}
export interface CostInfo {
	/** Today last. Days are the owner's. `by`: owner, schedule, event, compact, requests, check, memory, or earlier. */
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
}
/** Says what changed; the reader fetches it. Only text being written is carried along. */
export type ServerEvent =
	| { type: "message"; thread: string; id: number }
	/** All that is written so far, or with `tool` what it is looking up; null when that is over. */
	| { type: "live"; thread: string; text: string | null; tool?: boolean }
	| { type: "run"; thread: string; running: boolean }
	| { type: "approval"; thread: string; id: string }
	| { type: "desk" }
	| { type: "accounts" };
