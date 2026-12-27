/**
 * The contract between the core and the plugins, described in docs/plugins.md. A plugin imports nothing else of the
 * server; the core imports no plugin except through the catalogue in plugins/index.ts.
 *
 * Only ever add optional fields. Anything that breaks existing plugins needs a new `API`.
 */
import type { Readable } from "node:stream";
import { type Language, me } from "./profile.ts";
import type { Access, CatalogTool } from "./tools.ts";

export { errorKind, log } from "./log.ts";
export { when } from "./time.ts";
export { type Access, type CatalogTool, Refusal, textResult } from "./tools.ts";

export const API = 1;

// Texts

export type Calls = { self: string; owner: string };
/** A text for the owner. Without their language, English is shown. */
export type Words = string | ({ en: string } & Partial<Record<Language, string>>);
export const inWords = (words: Words): string =>
	typeof words === "string" ? words : (words[me().language] ?? words.en);

/** The plugin's own texts, read in the owner's language each time. Vietnamese depends on how the two address each other. */
export function texts<T>(by: { en: T; vi?: (calls: Calls) => T }): () => T {
	return () => (me().language === "vi" && by.vi ? by.vi(me().calls) : by.en);
}

// What the owner fills in

export interface Field {
	key: string;
	/** secret: kept in a file, never shown again. choices: any of `options`. */
	type: "text" | "url" | "number" | "choice" | "choices" | "secret";
	label: Words;
	help?: Words;
	options?: readonly { value: string; label: Words }[];
	optional?: boolean;
	/** For the whole of a text or secret. */
	pattern?: RegExp;
	default?: SettingValue;
}
export type SettingValue = string | number | string[];
export type Settings = Record<string, SettingValue>;

/** Signing in in the browser with OAuth. Services that let an app register itself need only `serverUrl`. */
export interface SignIn {
	/** Left out: always. For a plugin that also works with a key, or with nothing. */
	needed?(settings: Settings): boolean;
	/** Whose tokens these are. */
	serverUrl: string | ((settings: Settings) => string);
	/** For a service that does not publish where to sign in. */
	authServer?: { issuer: string; authorize: string; token: string };
	/** The owner must register an app with the service. Asked once, for all accounts of the plugin. */
	app?: { help: Words };
	scope?(settings: Settings): string;
	params?(settings: Settings): Record<string, string>;
	/** Where the browser comes back to, when the service must know it beforehand. */
	callback?: { host: "localhost" | "127.0.0.1"; port: number };
	/** Shown before the owner leaves for the service. */
	hint?(settings: Settings): string;
	/** Rejects with a text for the owner when this is not the account they meant. `granted`: scopes. */
	check?(fetchFn: typeof fetch, settings: Settings, granted: string): Promise<void>;
}

// What a plugin is

export interface Plugin {
	api: typeof API;
	/** Lower-case letters and digits, for ever: accounts, tools and files are named after it. */
	id: string;
	title: Words;
	/** One line about what it is good for. */
	about: Words;
	/** How to get what the fields ask for. Plain text; addresses become links. */
	help?: Words;
	/** Of the shape of the settings. Raise it together with `migrate`. */
	version: number;
	migrate?(settings: Settings, from: number): Settings;
	fields: readonly Field[];
	signIn?: SignIn;
	/** Why it cannot work on this machine, or undefined. */
	unusable?(): Words | undefined;
	/** Must start nothing that `account.signal` or `close` does not end. Throws SignInRequired when a key is refused. */
	open(account: Account): Parts | Promise<Parts>;
	/** What the model should know when these accounts are open. In English. */
	guide?(accounts: readonly GuideAccount[]): string;
	/** What names a thing beyond doubt in a text by anyone: pr:owner/repo#12, issue:ABC-123. */
	refs?(text: string): string[];
	/** Where to open one of them; undefined when it is not one of this service. */
	urlOf?(ref: string): string | undefined;
}
export const definePlugin = (plugin: Plugin): Plugin => plugin;

export interface GuideAccount {
	id: string;
	title: string;
	settings: Settings;
	/** As Account.name. */
	name(base: string): string;
}

