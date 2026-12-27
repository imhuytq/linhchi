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
	notInArray,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { SQLiteColumn, SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core";
import type { Db } from "../db.ts";
import { say } from "../i18n/say.ts";
import { botReviews, corrections, drafts, habits, items, NOW, nul, places, topicRefs, topics } from "../schema.ts";
import { words } from "../text.ts";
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

const { checked_at: _checked, closed_at: _closed, ...ITEM } = getTableColumns(items);
/** The columns of a request, without what only the reminders need. */
export const itemColumns = ITEM;
export type Item = Omit<typeof items.$inferSelect, "checked_at" | "closed_at">;
export type NewItem = Omit<
	Item,
	"id" | "state" | "outcome" | "card_home" | "card_ref" | "reminders" | "waits_on" | "detail"
>;

/** The timestamp just before `ts`. */
const before = (ts: string) => {
	const micros = BigInt(ts.replace(".", "")) - 1n;
	return `${micros / 1_000_000n}.${String(micros % 1_000_000n).padStart(6, "0")}`;
};
const DAY_MS = 24 * 60 * 60_000;
const recentTopic = sql`${topics.active_at} > ${NOW} - ${45 * DAY_MS}`;
const isOpen = eq(items.state, "open");
const isRequest = ne(items.kind, "note");
/** What is given, unless it is empty. */
const orKeep = (value: string, column: SQLiteColumn) => sql`coalesce(nullif(${nul(value)}, ''), ${column})`;

/**
 * Topics, requests and reading positions. Timestamps of messages have one fixed width, so they compare as text.
 * Everything answers at once, so that several changes can be made together.
 */
export class DeskStore {
	readonly #db: Db;
	constructor(db: Db) {
		this.#db = db;
	}

	/** All changes of `work`, or none. */
	atomically<T>(work: (store: DeskStore) => T): T {
		return this.#db.transaction((tx) => work(new DeskStore(tx)));
	}

	// Topics

	fixedTopic(kind: RequestKind | "habits"): Topic {
		this.#db
			.insert(topics)
			.values({ fixed: kind, title: say().topics[kind] })
			.onConflictDoNothing({ target: topics.fixed })
			.run();
		return this.#db.select().from(topics).where(eq(topics.fixed, kind)).get()!;
	}

	topic(id: number): Topic | undefined {
		return this.#db.select().from(topics).where(eq(topics.id, id)).get();
	}

	topicAt(home: string): Topic | undefined {
		return this.#db.select().from(topics).where(eq(topics.home, home)).get();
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
	openTopics(): OpenTopic[] {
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
			.limit(200)
			.all();
	}

	openTopic(id: number): OpenTopic | undefined {
		return this.#topicsWithOpen().query.where(eq(topics.id, id)).get();
	}

	/** Pieces of work that a message may belong to, the latest first. */
	workTopics(limit = 30): Topic[] {
		return this.#db
			.select()
			.from(topics)
			.where(and(isNull(topics.fixed), not(topics.closed), recentTopic))
			.orderBy(desc(topics.active_at), desc(topics.id))
			.limit(limit)
			.all();
	}

	/**
	 * Pieces of work left alone for long whose title is mostly found in `text`, best match first. Short words are left
	 * out: they are in everything.
	 */
	forgottenTopics(text: string, known: number[], limit = 5): Topic[] {
		const said = words(text);
		return this.#db
			.select()
			.from(topics)
			.where(and(isNull(topics.fixed), not(topics.closed), notInArray(topics.id, known)))
			.all()
			.flatMap((topic) => {
				const title = [...words(topic.title)].filter((w) => w.length > 2);
				const hits = title.filter((w) => said.has(w)).length;
				return hits >= 2 && hits * 2 >= title.length ? [{ topic, fit: hits / title.length }] : [];
			})
			.sort((a, b) => b.fit - a.fit || b.topic.active_at.getTime() - a.topic.active_at.getTime())
			.slice(0, limit)
			.map(({ topic }) => topic);
	}

	createTopic(title: string, about: string): Topic {
		return this.#db
			.insert(topics)
			.values({ title: nul(title), about: nul(about) })
			.returning()
			.get();
	}

	touchTopic(id: number, about: string): void {
		this.#db
			.update(topics)
			.set({ active_at: NOW, about: orKeep(about, topics.about) })
			.where(eq(topics.id, id))
			.run();
	}

	setTopicHome(id: number, home: string | null): void {
		this.#db.update(topics).set({ home }).where(eq(topics.id, id)).run();
	}

	renameTopic(home: string, title: string): void {
		this.#db.update(topics).set({ title }).where(eq(topics.home, home)).run();
	}

	/** Nothing is filed under it any more. */
	closeTopic(id: number): void {
		this.#db.update(topics).set({ closed: true }).where(eq(topics.id, id)).run();
		this.#db.delete(topicRefs).where(eq(topicRefs.topic_id, id)).run();
		this.#db.update(places).set({ topic_id: null }).where(eq(places.topic_id, id)).run();
	}

	topicOfRefs(refs: string[]): number | undefined {
		const best = this.#db
			.select({ topic_id: topicRefs.topic_id })
			.from(topicRefs)
			.where(inArray(topicRefs.ref, refs))
			.groupBy(topicRefs.topic_id)
			.orderBy(desc(count()))
			.limit(1)
			.get();
		return best?.topic_id;
	}

	/** What names or continues this matter goes to `topicId` from now on; null: to no topic of its own. */
	bind(refs: string[], placeKey: string | null, topicId: number | null): void {
		if (topicId === null) this.#db.delete(topicRefs).where(inArray(topicRefs.ref, refs)).run();
		else if (refs.length > 0)
			this.#db
				.insert(topicRefs)
				.values([...new Set(refs)].map((ref) => ({ ref, topic_id: topicId })))
				.onConflictDoUpdate({ target: topicRefs.ref, set: { topic_id: topicId } })
				.run();
		if (placeKey)
			this.#db
				.update(places)
				.set({ topic_id: topicId })
				.where(and(eq(places.key, placeKey), isNotNull(places.thread_ts)))
				.run();
	}

	// Places

	places(keys: string[]): Map<string, Place> {
		const rows = this.#db.select().from(places).where(inArray(places.key, keys)).all();
		return new Map(rows.map((p) => [p.key, p]));
	}

	/** Notes a new message. A place seen for the first time is new from this message on. */
	markNew(
		{ key, account, channel, thread_ts, kind }: Pick<Place, "key" | "account" | "channel" | "thread_ts" | "kind">,
		ts: string,
		at: Date,
	): void {
		this.#db
			.insert(places)
			.values({ key, account, channel, thread_ts, kind, handled_ts: before(ts), latest_ts: ts, dirty_at: at })
			.onConflictDoUpdate({
				target: places.key,
				set: {
					latest_ts: sql`max(${places.latest_ts}, excluded.latest_ts)`,
					dirty_at: sql`coalesce(${places.dirty_at}, excluded.dirty_at)`,
				},
				setWhere: sql`excluded.latest_ts > ${places.handled_ts}`,
			})
			.run();
	}

	/** Places with something new that has gone quiet, or has waited long enough. `soon`: keys that wait only `quiet.soon`. */
	duePlaces(at: Date, quiet: { soon: number; dm: number; other: number }, soon: string[], maxWaitMs: number): Place[] {
		const isSoon = inArray(places.key, soon);
		const wait = sql`case when ${isSoon} then ${quiet.soon} when ${places.kind} = 'dm' then ${quiet.dm} else ${quiet.other} end`;
		return this.#db
			.select()
			.from(places)
			.where(
				and(
					isNotNull(places.dirty_at),
					or(
						sql`cast(${places.latest_ts} as integer) * 1000 <= ${at.getTime()} - ${wait}`,
						lte(places.dirty_at, new Date(at.getTime() - maxWaitMs)),
					),
				),
			)
			.orderBy(places.latest_ts)
			.all();
	}

	markHandled(key: string, ts: string, at: Date): void {
		this.#db
			.update(places)
			.set({
				handled_ts: sql`max(${places.handled_ts}, ${ts})`,
				dirty_at: sql`case when ${places.latest_ts} > ${ts} then ${at.getTime()} end`,
			})
			.where(eq(places.key, key))
			.run();
	}

	// Items

	addItem(item: NewItem): Item {
		const clean = Object.fromEntries(
			Object.entries(item).map(([key, value]) => [key, typeof value === "string" ? nul(value) : value]),
		) as NewItem;
		return this.#db.insert(items).values(clean).returning(ITEM).get();
	}

	#items(...where: (SQL | undefined)[]) {
		return this.#db
			.select(ITEM)
			.from(items)
			.where(and(...where));
	}

	/** Changes a request that is still open. */
	#change(id: number, news: SQLiteUpdateSetSource<typeof items>): Item | undefined {
		return this.#db
			.update(items)
			.set(news)
			.where(and(eq(items.id, id), isOpen))
			.returning(ITEM)
			.get();
	}

	item(id: number): Item | undefined {
		return this.#items(eq(items.id, id)).get();
	}

	itemAt(home: string, ref: string): Item | undefined {
		return this.#items(eq(items.card_home, home), eq(items.card_ref, ref)).get();
	}

	/** Requests still waiting for the owner, oldest first. */
	openRequests(topicId?: number): Item[] {
		const inTopic = topicId === undefined ? undefined : eq(items.topic_id, topicId);
		return this.#items(isOpen, isRequest, inTopic).orderBy(items.created_at, items.id).all();
	}

	/** Open requests, and notes that the owner must file. */
	waiting(): Item[] {
		return this.#items(isOpen, or(isRequest, isNull(items.topic_id)))
			.orderBy(items.created_at, items.id)
			.all();
	}

	recent(topicId: number, limit: number): Item[] {
		return this.#items(eq(items.topic_id, topicId), not(isOpen))
			.orderBy(desc(items.created_at), desc(items.id))
			.limit(limit)
			.all();
	}

	settledLately(): Item[] {
		return this.#items(not(isOpen), isRequest, sql`${items.closed_at} > ${NOW} - ${DAY_MS}`)
			.orderBy(desc(items.closed_at))
			.limit(20)
			.all();
	}

	unshown(): Item[] {
		return this.#items(isOpen, isNull(items.card_ref)).orderBy(items.id).all();
	}

	/** Whether messages in this topic came from this conversation. */
	cameFrom(topicId: number, account: string, channel: string): boolean {
		const rows = this.#db
			.select({ id: items.id })
			.from(items)
			.where(and(eq(items.topic_id, topicId), eq(items.account, account), eq(items.channel, channel)))
			.limit(1)
			.all();
		return rows.length > 0;
	}

	setCard(id: number, home: string | null, ref: string | null): void {
		this.#db.update(items).set({ card_home: home, card_ref: ref }).where(eq(items.id, id)).run();
	}

	/** News of a request that is still open. */
	updateItem(
		id: number,
		news: { summary: string; ask: string; refs: string[]; basis: string; unclear: boolean; aliases: string },
	): Item | undefined {
		const old = this.item(id);
		if (!old) return undefined;
		const refs = [...new Set([...old.refs, ...news.refs])];
		const aliases = new Set([...old.aliases.split(", "), ...nul(news.aliases).split(", ")].filter(Boolean));
		return this.#change(id, {
			summary: nul(news.summary) || old.summary,
			ask: nul(news.ask) || old.ask,
			basis: nul(news.basis) || old.basis,
			refs,
			unclear: old.unclear && news.unclear,
			aliases: [...aliases].sort().join(", ").slice(0, 1000).toWellFormed(),
			// Looked up again when there is something new to look at.
			detail: refs.length > old.refs.length ? "" : old.detail,
		});
	}

	setDetail(id: number, detail: string): void {
		this.#db
			.update(items)
			.set({ detail: nul(detail) })
			.where(eq(items.id, id))
			.run();
	}

	/** The assistant was wrong about what is meant. */
	forgetObject(id: number): Item | undefined {
		return this.#change(id, { refs: [], basis: "", detail: "", unclear: true });
	}

	/** The next step is up to the one who asked. */
	waitOnThem(id: number): Item | undefined {
		return this.#change(id, { waits_on: "them", remind_at: null });
	}

	/** They did it. Gets a new card, so that the owner hears of it. */
	handBack(id: number, remindAt: Date | null): Item | undefined {
		return this.#change(id, {
			waits_on: "owner",
			remind_at: remindAt,
			reminders: 0,
			card_home: null,
			card_ref: null,
		});
	}

	/** Undefined when it was closed already. */
	closeItem(id: number, state: "done" | "dropped", outcome: string): Item | undefined {
		return this.#change(id, { state, outcome, closed_at: NOW, remind_at: null });
	}

	moveItem(id: number, topicId: number): Item | undefined {
		return this.#change(id, { topic_id: topicId, candidates: [], card_home: null, card_ref: null });
	}

	setReminder(id: number, at: Date | null, reminders: number): Item | undefined {
		return this.#change(id, { remind_at: at, reminders });
	}

	/** Requests to remind the owner of by `at`. */
	dueItems(at: Date): Item[] {
		return this.#items(isOpen, isRequest, lte(items.remind_at, at)).orderBy(items.created_at, items.id).all();
	}

	/** Open requests not looked at since `since`; reviews, which the owner does elsewhere, since `reviewsSince`. */
	uncheckedItems(since: Date, reviewsSince: Date, limit: number): Item[] {
		const elsewhere = sql`${items.kind} = 'review' and ${items.refs} <> '[]'`;
		const limitOf = sql`case when ${elsewhere} then ${reviewsSince.getTime()} else ${since.getTime()} end`;
		return this.#items(isOpen, isRequest, lt(items.checked_at, limitOf)).orderBy(items.checked_at).limit(limit).all();
	}

	markChecked(id: number): void {
		this.#db.update(items).set({ checked_at: NOW }).where(eq(items.id, id)).run();
	}

	// Reviews by bots

	/** Undefined while another one for the same pull request is open. */
	startReview(itemId: number, ref: string, comment: string, at: Date): BotReview | undefined {
		const started = this.#db
			.insert(botReviews)
			.values({ item_id: itemId, ref, comment, state: "asking", asked_at: at })
			.onConflictDoNothing()
			.returning()
			.get();
		return started;
	}

	setReview(id: number, state: BotReview["state"]): void {
		this.#db.update(botReviews).set({ state }).where(eq(botReviews.id, id)).run();
	}

	openReviews(itemId?: number): BotReview[] {
		const ofItem = itemId === undefined ? undefined : eq(botReviews.item_id, itemId);
		return this.#db
			.select()
			.from(botReviews)
			.where(and(inArray(botReviews.state, ["asking", "waiting"]), ofItem))
			.orderBy(botReviews.id)
			.all();
	}

	lastReview(itemId: number, ref: string): BotReview | undefined {
		const last = this.#db
			.select()
			.from(botReviews)
			.where(and(eq(botReviews.item_id, itemId), eq(botReviews.ref, ref)))
			.orderBy(desc(botReviews.asked_at))
			.limit(1)
			.get();
		return last;
	}

	// Messages for the owner to send

	addDraft(itemId: number, intro: string, text: string, after: Draft["after"]): void {
		this.#db
			.insert(drafts)
			.values({ item_id: itemId, intro: nul(intro), text: nul(text), after })
			.run();
	}

	#drafts(...where: SQL[]): Draft[] {
		return this.#db
			.select()
			.from(drafts)
			.where(and(...where))
			.orderBy(drafts.id)
			.all();
	}

	draft(id: number): Draft | undefined {
		return this.#drafts(eq(drafts.id, id))[0];
	}

	draftAt(home: string, ref: string): Draft | undefined {
		return this.#drafts(eq(drafts.card_home, home), eq(drafts.card_ref, ref))[0];
	}

	shownDrafts(itemId: number): Draft[] {
		return this.#drafts(eq(drafts.item_id, itemId), eq(drafts.state, "shown"));
	}

	unshownDrafts(): Draft[] {
		return this.#drafts(eq(drafts.state, "shown"), isNull(drafts.card_ref));
	}

	stuckDrafts(since: Date): Draft[] {
		return this.#drafts(eq(drafts.state, "sending"), lt(drafts.changed_at, since));
	}

	setDraftCard(id: number, home: string, ref: string): void {
		this.#db.update(drafts).set({ card_home: home, card_ref: ref }).where(eq(drafts.id, id)).run();
	}

	/** Undefined when it was no longer in state `from`. `text`: what the owner made of it. */
	moveDraft(id: number, from: Draft["state"], to: Draft["state"], text?: string): Draft | undefined {
		const moved = this.#db
			.update(drafts)
			.set({ state: to, changed_at: NOW, ...(text === undefined ? {} : { text: nul(text) }) })
			.where(and(eq(drafts.id, id), eq(drafts.state, from)))
			.returning()
			.get();
		return moved;
	}

	// Habits

	addHabit(subject: string, rule: string, state: Habit["state"]): Habit {
		const habit = { subject: nul(subject), rule: nul(rule), state };
		return this.#db.insert(habits).values(habit).returning().get();
	}

	habit(id: number): Habit | undefined {
		return this.#db.select().from(habits).where(eq(habits.id, id)).get();
	}

	habits(): Habit[] {
		return this.#db.select().from(habits).orderBy(habits.id).all();
	}

	/** What the owner confirmed, for a prompt. */
	habitLines(): string[] {
		const rows = this.#db
			.select()
			.from(habits)
			.where(eq(habits.state, "active"))
			.orderBy(desc(habits.id))
			.limit(60)
			.all();
		return rows.map(({ subject, rule }) => (subject ? `${subject}: ${rule}` : rule));
	}

	setHabit(id: number, habit: Pick<Habit, "subject" | "rule" | "state">): Habit | undefined {
		const changed = this.#db
			.update(habits)
			.set({ subject: nul(habit.subject), rule: nul(habit.rule), state: habit.state })
			.where(eq(habits.id, id))
			.returning()
			.get();
		return changed;
	}

	setHabitCard(id: number, home: string, ref: string): void {
		this.#db.update(habits).set({ card_home: home, card_ref: ref }).where(eq(habits.id, id)).run();
	}

	addCorrection(detail: string): void {
		this.#db
			.insert(corrections)
			.values({ detail: nul(detail) })
			.run();
	}

	/** The latest corrections, for a prompt. */
	corrections(limit = 10): string[] {
		const rows = this.#db
			.select({ detail: corrections.detail })
			.from(corrections)
			.orderBy(desc(corrections.id))
			.limit(limit)
			.all();
		return rows.map((r) => r.detail);
	}

	unlearned(): { id: number; detail: string }[] {
		return this.#db
			.select({ id: corrections.id, detail: corrections.detail })
			.from(corrections)
			.where(not(corrections.learned))
			.orderBy(corrections.id)
			.limit(50)
			.all();
	}

	markLearned(ids: number[]): void {
		this.#db.update(corrections).set({ learned: true }).where(inArray(corrections.id, ids)).run();
	}
}
