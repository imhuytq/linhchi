import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { type SQL, sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	bigint,
	boolean,
	check,
	customType,
	doublePrecision,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	primaryKey,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import type { ToolChoice } from "./accounts/account-store.ts";
import type { Language } from "./box/box.ts";
import type { FileChange, Settings } from "./plugin.ts";
import type { Origin } from "./tools.ts";

// Every table of the database. After a change here: npm run db:generate, then look through the new file in migrations/.
// Column names are the names of the fields.

/** Postgres text cannot hold NUL, which tool output can contain. */
export const nul = (value: string) => value.replaceAll("\0", "");
export const cleanJson = (value: unknown) => JSON.stringify(value, (_key, v) => (typeof v === "string" ? nul(v) : v));

/** Not jsonb, which reorders keys: history that is sent again must match byte for byte. */
const json = <T>() =>
	customType<{ data: T; driverData: string }>({ dataType: () => "json", toDriver: cleanJson })().$type<T>();
/** Ids stay far below 2^53. */
const big = () => bigint({ mode: "number" });
const id = () => big().primaryKey().generatedAlwaysAsIdentity();
const time = () => timestamp({ withTimezone: true });
const now = () => time().notNull().defaultNow();
/** What a text is found by: its words without accents, made by functions in the first migration. */
const words = (from: SQL) =>
	text()
		.array()
		.generatedAlwaysAs(() => from);
const oneOf = (name: string, column: AnyPgColumn, values: readonly string[]) =>
	check(name, sql`${column} in (${sql.raw(values.map((v) => `'${v}'`).join(", "))})`);

// Conversations

export const threads = pgTable(
	"threads",
	{
		id: text().primaryKey(),
		/** Where answers and cards are shown, starting with the account that shows them; null when nothing does. */
		home: text(),
		title: text(),
		/** A new one starts after a compaction or a reset; older ones are kept. */
		epoch: integer().notNull().default(0),
		/** Stopped on purpose: do not resume until the next message. */
		halted: boolean().notNull().default(false),
		/** Restarts in a row that found this thread unfinished. */
		resumes: integer().notNull().default(0),
		created_at: now(),
	},
	(t) => [unique("threads_home_key").on(t.home)],
);

const INBOX_STATE = ["queued", "done", "cancelled"] as const;
/** Received, and not or no longer waiting for its turn. */
export const inbox = pgTable(
	"inbox",
	{
		id: id(),
		thread_id: text().notNull(),
		/** The sender's own id, so a redelivered message is dropped. */
		source_key: text().notNull(),
		text: text().notNull(),
		origin: text().$type<Origin>().notNull().default("owner"),
		state: text({ enum: INBOX_STATE }).notNull().default("queued"),
		words: words(sql`words(text)`).notNull(),
		created_at: now(),
	},
	(t) => [
		foreignKey({ name: "inbox_thread_id_fkey", columns: [t.thread_id], foreignColumns: [threads.id] }),
		unique("inbox_source_key_key").on(t.source_key),
		oneOf("inbox_state_check", t.state, INBOX_STATE),
		check("inbox_origin_check", sql`${t.origin} in ('owner', 'schedule') or ${t.origin} like 'event:%'`),
		index("inbox_queued").on(t.thread_id, t.id).where(sql`${t.state} = 'queued'`),
	],
);

const MESSAGES_DELIVERY = ["pending", "sent"] as const;
export const messages = pgTable(
	"messages",
	{
		id: id(),
		thread_id: text().notNull(),
		epoch: integer().notNull(),
		payload: json<AgentMessage>().notNull(),
		delivery: text({ enum: MESSAGES_DELIVERY }),
		/** Whose message it is; notice and summary: written by the app; null: by the model or a tool. */
		origin: text(),
		inbox_id: big(),
		/** Only of final answers: what tools returned was written by others and is long. */
		answer_words: words(sql`case
			when origin is null and payload->>'role' = 'assistant' and payload->>'stopReason' = 'stop' then answer_words(payload)
		end`),
		created_at: now(),
	},
	(t) => [
		foreignKey({ name: "messages_thread_id_fkey", columns: [t.thread_id], foreignColumns: [threads.id] }),
		foreignKey({ name: "messages_inbox_id_fkey", columns: [t.inbox_id], foreignColumns: [inbox.id] }),
		oneOf("messages_delivery_check", t.delivery, MESSAGES_DELIVERY),
		index("messages_context").on(t.thread_id, t.epoch, t.id),
		index("messages_thread").on(t.thread_id, t.id),
		index("messages_undelivered").on(t.id).where(sql`${t.delivery} = 'pending'`),
		index("messages_answers").on(t.thread_id, t.id).where(sql`${t.answer_words} is not null`),
	],
);

const APPROVALS_KIND = ["write", "confirm"] as const;
const APPROVALS_STATE = ["pending", "approved", "denied", "executing", "done", "failed", "cancelled"] as const;
export const approvals = pgTable(
	"approvals",
	{
		id: uuid().primaryKey().defaultRandom(),
		thread_id: text().notNull(),
		/** write: runs a tool once approved. confirm: a question from a service whose call is still open. */
		kind: text({ enum: APPROVALS_KIND }).notNull().default("write"),
		tool_call_id: text().notNull(),
		tool: text().notNull(),
		args: json<Record<string, unknown>>().notNull(),
		preview: text().notNull(),
		state: text({ enum: APPROVALS_STATE }).notNull().default("pending"),
		/** Its result is in the conversation. */
		settled: boolean().notNull().default(false),
		card_ref: text(),
		created_at: now(),
		decided_at: time(),
	},
	(t) => [
		foreignKey({ name: "approvals_thread_id_fkey", columns: [t.thread_id], foreignColumns: [threads.id] }),
		unique("approvals_thread_id_tool_call_id_key").on(t.thread_id, t.tool_call_id),
		oneOf("approvals_kind_check", t.kind, APPROVALS_KIND),
		oneOf("approvals_state_check", t.state, APPROVALS_STATE),
		index("approvals_open").on(t.thread_id).where(sql`not ${t.settled}`),
	],
);

// Accounts

export const accounts = pgTable("accounts", {
	/** The plugin, and for every further account a short name: slack, slack-work. Never changes. */
	id: text().primaryKey(),
	plugin: text().notNull(),
	title: text().notNull(),
	/** Never a secret: those are in files. */
	settings: jsonb().$type<Settings>().notNull().default({}),
	/** Of the shape of the settings. */
	version: integer().notNull().default(1),
	enabled: boolean().notNull().default(true),
	/** Its news is watched all the time. */
	following: boolean().notNull().default(false),
	/** What the owner decided, by the service's own names of its tools. */
	tools: jsonb().$type<Record<string, ToolChoice>>().notNull().default({}),
	created_at: now(),
	/** When anything changed that the open account depends on. */
	updated_at: now(),
});

/** What the core remembers about an account, such as how far it has read. */
export const accountState = pgTable(
	"account_state",
	{ account: text().notNull(), key: text().notNull(), value: jsonb().$type<unknown>().notNull() },
	(t) => [primaryKey({ name: "account_state_pkey", columns: [t.account, t.key] })],
);

// What others want from the owner

/** A piece of work. */
export const topics = pgTable(
	"topics",
	{
		id: id(),
		/** For the few that are always there. */
		fixed: text({ enum: ["review", "ops", "question", "habits"] }),
		title: text().notNull(),
		about: text().notNull().default(""),
		home: text(),
		closed: boolean().notNull().default(false),
		active_at: now(),
	},
	(t) => [unique("topics_fixed_key").on(t.fixed), unique("topics_home_key").on(t.home)],
);

/** Pull requests, issues and the like that belong to a topic. */
export const topicRefs = pgTable("topic_refs", { ref: text().primaryKey(), topic_id: big().notNull() }, (t) => [
	foreignKey({ name: "topic_refs_topic_id_fkey", columns: [t.topic_id], foreignColumns: [topics.id] }),
]);

const PLACES_KIND = ["dm", "group", "channel"] as const;
/** A conversation in an inbox, and how far it has been read. */
export const places = pgTable(
	"places",
	{
		key: text().primaryKey(),
		/** Whose inbox it is in. */
		account: text().notNull(),
		channel: text().notNull(),
		thread_ts: text(),
		kind: text({ enum: PLACES_KIND }).notNull(),
		topic_id: big(),
		handled_ts: text().notNull(),
		latest_ts: text().notNull(),
		dirty_at: time(),
	},
	(t) => [
		foreignKey({ name: "places_topic_id_fkey", columns: [t.topic_id], foreignColumns: [topics.id] }),
		oneOf("places_kind_check", t.kind, PLACES_KIND),
	],
);

const ITEMS_KIND = ["review", "ops", "question", "note"] as const;
const ITEMS_STATE = ["open", "done", "dropped"] as const;
const ITEMS_WAITS_ON = ["owner", "them"] as const;
/** A request, or a note about something said. */
export const items = pgTable(
	"items",
	{
		id: id(),
		topic_id: big(),
		kind: text({ enum: ITEMS_KIND }).notNull(),
		title: text().notNull(),
		summary: text().notNull(),
		ask: text().notNull().default(""),
		excerpt: text().notNull(),
		asked_by: text().notNull(),
		place_key: text().notNull(),
		place_label: text().notNull(),
		account: text().notNull(),
		channel: text().notNull(),
		thread_ts: text(),
		message_ts: text().notNull(),
		refs: text().array().notNull().default([]),
		candidates: big().array().notNull().default([]),
		urgent: boolean().notNull().default(false),
		state: text({ enum: ITEMS_STATE }).notNull().default("open"),
		outcome: text(),
		card_home: text(),
		card_ref: text(),
		remind_at: time(),
		reminders: integer().notNull().default(0),
		/** Who must act next: the owner, or the one who asked. */
		waits_on: text({ enum: ITEMS_WAITS_ON }).notNull().default("owner"),
		/** Why the assistant thinks this is what was meant. */
		basis: text().notNull().default(""),
		unclear: boolean().notNull().default(false),
		ask_back: text().notNull().default(""),
		/** The pull request in one line; "" until it was looked up. */
		detail: text().notNull().default(""),
		/** Other names for it, for search. */
		aliases: text().notNull().default(""),
		/** An earlier request much like this one. */
		related: big(),
		words: words(sql`item_words(
			title || ' ' || summary || ' ' || excerpt || ' ' || asked_by || ' ' || place_label || ' ' || detail || ' ' ||
			coalesce(outcome, ''), refs)`).notNull(),
		alias_words: words(sql`words(aliases)`).notNull(),
		checked_at: now(),
		created_at: now(),
		closed_at: time(),
	},
	(t) => [
		foreignKey({ name: "items_topic_id_fkey", columns: [t.topic_id], foreignColumns: [topics.id] }),
		foreignKey({ name: "items_place_key_fkey", columns: [t.place_key], foreignColumns: [places.key] }),
		foreignKey({ name: "items_related_fkey", columns: [t.related], foreignColumns: [t.id] }),
		oneOf("items_kind_check", t.kind, ITEMS_KIND),
		oneOf("items_state_check", t.state, ITEMS_STATE),
		oneOf("items_waits_on_check", t.waits_on, ITEMS_WAITS_ON),
		index("items_open").on(t.topic_id).where(sql`${t.state} = 'open'`),
	],
);

const BOT_REVIEWS_STATE = ["asking", "waiting", "done", "failed"] as const;
export const botReviews = pgTable(
	"bot_reviews",
	{
		id: id(),
		item_id: big().notNull(),
		ref: text().notNull(),
		comment: text().notNull(),
		state: text({ enum: BOT_REVIEWS_STATE }).notNull(),
		asked_at: time().notNull(),
	},
	(t) => [
		foreignKey({ name: "bot_reviews_item_id_fkey", columns: [t.item_id], foreignColumns: [items.id] }),
		oneOf("bot_reviews_state_check", t.state, BOT_REVIEWS_STATE),
		uniqueIndex("bot_reviews_open").on(t.item_id, t.ref).where(sql`${t.state} in ('asking', 'waiting')`),
	],
);

const DRAFTS_AFTER = ["them", "done"] as const;
const DRAFTS_STATE = ["shown", "sending", "sent", "dropped", "failed"] as const;
/** Messages written for the owner to send. */
export const drafts = pgTable(
	"drafts",
	{
		id: id(),
		item_id: big().notNull(),
		intro: text().notNull(),
		text: text().notNull(),
		/** What becomes of the request once it is sent. */
		after: text({ enum: DRAFTS_AFTER }).notNull(),
		state: text({ enum: DRAFTS_STATE }).notNull().default("shown"),
		card_home: text(),
		card_ref: text(),
		changed_at: now(),
	},
	(t) => [
		foreignKey({ name: "drafts_item_id_fkey", columns: [t.item_id], foreignColumns: [items.id] }),
		oneOf("drafts_after_check", t.after, DRAFTS_AFTER),
		oneOf("drafts_state_check", t.state, DRAFTS_STATE),
	],
);

const HABITS_STATE = ["proposed", "active", "off"] as const;
/** How the owner works, as learned from corrections. */
export const habits = pgTable(
	"habits",
	{
		id: id(),
		subject: text().notNull(),
		rule: text().notNull(),
		state: text({ enum: HABITS_STATE }).notNull(),
		card_home: text(),
		card_ref: text(),
	},
	(t) => [oneOf("habits_state_check", t.state, HABITS_STATE)],
);
export const corrections = pgTable("corrections", {
	id: id(),
	detail: text().notNull(),
	learned: boolean().notNull().default(false),
	created_at: now(),
});

// What the assistant keeps

export const notes = pgTable(
	"notes",
	{
		id: id(),
		content: text().notNull(),
		aliases: text().notNull().default(""),
		words: words(sql`words(content)`).notNull(),
		alias_words: words(sql`words(aliases)`).notNull(),
		/** No longer true, kept as history. */
		replaced_by: big(),
		replaced_at: time(),
		created_at: now(),
	},
	(t) => [foreignKey({ name: "notes_replaced_by_fkey", columns: [t.replaced_by], foreignColumns: [t.id] })],
);

export const schedules = pgTable(
	"schedules",
	{
		id: id(),
		title: text().notNull().default(""),
		/** What to do, or what to say. */
		text: text().notNull().default(""),
		/** Whether the model works on the text. Otherwise the owner is shown the text itself. */
		asks: boolean().notNull().default(true),
		/** Whether the list of what waits for the owner comes first. */
		with_requests: boolean().notNull().default(false),
		/** On the owner's clock. Either this or `once_at` is set. */
		cron: text(),
		once_at: time(),
		paused: boolean().notNull().default(true),
		next_at: time(),
		run_once: boolean().notNull().default(false),
		/** Set when it keeps an eye on something: code calls this tool, and only a change goes to the model. */
		check_tool: text(),
		check_args: jsonb().$type<Record<string, unknown>>(),
		/** When to stop, in words. */
		until: text(),
		/** What the check found last time. */
		seen: text(),
		/** Failed checks, and changes not worth telling, in a row. */
		failures: integer().notNull().default(0),
		idle: integer().notNull().default(0),
	},
	(t) => [
		check("schedules_check", sql`num_nonnulls(${t.cron}, ${t.once_at}) = 1`),
		check("schedules_check1", sql`${t.check_tool} is null or ${t.cron} is not null`),
	],
);

export const scripts = pgTable("scripts", {
	name: text().primaryKey(),
	about: text().notNull(),
	language: text().$type<Language>().notNull(),
	code: text().notNull(),
	updated_at: now(),
});

/** A commit as the owner sees it on the card: what is pushed is exactly this, whatever happens in the box meanwhile. */
export const pushes = pgTable("pushes", {
	id: integer().primaryKey().generatedAlwaysAsIdentity(),
	repo: text().notNull(),
	branch: text().notNull(),
	is_new: boolean().notNull(),
	parent: text().notNull(),
	message: text().notNull(),
	/** Emptied once pushed. */
	files: jsonb().$type<FileChange[]>().notNull(),
	summary: text().notNull(),
	/** What changes, line by line, also when it is too long for the card. */
	diff: text().notNull().default(""),
	/** The commit, once it is pushed. */
	pushed: text(),
	created_at: now(),
});

export const settings = pgTable("settings", { key: text().primaryKey(), value: json<unknown>().notNull() });

/** What each model call cost. */
export const spending = pgTable(
	"spending",
	{
		id: id(),
		at: now(),
		purpose: text().notNull(),
		model: text().notNull(),
		input: integer().notNull(),
		output: integer().notNull(),
		cache_read: integer().notNull(),
		cache_write: integer().notNull(),
		usd: doublePrecision().notNull(),
	},
	(t) => [index("spending_at").on(t.at)],
);