/** One account, as its plugin sees it. */
export interface Account extends GuideAccount {
	/** A secret field; "" when an optional one was left out. */
	secret(key: string): string;
	/** Sends the token of the sign-in, to this address's origin only. */
	fetch(serverUrl: string): typeof fetch;
	/** Ends when the account is closed. */
	readonly signal: AbortSignal;
	/** Calls a tool of this account's own services under the same rules as for the model. False when the service said no. */
	call(tool: string, args: Record<string, unknown>): Promise<boolean>;
	/** The tool as the model sees it, once its service is connected. */
	tool(name: string): CatalogTool | undefined;
	/** For a channel: hands over what the owner does there. */
	readonly assistant: Assistant;
}

/** The service refuses the key or the sign-in; only the owner can help. */
export class SignInRequired extends Error {
	constructor(account: string) {
		super(`Sign in again: ${account}`);
		this.name = "SignInRequired";
	}
}

/** Everything an account can bring. All of it is optional. */
export interface Parts {
	services?: readonly Service[];
	/** Name them with account.name(). */
	tools?: readonly CatalogTool[];
	channel?: ChannelPart;
	inbox?: Inbox;
	watch?: Watch;
	/** By the last part of the address: /webhooks/<account>/<name>. */
	webhooks?: Record<string, Webhook>;
	code?: CodeHost;
	close?(): Promise<void>;
}

// MCP servers

/** An MCP server and the tools of it that the model may see. */
export interface Service {
	/** Made with account.name(); tools are called name__tool. */
	name: string;
	/** Shown on approval cards. */
	title: string;
	/** `fetch` adds what the server needs to know who asks. */
	connect:
		| { url: string; fetch: typeof fetch }
		| { command: string; args: readonly string[]; env: Record<string, string> };
	/** Only looks. */
	read?: readonly string[];
	/** Changes something without asking, by the owner's choice. */
	direct?: readonly string[];
	/** Each call needs the owner's approval. */
	write?: readonly string[];
	/** Only when the owner asks for it in person. */
	ownerOnly?: readonly string[];
	/** For tools on none of these lists. Left out: they are not offered. */
	others?: Access;
	/** Approval cards of tools that need more than a plain list of their arguments. */
	previews?: Record<string, NonNullable<CatalogTool["preview"]>>;
}

// Talking to the owner

export interface Live {
	update(text: string): void;
	/** After this nothing more is shown. May be called twice. */
	end(): Promise<void>;
}
export interface ApprovalCard {
	id: string;
	preview: string;
	/** What askApproval returned. */
	card_ref: string | null;
}

/**
 * Shows conversations at their home, such as a topic of a chat app. A home is any text the plugin likes; the core keeps
 * homes of different accounts apart. Every method may be repeated after a crash.
 */
export interface Channel {
	deliver(home: string, text: string): Promise<void>;
	/** Shows what a run is doing until end(). Only a preview: nothing depends on it, and it leaves nothing behind. */
	live(home: string): Live;
	/** Returns a reference to the card. */
	askApproval(home: string, approval: ApprovalCard): Promise<string>;
	closeApproval(home: string, approval: ApprovalCard, outcome: string): Promise<void>;
}
export interface ChannelPart extends Channel {
	/** The place of the main conversation there. */
	home: string;
	/** For channels with topics. */
	board?: Board;
	/** Receives until close(). Rejects when it cannot go on; the account is then opened again. */
	run(): Promise<void>;
}

/** A card with buttons. `links` open a page; `buttons` come back through Assistant.press. */
export interface BoardCard {
	text: string;
	links?: { label: string; url: string }[];
	buttons?: { label: string; data: string }[][];
}

/** The place of a post is gone, for example because the owner deleted the topic. */
export class HomeGone extends Error {}

/** Where topics and requests are laid out. */
export interface Board {
	/** Returns its home. */
	createTopic(title: string): Promise<string>;
	/** Returns a reference to the card. Throws HomeGone. */
	post(home: string, card: BoardCard, silent: boolean): Promise<string>;
	edit(home: string, ref: string, card: BoardCard): Promise<void>;
}

