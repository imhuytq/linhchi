import {
	and,
	count,
	desc,
	eq,
	getTableColumns,
	gt,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	ne,
	not,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { PgColumn, PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { Db } from "../db.ts";
import { say } from "../i18n/say.ts";
import { botReviews, corrections, drafts, habits, items, nul, places, topicRefs, topics } from "../schema.ts";
import type { RequestKind } from "./triage.ts";

export type Topic = typeof topics.$inferSelect;
export interface OpenTopic extends Topic {
	/** How many requests wait in it. */
	open: number;
}
export type Place = typeof places.$inferSelect;
export type BotReview = typeof botReviews.$inferSelect;
export type Draft = typeof drafts.$inferSelect;
export type Habit = typeof habits.$inferSelect;

const {
	words: _words,
	alias_words: _aliasWords,
	checked_at: _checked,
	closed_at: _closed,
	...ITEM
} = getTableColumns(items);
/** The columns of a request, without what only a search and the reminders need. */
export const itemColumns = ITEM;
export type Item = Omit<typeof items.$inferSelect, "words" | "alias_words" | "checked_at" | "closed_at">;
export type NewItem = Omit<
	Item,
	"id" | "state" | "outcome" | "card_home" | "card_ref" | "reminders" | "waits_on" | "detail"
>;

/** The timestamp just before `ts`. */
const before = (ts: string) => {
	const micros = BigInt(ts.replace(".", "")) - 1n;
	return `${micros / 1_000_000n}.${String(micros % 1_000_000n).padStart(6, "0")}`;
};
const now = sql`now()`;
const recentTopic = sql`${topics.active_at} > now() - interval '45 days'`;
const isOpen = eq(items.state, "open");
const isRequest = ne(items.kind, "note");
/** What is given, unless it is empty. */
const orKeep = (value: string, column: PgColumn) => sql`coalesce(nullif(${nul(value)}, ''), ${column})`;

/** Topics, requests and reading positions. Timestamps of messages have one fixed width, so they compare as text. */
export class DeskStore {
	readonly #db: Db;
	constructor(db: Db) {
		this.#db = db;
	}

	/** All changes of `work`, or none. */
	atomically<T>(work: (store: DeskStore) => Promise<T>): Promise<T> {
		return this.#db.transaction((tx) => work(new DeskStore(tx)));
	}

	// Topics

	async fixedTopic(kind: RequestKind | "habits"): Promise<Topic> {
		await this.#db
			.insert(topics)
			.values({ fixed: kind, title: say().topics[kind] })
			.onConflictDoNothing({ target: topics.fixed });
		return (await this.#db.select().from(topics).where(eq(topics.fixed, kind)))[0]!;
	}

	async topic(id: number): Promise<Topic | undefined> {
		return (await this.#db.select().from(topics).where(eq(topics.id, id)))[0];
	}

	async topicAt(home: string): Promise<Topic | undefined> {
		return (await this.#db.select().from(topics).where(eq(topics.home, home)))[0];
	}

	#topicsWithOpen() {
		const open = this.#db
			.select({ topic_id: items.topic_id, open: count().as("open") })
			.from(items)
			.where(and(isOpen, isRequest))
			.groupBy(items.topic_id)
			.as("waiting");
		const n = sql<number>`coalesce(${open.open}, 0)`.mapWith(Number);
		return {
			n,
			query: this.#db
				.select({ ...getTableColumns(topics), open: n })
				.from(topics)
				.leftJoin(open, eq(open.topic_id, topics.id)),
		};
	}

	/** For a screen: what is going on, the latest first. */
	async openTopics(): Promise<OpenTopic[]> {
		const { n, query } = this.#topicsWithOpen();
		return query
			.where(
				and(
					not(topics.closed),
					sql`${topics.fixed} is distinct from 'habits'`,
					or(gt(n, 0), isNotNull(topics.fixed), recentTopic),
				),
			)
			.orderBy(desc(topics.active_at), desc(topics.id))
			.limit(200);
	}

	async openTopic(id: number): Promise<OpenTopic | undefined> {
		return (await this.#topicsWithOpen().query.where(eq(topics.id, id)))[0];
	}

	/** Pieces of work that a message may belong to, the latest first. */
	workTopics(limit = 30): Promise<Topic[]> {
		return this.#db
			.select()
			.from(topics)
			.where(and(isNull(topics.fixed), not(topics.closed), recentTopic))
			.orderBy(desc(topics.active_at), desc(topics.id))
			.limit(limit);
	}

	/**
	 * Pieces of work left alone for long whose title is mostly found in `text`, best match first. Short words are left
	 * out: they are in everything.
	 */
	async forgottenTopics(text: string, known: number[], limit = 5): Promise<Topic[]> {
		const { rows } = await this.#db.execute<{ id: number }>(sql`
			select t.id::float8 as id from topics t,
				lateral (select array(select w from unnest(words(t.title)) w where length(w) > 2) as title) x,
				lateral (select count(*) as hits from unnest(x.title) w where w = any(words(${nul(text)}))) y
			where t.fixed is null and not t.closed and y.hits >= 2 and y.hits * 2 >= cardinality(x.title)
			order by y.hits::float / cardinality(x.title) desc, t.active_at desc limit ${limit + known.length}`);
		const ids = rows.map((r) => r.id).filter((id) => !known.includes(id));
		const found = await this.#db.select().from(topics).where(inArray(topics.id, ids));
		return ids.slice(0, limit).flatMap((id) => found.find((t) => t.id === id) ?? []);
	}

	async createTopic(title: string, about: string): Promise<Topic> {
		return (
			await this.#db
				.insert(topics)
				.values({ title: nul(title), about: nul(about) })
				.returning()
		)[0]!;
	}

	async touchTopic(id: number, about: string): Promise<void> {
		await this.#db
			.update(topics)
			.set({ active_at: now, about: orKeep(about, topics.about) })
			.where(eq(topics.id, id));
	}

	async setTopicHome(id: number, home: string | null): Promise<void> {
		await this.#db.update(topics).set({ home }).where(eq(topics.id, id));
	}

	async renameTopic(home: string, title: string): Promise<void> {
		await this.#db.update(topics).set({ title }).where(eq(topics.home, home));
	}

	/** Nothing is filed under it any more. */
	async closeTopic(id: number): Promise<void> {
		await this.#db.update(topics).set({ closed: true }).where(eq(topics.id, id));
		await this.#db.delete(topicRefs).where(eq(topicRefs.topic_id, id));
		await this.#db.update(places).set({ topic_id: null }).where(eq(places.topic_id, id));
	}

	async topicOfRefs(refs: string[]): Promise<number | undefined> {
		const [best] = await this.#db
			.select({ topic_id: topicRefs.topic_id })
			.from(topicRefs)
			.where(inArray(topicRefs.ref, refs))
			.groupBy(topicRefs.topic_id)
			.orderBy(desc(count()))
			.limit(1);
		return best?.topic_id;
	}

	/** What names or continues this matter goes to `topicId` from now on; null: to no topic of its own. */
	async bind(refs: string[], placeKey: string | null, topicId: number | null): Promise<void> {
		if (topicId === null) await this.#db.delete(topicRefs).where(inArray(topicRefs.ref, refs));
		else if (refs.length > 0)
			await this.#db
				.insert(topicRefs)
				.values([...new Set(refs)].map((ref) => ({ ref, topic_id: topicId })))
				.onConflictDoUpdate({ target: topicRefs.ref, set: { topic_id: topicId } });
		if (placeKey)
			await this.#db
				.update(places)
				.set({ topic_id: topicId })
				.where(and(eq(places.key, placeKey), isNotNull(places.thread_ts)));
	}

	// Places

	async places(keys: string[]): Promise<Map<string, Place>> {
		const rows = await this.#db.select().from(places).where(inArray(places.key, keys));
		return new Map(rows.map((p) => [p.key, p]));
	}

	/** Notes a new message. A place seen for the first time is new from this message on. */
	async markNew(
		{ key, account, channel, thread_ts, kind }: Pick<Place, "key" | "account" | "channel" | "thread_ts" | "kind">,
		ts: string,
		at: Date,
	): Promise<void> {
		await this.#db
			.insert(places)
			.values({ key, account, channel, thread_ts, kind, handled_ts: before(ts), latest_ts: ts, dirty_at: at })
			.onConflictDoUpdate({
				target: places.key,
				set: {
					latest_ts: sql`greatest(${places.latest_ts}, excluded.latest_ts)`,
					dirty_at: sql`coalesce(${places.dirty_at}, excluded.dirty_at)`,
				},
				setWhere: sql`excluded.latest_ts > ${places.handled_ts}`,
			});
	}

	/** Places with something new that has gone quiet, or has waited long enough. `soon`: keys that wait only `quiet.soon`. */
	duePlaces(
		at: Date,
		quiet: { soon: number; dm: number; other: number },
		soon: string[],
		maxWaitMs: number,
	): Promise<Place[]> {
		const isSoon = inArray(places.key, soon);
		const wait = sql`case when ${isSoon} then ${quiet.soon}::int when ${places.kind} = 'dm' then ${quiet.dm}::int else ${quiet.other}::int end`;
		return this.#db
			.select()
			.from(places)
			.where(
				and(
					isNotNull(places.dirty_at),
					or(
						sql`split_part(${places.latest_ts}, '.', 1)::bigint * 1000 <= ${at.getTime()}::bigint - ${wait}`,
						lte(places.dirty_at, new Date(at.getTime() - maxWaitMs)),
					),
				),
			)
			.orderBy(places.latest_ts);
	}

	async markHandled(key: string, ts: string, at: Date): Promise<void> {
		await this.#db
			.update(places)
			.set({
				handled_ts: sql`greatest(${places.handled_ts}, ${ts})`,
				dirty_at: sql`case when ${places.latest_ts} > ${ts} then ${at.toISOString()}::timestamptz end`,
			})
			.where(eq(places.key, key));
	}

	// Items

	async addItem(item: NewItem): Promise<Item> {
		const clean = Object.fromEntries(
			Object.entries(item).map(([key, value]) => [key, typeof value === "string" ? nul(value) : value]),
		) as NewItem;
		return (await this.#db.insert(items).values(clean).returning(ITEM))[0]!;
	}

	#items(...where: (SQL | undefined)[]) {
		return this.#db
			.select(ITEM)
			.from(items)
			.where(and(...where));
	}

	/** Changes a request that is still open. */
	async #change(id: number, news: PgUpdateSetSource<typeof items>): Promise<Item | undefined> {
		return (
			await this.#db
				.update(items)
				.set(news)
				.where(and(eq(items.id, id), isOpen))
				.returning(ITEM)
		)[0];
	}

	async item(id: number): Promise<Item | undefined> {
		return (await this.#items(eq(items.id, id)))[0];
	}

	async itemAt(home: string, ref: string): Promise<Item | undefined> {
		return (await this.#items(eq(items.card_home, home), eq(items.card_ref, ref)))[0];
	}

	/** Requests still waiting for the owner, oldest first. */
	openRequests(topicId?: number): Promise<Item[]> {
		const inTopic = topicId === undefined ? undefined : eq(items.topic_id, topicId);
		return this.#items(isOpen, isRequest, inTopic).orderBy(items.created_at, items.id);
	}

	/** Open requests, and notes that the owner must file. */
	waiting(): Promise<Item[]> {
		return this.#items(isOpen, or(isRequest, isNull(items.topic_id))).orderBy(items.created_at, items.id);
	}

	recent(topicId: number, limit: number): Promise<Item[]> {
		return this.#items(eq(items.topic_id, topicId), not(isOpen))
			.orderBy(desc(items.created_at), desc(items.id))
			.limit(limit);
	}

	settledLately(): Promise<Item[]> {
		return this.#items(not(isOpen), isRequest, sql`${items.closed_at} > now() - interval '24 hours'`)
			.orderBy(desc(items.closed_at))
			.limit(20);
	}

	unshown(): Promise<Item[]> {
		return this.#items(isOpen, isNull(items.card_ref)).orderBy(items.id);
	}

	/** Whether messages in this topic came from this conversation. */
	async cameFrom(topicId: number, account: string, channel: string): Promise<boolean> {
		const rows = await this.#db
			.select({ id: items.id })
			.from(items)
			.where(and(eq(items.topic_id, topicId), eq(items.account, account), eq(items.channel, channel)))
			.limit(1);
		return rows.length > 0;
	}

	async setCard(id: number, home: string | null, ref: string | null): Promise<void> {
		await this.#db.update(items).set({ card_home: home, card_ref: ref }).where(eq(items.id, id));
	}

	/** News of a request that is still open. */
	updateItem(
		id: number,
		news: { summary: string; ask: string; refs: string[]; basis: string; unclear: boolean; aliases: string },
	): Promise<Item | undefined> {
		const refs = sql.param(news.refs, items.refs);
		return this.#change(id, {
			summary: orKeep(news.summary, items.summary),
			ask: orKeep(news.ask, items.ask),
			basis: orKeep(news.basis, items.basis),
			refs: sql`array(select distinct unnest(${items.refs} || ${refs}::text[]))`,
			unclear: sql`${items.unclear} and ${news.unclear}`,
			aliases: sql`left(array_to_string(array(
				select distinct a from unnest(string_to_array(${items.aliases} || ', ' || ${nul(news.aliases)}, ', ')) a
				where a <> '' order by a), ', '), 1000)`,
			detail: sql`case when ${refs}::text[] <@ ${items.refs} then ${items.detail} else '' end`,
		});
	}

	async setDetail(id: number, detail: string): Promise<void> {
		await this.#db
			.update(items)
			.set({ detail: nul(detail) })
			.where(eq(items.id, id));
	}

	/** The assistant was wrong about what is meant. */
	forgetObject(id: number): Promise<Item | undefined> {
		return this.#change(id, { refs: [], basis: "", detail: "", unclear: true });
	}

	/** The next step is up to the one who asked. */
	waitOnThem(id: number): Promise<Item | undefined> {
		return this.#change(id, { waits_on: "them", remind_at: null });
	}

	/** They did it. Gets a new card, so that the owner hears of it. */
	handBack(id: number, remindAt: Date | null): Promise<Item | undefined> {
		return this.#change(id, {
			waits_on: "owner",
			remind_at: remindAt,
			reminders: 0,
			card_home: null,
			card_ref: null,
		});
	}

	/** Undefined when it was closed already. */
	closeItem(id: number, state: "done" | "dropped", outcome: string): Promise<Item | undefined> {
		return this.#change(id, { state, outcome, closed_at: now, remind_at: null });
	}

	moveItem(id: number, topicId: number): Promise<Item | undefined> {
		return this.#change(id, { topic_id: topicId, candidates: [], card_home: null, card_ref: null });
	}

	setReminder(id: number, at: Date | null, reminders: number): Promise<Item | undefined> {
		return this.#change(id, { remind_at: at, reminders });
	}

	/** Requests to remind the owner of by `at`. */
	dueItems(at: Date): Promise<Item[]> {
		return this.#items(isOpen, isRequest, lte(items.remind_at, at)).orderBy(items.created_at, items.id);
	}

	/** Open requests not looked at since `since`; reviews, which the owner does elsewhere, since `reviewsSince`. */
	uncheckedItems(since: Date, reviewsSince: Date, limit: number): Promise<Item[]> {
		const elsewhere = sql`${items.kind} = 'review' and ${items.refs} <> '{}'`;
		const limitOf = sql`case when ${elsewhere} then ${reviewsSince.toISOString()}::timestamptz else ${since.toISOString()}::timestamptz end`;
		return this.#items(isOpen, isRequest, lt(items.checked_at, limitOf)).orderBy(items.checked_at).limit(limit);
	}

	async markChecked(id: number): Promise<void> {
		await this.#db.update(items).set({ checked_at: now }).where(eq(items.id, id));
	}

	// Reviews by bots

	/** Undefined while another one for the same pull request is open. */
	async startReview(itemId: number, ref: string, comment: string, at: Date): Promise<BotReview | undefined> {
		const [started] = await this.#db
			.insert(botReviews)
			.values({ item_id: itemId, ref, comment, state: "asking", asked_at: at })
			.onConflictDoNothing()
			.returning();
		return started;
	}

	async setReview(id: number, state: BotReview["state"]): Promise<void> {
		await this.#db.update(botReviews).set({ state }).where(eq(botReviews.id, id));
	}

	openReviews(itemId?: number): Promise<BotReview[]> {
		const ofItem = itemId === undefined ? undefined : eq(botReviews.item_id, itemId);
		return this.#db
			.select()
			.from(botReviews)
			.where(and(inArray(botReviews.state, ["asking", "waiting"]), ofItem))
			.orderBy(botReviews.id);
	}

	async lastReview(itemId: number, ref: string): Promise<BotReview | undefined> {
		const [last] = await this.#db
			.select()
			.from(botReviews)
			.where(and(eq(botReviews.item_id, itemId), eq(botReviews.ref, ref)))
			.orderBy(desc(botReviews.asked_at))
			.limit(1);
		return last;
	}

	// Messages for the owner to send

	async addDraft(itemId: number, intro: string, text: string, after: Draft["after"]): Promise<void> {
		await this.#db.insert(drafts).values({ item_id: itemId, intro: nul(intro), text: nul(text), after });
	}

	#drafts(...where: SQL[]): Promise<Draft[]> {
		return this.#db
			.select()
			.from(drafts)
			.where(and(...where))
			.orderBy(drafts.id);
	}

	async draft(id: number): Promise<Draft | undefined> {
		return (await this.#drafts(eq(drafts.id, id)))[0];
	}

	async draftAt(home: string, ref: string): Promise<Draft | undefined> {
		return (await this.#drafts(eq(drafts.card_home, home), eq(drafts.card_ref, ref)))[0];
	}

	shownDrafts(itemId: number): Promise<Draft[]> {
		return this.#drafts(eq(drafts.item_id, itemId), eq(drafts.state, "shown"));
	}

	unshownDrafts(): Promise<Draft[]> {
		return this.#drafts(eq(drafts.state, "shown"), isNull(drafts.card_ref));
	}

	stuckDrafts(since: Date): Promise<Draft[]> {
		return this.#drafts(eq(drafts.state, "sending"), lt(drafts.changed_at, since));
	}

	async setDraftCard(id: number, home: string, ref: string): Promise<void> {
		await this.#db.update(drafts).set({ card_home: home, card_ref: ref }).where(eq(drafts.id, id));
	}

	/** Undefined when it was no longer in state `from`. `text`: what the owner made of it. */
	async moveDraft(id: number, from: Draft["state"], to: Draft["state"], text?: string): Promise<Draft | undefined> {
		const [moved] = await this.#db
			.update(drafts)
			.set({ state: to, changed_at: now, ...(text === undefined ? {} : { text: nul(text) }) })
			.where(and(eq(drafts.id, id), eq(drafts.state, from)))
			.returning();
		return moved;
	}

	// Habits

	async addHabit(subject: string, rule: string, state: Habit["state"]): Promise<Habit> {
		const habit = { subject: nul(subject), rule: nul(rule), state };
		return (await this.#db.insert(habits).values(habit).returning())[0]!;
	}

	async habit(id: number): Promise<Habit | undefined> {
		return (await this.#db.select().from(habits).where(eq(habits.id, id)))[0];
	}

	habits(): Promise<Habit[]> {
		return this.#db.select().from(habits).orderBy(habits.id);
	}

	/** What the owner confirmed, for a prompt. */
	async habitLines(): Promise<string[]> {
		const rows = await this.#db
			.select()
			.from(habits)
			.where(eq(habits.state, "active"))
			.orderBy(desc(habits.id))
			.limit(60);
		return rows.map(({ subject, rule }) => (subject ? `${subject}: ${rule}` : rule));
	}

	async setHabit(id: number, habit: Pick<Habit, "subject" | "rule" | "state">): Promise<Habit | undefined> {
		const [changed] = await this.#db
			.update(habits)
			.set({ subject: nul(habit.subject), rule: nul(habit.rule), state: habit.state })
			.where(eq(habits.id, id))
			.returning();
		return changed;
	}

	async setHabitCard(id: number, home: string, ref: string): Promise<void> {
		await this.#db.update(habits).set({ card_home: home, card_ref: ref }).where(eq(habits.id, id));
	}

	async addCorrection(detail: string): Promise<void> {
		await this.#db.insert(corrections).values({ detail: nul(detail) });
	}

	/** The latest corrections, for a prompt. */
	async corrections(limit = 10): Promise<string[]> {
		const rows = await this.#db
			.select({ detail: corrections.detail })
			.from(corrections)
			.orderBy(desc(corrections.id))
			.limit(limit);
		return rows.map((r) => r.detail);
	}

	unlearned(): Promise<{ id: number; detail: string }[]> {
		return this.#db
			.select({ id: corrections.id, detail: corrections.detail })
			.from(corrections)
			.where(not(corrections.learned))
			.orderBy(corrections.id)
			.limit(50);
	}

	async markLearned(ids: number[]): Promise<void> {
		await this.#db.update(corrections).set({ learned: true }).where(inArray(corrections.id, ids));
	}
}
