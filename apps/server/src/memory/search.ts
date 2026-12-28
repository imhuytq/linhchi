import { and, eq, gt, isNotNull, ne, not, notLike, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { Db } from "../db.ts";
import { type Item, itemColumns, type Source } from "../desk/desk-store.ts";
import type { ItemKind } from "../desk/triage.ts";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import { heard, inbox, isAnswer, items, messages, notes, threads, topics } from "../schema.ts";
import { line, words } from "../text.ts";
import { addDays, at, isDay, local } from "../time.ts";
import { type CatalogTool, textResult } from "../tools.ts";
import { hideValues } from "./guard.ts";

export interface Query {
	/** Words in any order, with or without accents; "" for everything. */
	text: string;
	/** Everything found must name this person; "" for anyone. */
	person?: string;
	from?: Date | null;
	to?: Date | null;
	limit: number;
}
export interface ItemQuery extends Query {
	kind?: ItemKind | null;
	/** Whether it still waits; null for both. */
	open?: boolean | null;
}
interface Found<T> {
	total: number;
	/** Whether the best one has every word that was asked for. */
	exact: boolean;
	rows: T[];
}
export type FoundItem = Item & { topic: string | null };
export type FoundNote = Pick<typeof notes.$inferSelect, "id" | "content" | "detail" | "created_at" | "replaced_at">;
export type FoundHeard = typeof heard.$inferSelect;
export interface FoundChat {
	question: string;
	answer: string;
	title: string | null;
	created_at: Date;
}

/** What a thing is found by: its own words, and other names for it, which count less. */
interface Doc {
	at: Date;
	main: string;
	extra?: string;
}

/**
 * A rare word counts more than a common one. No word is required: how well the best ones match decides where the list
 * ends. Reads everything there is, which takes a quarter of a second for ten thousand things.
 */
function ranked<T extends { id: number }>(rows: T[], q: Query, read: (row: T) => Doc): Found<T> {
	const [wanted, named] = [[...words(q.text)], [...words(q.person ?? "")]];
	const docs = rows.flatMap((row) => {
		const { at, main, extra = "" } = read(row);
		if ((q.from && at < q.from) || (q.to && at >= q.to)) return [];
		const own = words(main);
		if (!named.every((w) => own.has(w))) return [];
		const others = words(extra);
		const hits = wanted.flatMap((w) => (own.has(w) ? { w, weight: 1 } : others.has(w) ? { w, weight: 0.7 } : []));
		return [{ row, at, hits, score: 0 }];
	});
	const holding = new Map<string, number>();
	for (const { hits } of docs) for (const { w } of hits) holding.set(w, (holding.get(w) ?? 0) + 1);
	const value = (w: string) => {
		const n = holding.get(w)!;
		return Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
	};
	for (const doc of docs) doc.score = doc.hits.reduce((sum, { w, weight }) => sum + weight * value(w), 0);
	const least = 0.3 * docs.reduce((best, { score }) => Math.max(best, score), 0);
	const found = docs
		.filter((d) => wanted.length === 0 || (d.hits.length > 0 && d.score >= least))
		.sort((a, b) => b.score - a.score || b.at.getTime() - a.at.getTime() || b.row.id - a.row.id);
	return {
		total: found.length,
		exact: found.length > 0 && found[0]!.hits.length === wanted.length,
		rows: found.slice(0, q.limit).map((d) => d.row),
	};
}

/** Looks things up in everything the assistant has written down. */
export class Search {
	readonly #db: Db;
	constructor(db: Db) {
		this.#db = db;
	}

	/** Requests and messages from others, open and closed. */
	async items({ kind, open, ...q }: ItemQuery): Promise<Found<FoundItem>> {
		const waits = and(eq(items.state, "open"), ne(items.kind, "note"))!;
		const rows = await this.#db
			.select({ ...itemColumns, topic: topics.title })
			.from(items)
			.leftJoin(topics, and(eq(topics.id, items.topic_id), isNotNull(topics.thread_id)))
			.where(
				and(
					kind ? eq(items.kind, kind) : undefined,
					typeof open === "boolean" ? (open ? waits : not(waits)) : undefined,
				),
			);
		return ranked(rows, q, (i) => ({
			at: i.created_at,
			main: [i.title, i.summary, i.excerpt, i.asked_by, i.place_label, i.detail, i.outcome, i.topic, ...i.refs].join(
				" ",
			),
			extra: i.aliases,
		}));
	}

	/** Notes, also those that are no longer true. */
	async notes(q: Query): Promise<Found<FoundNote>> {
		const { id, content, detail, aliases, created_at, replaced_at } = notes;
		const rows = await this.#db.select({ id, content, detail, aliases, created_at, replaced_at }).from(notes);
		return ranked(rows, q, (n) => ({ at: n.created_at, main: n.content, extra: `${n.aliases} ${n.detail}` }));
	}

	/** Lasting facts that people told each other. */
	async heard(q: Query): Promise<Found<FoundHeard>> {
		const rows = await this.#db.select().from(heard);
		return ranked(rows, q, (h) => ({
			at: h.said_at,
			main: `${h.content} ${h.said_by} ${h.place_label}`,
			extra: h.aliases,
		}));
	}

	/** What the owner asked the assistant and the answers. A question without an answer yet is the one being worked on. */
	async chats(q: Query): Promise<Found<FoundChat & { id: number }>> {
		const later = alias(messages, "later");
		const answer = this.#db
			.select({ id: later.id })
			.from(later)
			.where(and(eq(later.thread_id, messages.thread_id), gt(later.id, messages.id), isAnswer(later)))
			.orderBy(later.id)
			.limit(1);
		const answers = alias(messages, "answer");
		const rows = await this.#db
			.select({
				...{ id: inbox.id, created_at: inbox.created_at, question: inbox.text },
				...{ title: threads.title, payload: answers.payload },
			})
			.from(inbox)
			.innerJoin(messages, eq(messages.inbox_id, inbox.id))
			.innerJoin(answers, eq(answers.id, sql`(${answer})`))
			.innerJoin(threads, eq(threads.id, inbox.thread_id))
			.where(notLike(inbox.origin, "event:%"));
		const chats = rows.map(({ payload, ...chat }) => {
			const { content } = payload as { content: { type: string; text?: string }[] };
			return { ...chat, answer: content.flatMap((c) => (c.type === "text" ? (c.text ?? "") : [])).join(" ") };
		});
		return ranked(chats, q, (c) => ({ at: c.created_at, main: `${c.question} ${c.answer}` }));
	}
}

const KINDS: readonly ItemKind[] = ["request", "review", "note"];
const PLACES = ["requests", "notes", "heard", "chats"];

const date = (moment: Date) => `${local(moment).day} ${local(moment).time}`;

export function outcomeOf(i: Item): string {
	const words = say().cards;
	if (i.kind === "note") return words.note;
	return i.state === "open" ? words.stillOpen : words.ended(i.outcome ?? "");
}

function describeItem(i: FoundItem, link: string | undefined): string {
	return [
		`R${i.id}`,
		date(i.created_at),
		`${i.asked_by}, ${i.place_label}`,
		i.topic ?? "no topic yet",
		i.summary,
		outcomeOf(i),
		...(i.refs.length > 0 ? [i.refs.join(" ")] : []),
		`channel_id=${i.channel} thread_ts=${i.thread_ts ?? i.message_ts}`,
		...(link ? [link] : []),
	].join(" | ");
}

function section<T>(name: string, found: Found<T>, describe: (row: T) => string): string[] {
	if (found.rows.length === 0) return [];
	const cut = found.total > found.rows.length ? `, the best ${found.rows.length} of them` : "";
	return [
		`## ${name}: ${found.total}${cut}${found.exact ? "" : " (only some of the words match)"}`,
		...found.rows.map(describe),
	];
}

/** `link`: the address of the message that asked; undefined while its account is closed. */
export function searchTool(search: Search, link?: (source: Source) => Promise<string | undefined>): CatalogTool {
	return {
		name: "search_memory",
		label: say().tools.searchMemory,
		service: "core",
		access: "read",
		ownerOnly: true,
		description:
			"Searches everything that was recorded: requests = requests and messages from others, waiting and done, who asked for what and how it ended; " +
			"notes = notes about the owner and their work, from the owner; " +
			"heard = lasting facts that other people told each other, by whoever said them; chats = what the owner asked you before and what you answered, in every conversation. " +
			"Use it first when the owner asks about the past. Results are ranked and rare words count more, so do add " +
			"synonyms and English words. An inbox is only covered since the owner turned on following it.",
		parameters: {
			type: "object",
			properties: {
				query: {
					type: "string",
					description: "Words and synonyms, with or without accents, such as 'login sign-in error' or 'PR 2773'",
				},
				in: { type: "array", items: { type: "string", enum: PLACES }, description: "Leave out to search all" },
				person: { type: "string", description: "Only what names this person" },
				from: { type: "string", description: "From this day on, YYYY-MM-DD, on the owner's calendar" },
				to: { type: "string", description: "Up to the end of this day, YYYY-MM-DD" },
				kind: { type: "string", enum: KINDS, description: "Only for requests" },
				open: { type: "boolean", description: "Only for requests. true: waiting. false: done, and notes" },
			},
			additionalProperties: false,
		},
		execute: async (_id, args: Record<string, unknown>) => {
			const said = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, 300) : "");
			const [text, person] = [said(args.query), said(args.person)];
			const day = (value: unknown) => (typeof value === "string" && isDay(value) ? value : null);
			const [from, last] = [day(args.from), day(args.to)];
			// A filter that is silently left out would make the answer look complete.
			if ((args.from && !from) || (args.to && !last)) return textResult("Days must look like YYYY-MM-DD.", true);
			const kind = KINDS.find((k) => k === args.kind) ?? null;
			const open = typeof args.open === "boolean" ? args.open : null;
			if (!text && !person && !from && !last && !kind && open === null)
				return textResult("At least one condition is needed.", true);
			// Only these are compared; other scripts would match everything.
			const readable = (value: string) => !value || /[a-z0-9đ]/i.test(value.normalize("NFD"));
			if (!readable(text) || !readable(person)) return textResult("The words need Latin letters or digits.", true);
			const asked = Array.isArray(args.in) && args.in.length > 0 ? args.in : PLACES;
			// Kind and state are about requests, so asking for them leaves the rest out.
			const wants = (place: string) => asked.includes(place) && (place === "requests" || (!kind && open === null));
			const q = {
				text,
				person,
				from: from === null ? null : at(from),
				to: last === null ? null : at(addDays(last, 1)),
			};
			const none = { total: 0, exact: false, rows: [] };
			const [items, notes, heard, chats] = await Promise.all([
				wants("requests") ? search.items({ ...q, kind, open, limit: 12 }) : none,
				wants("notes") ? search.notes({ ...q, limit: 6 }) : none,
				wants("heard") ? search.heard({ ...q, limit: 6 }) : none,
				wants("chats") ? search.chats({ ...q, limit: 5 }) : none,
			]);
			const links = new Map<Source, string>();
			if (link)
				await Promise.all(
					[...items.rows, ...heard.rows].map(async (source) => {
						try {
							const url = await link(source);
							if (url) links.set(source, url);
						} catch (error) {
							log("search.no_link", { error: errorKind(error) });
						}
					}),
				);
			const found = [
				...section("Requests", items, (i) => describeItem(i, links.get(i))),
				...section(
					"Notes",
					notes,
					(n) =>
						`N${n.id} | ${date(n.created_at)} | ${n.content}${n.detail && ` | more: ${line(hideValues(n.detail), 300)}`}${n.replaced_at ? ` | NO LONGER TRUE since ${date(n.replaced_at)}` : ""}`,
				),
				...section("Said by others, not by the owner", heard, (h) =>
					[`H${h.id}`, date(h.said_at), `${h.said_by}, ${h.place_label}`, h.content, links.get(h) ?? ""]
						.filter(Boolean)
						.join(" | "),
				),
				...section(
					"Earlier chats",
					chats,
					(c) => `${date(c.created_at)} | owner: ${line(c.question, 200)} | you: ${line(c.answer, 500)}`,
				),
			];
			return textResult(
				found.join("\n") ||
					"Nothing matches. Try other words, drop conditions, then search the connected services themselves.",
			);
		},
	};
}