/** What the owner can do in a channel. Pass on only what they themselves did there. */
export interface Assistant {
	/** What it is called. */
	name(): string;
	/** `key`: the channel's own id of the message, so a repeated one is dropped. `card`: what it answers, if anything. */
	receive(home: string, key: string, text: string, card?: string): Promise<void>;
	stop(home: string): Promise<void>;
	/** Starts a new conversation at the same place. */
	reset(home: string): Promise<void>;
	decide(approval: string, approve: boolean): Promise<"ok" | "expired" | "closed">;
	/** A button of a BoardCard, by its data. Returns what to tell the owner. */
	press(data: string): Promise<string>;
	/** The owner made a topic there, or gave it another name. */
	renameTopic(home: string, title: string): Promise<void>;
	closeTopic(home: string): Promise<string>;
}

// Conversations with other people

/** A picture for the model. */
export interface Image {
	data: string;
	mimeType: string;
}
/** The conversation is not there for the owner any more. Trying again will not help, unlike with every other failure. */
export class PlaceGone extends Error {}

/** A new message, before it is known whether it matters. */
export interface Hit {
	channel: string;
	kind: "dm" | "group" | "channel";
	/** Seconds with six decimals, such as 1766890000.000100: unique in its conversation, and in order as text. */
	ts: string;
	/** Set for a reply in a thread. */
	thread: string | undefined;
	/** By the owner. */
	mine: boolean;
	bot: boolean;
}
/** The same with what it says, when the service tells by itself. */
export interface Heard extends Hit {
	text: string;
	mentionsOwner: boolean;
}
export interface InboxMessage {
	ts: string;
	mine: boolean;
	bot: boolean;
	/** The name of the one who wrote it. */
	author: string;
	/** With names in place of ids. */
	text: string;
	/** Files by name, and messages passed on, each as a short text. */
	enclosed: string[];
	mentionsOwner: boolean;
	/** Messages that it links to. */
	links: { channel: string; ts: string; thread: string | null }[];
	/** Emoji of the owner, by name. */
	reactions: string[];
	/** One of them means done, yes or no. */
	answered: boolean;
}

/** Where people write to the owner. The core finds out what they want; this only reads, as the owner. */
export interface Inbox {
	/** What it is called in texts: Slack. */
	service: string;
	/** What others call the owner there. */
	owner(): Promise<string>;
	/** What the owner would call the conversation. */
	place(channel: string): Promise<string>;
	link(channel: string, ts: string, thread: string | null): Promise<string>;
	/** Messages in the owner's conversations since `since`, oldest first. `until`: how far it got. */
	discover(since: Date, now: Date): Promise<{ hits: Hit[]; until: Date }>;
	/** A thread, or a conversation since `since` (as `ts`) without its threads, oldest first. Throws PlaceGone. */
	read(channel: string, thread: string | null, since: string): Promise<InboxMessage[]>;
	/** Undefined when it was deleted. */
	message(channel: string, ts: string, thread: string | null): Promise<InboxMessage | undefined>;
	/** The first pictures of a message; undefined for one that cannot be opened. */
	images(channel: string, ts: string, thread: string | null): Promise<(Image | undefined)[]>;
	/** Writes in the owner's name. Only called after they pressed Send. False when it was refused; rejects when nobody knows. */
	send(channel: string, thread: string, text: string): Promise<boolean>;
	/** Where a call of one of this account's tools would write to, when it would. */
	destination?(tool: string, args: Record<string, unknown>): string | undefined;
	/** Without it, new messages are only found by discover(), once a minute. */
	live?: {
		start(hear: (message: Heard) => void): void;
		stop(): Promise<void>;
		/** Since when nothing was missed; undefined while there is no connection. */
		since(): Date | undefined;
	};
}

// Keeping an eye on things

export interface Watch {
	everyMinutes: number;
	/** Everything there is now. The core compares it with what was there before and tells the owner what is new. */
	check(now: Date): Promise<{ things: Thing[]; busy?: Busy[] }>;
}
export interface Thing {
	key: string;
	/** Another version is news too. */
	version: string | number;
	/** What to say when it is new or changed. No titles or senders: it goes to a lock screen. */
	news: string;
	/** What to say when it disappears before `until`, in ms. */
	gone?: { text: string; until: number };
}
/** When the owner is busy, in ms. Overlaps are found across all accounts. */
export interface Busy {
	key: string;
	start: number;
	end: number;
	label: string;
}

