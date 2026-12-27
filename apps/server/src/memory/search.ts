import { eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Db } from "../db.ts";
import { type Item, itemColumns } from "../desk/desk-store.ts";
import type { ItemKind } from "../desk/triage.ts";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import { items, notes, nul, topics } from "../schema.ts";
import { line } from "../text.ts";
import { addDays, at, isDay, local } from "../time.ts";
import { type CatalogTool, textResult } from "../tools.ts";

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
export type FoundNote = Pick<typeof notes.$inferSelect, "id" | "content" | "created_at" | "replaced_at">;
export interface FoundChat {
	question: string;
	answer: string;
	title: string | null;
	created_at: Date;
}

/**
 * Ranks `docs`, a query that gives id, at, main and extra. A rare word counts more than a common one, and a word found
 * only in the aliases counts less. No word is required: how well the best ones match decides where the list ends.
 */
const ranked = (docs: SQL, q: Query) => sql`
	with q as materialized (select w from unnest(words(${nul(q.text)})) w),
	docs as materialized (
		select * from (${docs}) d
		where words(${nul(q.person ?? "")}) <@ d.main
			${q.from ? sql`and d.at >= ${q.from.toISOString()}` : sql``} ${q.to ? sql`and d.at < ${q.to.toISOString()}` : sql``}
	),
	hits as materialized (
		select d.id, q.w, case when q.w = any(d.main) then 1 else 0.7 end as weight
		from docs d join q on q.w = any(d.main) or q.w = any(d.extra)
	),
	rarity as (
		select w, ln(1 + ((select count(*) from docs) - count(*) + 0.5) / (count(*) + 0.5)) as value from hits group by w
	),
	scores as materialized (
		select id, sum(weight * value) as score, count(*) as matched from hits join rarity using (w) group by id
	)
	select d.id::float8 as id, count(*) over ()::int as total, coalesce(s.matched, 0) = (select count(*) from q) as exact
	from docs d left join scores s using (id)
	where not exists (select from q) or s.score >= 0.3 * (select max(score) from scores)
	order by s.score desc nulls last, d.at desc, d.id desc limit ${q.limit}`;

/** Looks things up in everything the assistant has written down. */
export class Search {
	readonly #db: Db;
	constructor(db: Db) {
		this.#db = db;
	}

	/** `load`: fetches what was found, by id. */
	async #find<T extends { id: number }>(
		docs: SQL,
		q: Query,
		load: (ids: number[]) => PromiseLike<T[]>,
	): Promise<Found<T>> {
		const { rows: found } = await this.#db.execute<{ id: number; total: number; exact: boolean }>(ranked(docs, q));
		const byId = new Map(found.length > 0 ? (await load(found.map((f) => f.id))).map((r) => [r.id, r]) : []);
		return {
			total: found[0]?.total ?? 0,
			exact: found[0]?.exact ?? false,
			rows: found.flatMap((f) => byId.get(f.id) ?? []),
		};
	}

	/** Requests and messages from others, open and closed. */
	items({ kind, open, ...q }: ItemQuery): Promise<Found<FoundItem>> {
		const waits = sql`(i.state = 'open' and i.kind <> 'note')`;
		return this.#find(
			sql`select i.id, i.created_at as at, i.words || words(coalesce(t.title, '')) as main, i.alias_words as extra
				from items i left join topics t on t.id = i.topic_id
				where true ${kind ? sql`and i.kind = ${kind}` : sql``} ${typeof open === "boolean" ? sql`and ${waits} = ${open}` : sql``}`,
			q,
			(ids) =>
				this.#db
					.select({ ...itemColumns, topic: topics.title })
					.from(items)
					.leftJoin(topics, eq(topics.id, items.topic_id))
					.where(inArray(items.id, ids)),
		);
	}

	/** Notes, also those that are no longer true. */
	notes(q: Query): Promise<Found<FoundNote>> {
		const { id, content, created_at, replaced_at } = notes;
		return this.#find(sql`select id, created_at as at, words as main, alias_words as extra from notes`, q, (ids) =>
			this.#db.select({ id, content, created_at, replaced_at }).from(notes).where(inArray(id, ids)),
		);
	}

	/** What the owner asked the assistant and the answers. A question without an answer yet is the one being worked on. */
	chats(q: Query): Promise<Found<FoundChat & { id: number }>> {
		const answer = (column: SQL) =>
			sql`join messages m on m.inbox_id = i.id
				join lateral (select ${column} from messages r where r.thread_id = m.thread_id and r.id > m.id
					and r.answer_words is not null order by r.id limit 1) a on true`;
		return this.#find(
			sql`select i.id, i.created_at as at, i.words || a.answer_words as main, '{}'::text[] as extra
				from inbox i ${answer(sql`r.answer_words`)} where i.origin not like 'event:%'`,
			q,
			async (ids) => {
				type Row = Omit<FoundChat, "created_at"> & { id: number; created_at: string };
				const { rows } = await this.#db.execute<Row>(sql`
					select i.id::float8 as id, i.created_at, i.text as question, t.title,
						(select string_agg(c->>'text', ' ') from json_array_elements(a.payload->'content') c where c->>'type' = 'text') as answer
					from inbox i join threads t on t.id = i.thread_id ${answer(sql`r.payload`)}
					where i.id in ${ids}`);
				return rows.map((r) => ({ ...r, created_at: new Date(r.created_at) }));
			},
		);
	}
}

const KINDS: readonly ItemKind[] = ["review", "ops", "question", "note"];
const PLACES = ["requests", "notes", "chats"];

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
export function searchTool(search: Search, link?: (item: Item) => Promise<string | undefined>): CatalogTool {
	return {
		name: "search_memory",
		label: say().tools.searchMemory,
		service: "core",
		access: "read",
		ownerOnly: true,
		description:
			"Searches everything that was recorded: requests = requests and messages from others, waiting and done, who asked for what and how it ended; " +
			"notes = notes about the owner and their work; chats = what the owner asked you before and what you answered. " +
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
			const words = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, 300) : "");
			const [text, person] = [words(args.query), words(args.person)];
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
			const [items, notes, chats] = await Promise.all([
				wants("requests") ? search.items({ ...q, kind, open, limit: 12 }) : none,
				wants("notes") ? search.notes({ ...q, limit: 6 }) : none,
				wants("chats") ? search.chats({ ...q, limit: 5 }) : none,
			]);
			const links = new Map<number, string>();
			if (link)
				await Promise.all(
					items.rows.map(async (i) => {
						try {
							const url = await link(i);
							if (url) links.set(i.id, url);
						} catch (error) {
							log("search.no_link", { error: errorKind(error) });
						}
					}),
				);
			const found = [
				...section("Requests", items, (i) => describeItem(i, links.get(i.id))),
				...section(
					"Notes",
					notes,
					(n) =>
						`N${n.id} | ${date(n.created_at)} | ${n.content}${n.replaced_at ? ` | NO LONGER TRUE since ${date(n.replaced_at)}` : ""}`,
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