/** A message sent by a service or a shortcut. The core checks who sends it, and how often. */
export interface Webhook {
	/** The one who sends it must know this. At least 32 characters. "": it does not exist. */
	secret: string;
	/** Undefined when it is not what was expected. `key`: the same for a message that is sent again. */
	read(body: Record<string, unknown>, now: Date): { key: string; text: string } | undefined;
}

// Code

/** Repositories and pull requests. `ref`: owner/repo#12. `repo`: owner/repo. */
export interface CodeHost {
	/** What this account may do there; undefined when it cannot see it. */
	access(repo: string): Promise<"read" | "write" | undefined>;
	branchUrl(repo: string, branch: string): string;
	/** The pull request in one line. */
	brief(ref: string): Promise<string>;
	/** Why nothing is left to do for the owner, or undefined. `isReview`: only their opinion was asked. */
	settled(ref: string, askedAt: Date, isReview: boolean): Promise<string | undefined>;
	/** What the owner writes to have bots review a pull request; left out when they use none. */
	askReview?: string;
	/** Comments in the owner's name. Only called after they pressed a button. As Inbox.send. */
	comment(ref: string, text: string): Promise<boolean>;
	/** The last time since `since` that the owner asked bots for a review. */
	askedBots(ref: string, since: Date): Promise<{ at: Date; comment: string } | undefined>;
	/** What review bots wrote since `since`, by the name they are called with. One that has not finished is missing. */
	botResults(ref: string, since: Date): Promise<Record<string, string>>;
	git: Git;
}
export interface FileChange {
	path: string;
	/** Undefined: the file is removed. */
	mode?: "100644" | "100755" | "120000";
	/** Base64. */
	content?: string;
}
/** Fetches code and adds a commit. Throws Refusal with a reason for the model. */
export interface Git {
	/** Its default branch, and the commit that `ref` stands for. */
	at(repo: string, ref?: string): Promise<{ main: string; ref: string; sha: string }>;
	/** The last commit of a branch; undefined when there is no such branch. */
	head(repo: string, branch: string): Promise<string | undefined>;
	/** The files of a commit as a compressed tar. */
	archive(repo: string, sha: string): Promise<Readable>;
	/** Undefined when the commit has no such file. */
	file(repo: string, sha: string, path: string): Promise<Buffer | undefined>;
	/** Adds one commit on top of `parent`. Never moves a branch any other way than forward. Returns the commit. */
	push(p: {
		repo: string;
		branch: string;
		is_new: boolean;
		parent: string;
		message: string;
		files: FileChange[];
	}): Promise<string>;
}

// Helpers

/** Current token; `rejected` is one the service just refused, so a newer one is needed. */
export type Tokens = (rejected?: string) => Promise<string>;

/** fetch that sends the token to `serverUrl`'s origin only, and retries once when the service refuses it. */
export function bearerFetch(serverUrl: string, tokens: Tokens, fetchFn: typeof fetch = fetch): typeof fetch {
	const { origin } = new URL(serverUrl);
	return async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (url.origin !== origin) throw new Error("A token may not go to another address");
		const send = (token: string) => {
			const headers = new Headers(init?.headers);
			headers.set("authorization", `Bearer ${token}`);
			// The token never follows a redirect; a caller may only ask to see where it points.
			return fetchFn(url, { ...init, headers, redirect: init?.redirect === "manual" ? "manual" : "error" });
		};
		const token = await tokens();
		const response = await send(token);
		if (response.status !== 401) return response;
		await response.body?.cancel();
		return send(await tokens(token));
	};
}

/** Connects to an MCP server with a key that the owner created by hand. When it is refused, only a new key helps. */
export const bearer = (url: string, key: string, account: { id: string }) => ({
	url,
	fetch: bearerFetch(url, async (rejected) => {
		if (rejected) throw new SignInRequired(account.id);
		return key;
	}),
});
