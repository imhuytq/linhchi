import { randomUUID } from "node:crypto";
import {
	and,
	count,
	desc,
	eq,
	getTableColumns,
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
import { Copies } from "../copies.ts";
import type { Db } from "../db.ts";
import {
	botReviews,
	corrections,
	drafts,
	habits,
	heard,
	items,
	messages,
	NOW,
	nul,
	places,
	threads,
	topicRefs,
	topics,
} from "../schema.ts";

export type Topic = typeof topics.$inferSelect;
export interface OpenTopic extends Topic {
	/** How many requests wait in it. */
	open: number;
	/** How much came in that the owner has not seen. */
	news: number;
}
export type Place = typeof places.$inferSelect;
export type BotReview = typeof botReviews.$inferSelect;
export type Draft = typeof drafts.$inferSelect;
export type Habit = typeof habits.$inferSelect;

const { checked_at: _checked, ...ITEM } = getTableColumns(items);
/** The columns of a request, without what only the reminders need. */
export const itemColumns = ITEM;
export type Item = Omit<typeof items.$inferSelect, "checked_at">;
/** Where something was written. */
export type Source = Pick<Item, "account" | "channel" | "message_ts" | "thread_ts">;
export type NewHeard = Omit<typeof heard.$inferSelect, "id">;
export type NewItem = Omit<
	Item,
	"id" | "state" | "outcome" | "closed_at" | "card_home" | "card_ref" | "reminders" | "waits_on" | "promised" | "detail"
>;

/** The timestamp just before `ts`. */
const before = (ts: string) => {
	const micros = BigInt(ts.replace(".", "")) - 1n;
	return `${micros / 1_000_000n}.${String(micros % 1_000_000n).padStart(6, "0")}`;
};
const DAY_MS = 24 * 60 * 60_000;
/** So often a matter comes up before a channel is proposed for it. */
export const OFTEN = 3;
/** After so long without a word about it, a proposal is taken back. */
export const QUIET_DAYS = 7;
const isChannel = inArray(topics.state, ["open", "closed"]);
const isIdea = inArray(topics.state, ["idea", "proposed", "refused"]);
const isOpen = eq(items.state, "open");
const isRequest = ne(items.kind, "note");
/** The assistant asks which of a few channels it belongs to. */
const isUnsure = sql`${items.candidates} <> '[]'`;
const inMain = sql`(${items.topic_id} is null or ${items.topic_id} in (select id from topics where thread_id is null))`;
/** What the main conversation is called where channels have numbers. */
export const MAIN = 0;
const itemsIn = (topicId: number) => (topicId === MAIN ? inMain : eq(items.topic_id, topicId));
/** What is given, unless it is empty. */
const orKeep = (value: string, column: SQLiteColumn) => sql`coalesce(nullif(${nul(value)}, ''), ${column})`;

/**
 * Channels, requests and reading positions. Timestamps of messages have one fixed width, so they compare as text.
 * Everything answers at once, so that several changes can be made together.
 */
export class DeskStore {
	readonly #db: Db;
	readonly copies: Copies;
	constructor(db: Db) {
		this.#db = db;
		this.copies = new Copies(db);
	}

	/** All changes of `work`, or none. */
	atomically<T>(work: (store: DeskStore) => T): T {
		return this.#db.transaction((tx) => work(new DeskStore(tx)));
	}

	// Topics

	topic(id: number): Topic | undefined {
		return this.#db.select().from(topics).where(eq(topics.id, id)).get();
	}

	/** The channel that a conversation is. */
	topicOf(threadId: string): Topic | undefined {
		return this.#db.select().from(topics).where(eq(topics.thread_id, threadId)).get();
	}

	/** The channel with this name, however it is written. */
	topicNamed(title: string): Topic | undefined {
		const name = title.trim().toLowerCase();
		return this.allTopics().find((t) => t.title.toLowerCase() === name);
	}

	/** The latest matter of this name that has no channel, also one that was refused. */
	ideaNamed(title: string): Topic | undefined {
		const name = title.trim().toLowerCase();
		return this.#topics(isIdea, 1000).find((t) => t.title.toLowerCase() === name);
	}

	/** Where a chat app shows the channel; null while none does. */
	homeOf(topicId: number): string | null {
		const row = this.#db
			.select({ home: threads.home })
			.from(topics)
			.innerJoin(threads, eq(threads.id, topics.thread_id))
			.where(eq(topics.id, topicId))
			.get();
		return row?.home ?? null;
	}

	/** Every channel for a screen, the latest first. */
	allTopics(): OpenTopic[] {
		const open = sql<number>`(select count(*) from ${items} where ${items.topic_id} = ${topics.id} and ${isOpen} and ${isRequest})`;
		return this.#db
			.select({
				...getTableColumns(topics),
				open: open.mapWith(Number),
				news: this.#news(eq(items.topic_id, topics.id)),
			})
			.from(topics)
			.innerJoin(threads, eq(threads.id, topics.thread_id))
			.where(isChannel)
			.orderBy(desc(topics.active_at), desc(topics.id))
			.all();
	}

	/** How much the owner has not seen of what came by itself. Requests are shown on their own until they are settled. */
	#news(itsItems: SQL) {
		const seen = sql`coalesce(${threads.seen_at}, ${threads.created_at})`;
		const said = sql`(${messages.origin} in ('notice', 'schedule') or ${messages.origin} like 'event:%')`;
		return sql<number>`
			(select count(*) from ${messages} where ${messages.thread_id} = ${threads.id} and ${messages.created_at} > ${seen} and ${said}) +
			(select count(*) from ${items} where ${itsItems} and ${items.kind} = 'note' and ${items.checked_at} > ${seen})`.mapWith(
			Number,
		);
	}

	/** The same for the main conversation. */
	newsOfMain(threadId: string): number {
		const row = this.#db
			.select({ news: this.#news(inMain) })
			.from(threads)
			.where(eq(threads.id, threadId))
			.get();
		return row?.news ?? 0;
	}

	/** Channels that a message may belong to, the latest first. */
	openTopics(limit = 100): Topic[] {
		return this.#topics(eq(topics.state, "open"), limit);
	}

	/** Matters that came up lately and have no channel. */
	ideas(limit = 30): Topic[] {
		return this.#topics(and(isIdea, sql`${topics.active_at} > ${NOW} - ${45 * DAY_MS}`), limit);
	}

	/** Ideas that wait for the owner's yes or no. */
	proposals(): Topic[] {
		return this.#topics(eq(topics.state, "proposed"), 10);
	}

	#topics(where: SQL | undefined, limit: number): Topic[] {
		return this.#db
			.select()
			.from(topics)
			.where(where)
			.orderBy(desc(topics.active_at), desc(topics.id))
			.limit(limit)
			.all();
	}

	/** `threadId`: a conversation that becomes the channel; without it the channel gets a new one. */
	createTopic(title: string, about: string, threadId?: string): Topic {
		return this.#db
			.insert(topics)
			.values({ title: nul(title), about: nul(about), thread_id: threadId ?? this.#newThread() })
			.returning()
			.get();
	}

	#newThread(): string {
		const id = randomUUID();
		this.#db.insert(threads).values({ id }).run();
		return id;
	}

	addIdea(title: string, about: string, state: "idea" | "proposed" = "idea"): Topic {
		return this.#db
			.insert(topics)
			.values({ title: nul(title), about: nul(about), state })
			.returning()
			.get();
	}

	/** It came up once more. What comes up often enough is proposed to the owner. */
	mention(id: number, about: string): void {
		const often = sql`${topics.state} = 'idea' and ${topics.mentions} + 1 >= ${OFTEN}`;
		this.#db
			.update(topics)
			.set({
				active_at: NOW,
				mentions: sql`${topics.mentions} + 1`,
				// What belongs in a channel is for the owner to say.
				about: sql`case when ${isIdea} then ${orKeep(about, topics.about)} else ${topics.about} end`,
				state: sql`case when ${often} then 'proposed' else ${topics.state} end`,
			})
			.where(eq(topics.id, id))
			.run();
	}

	/**
	 * Makes a channel of an idea, with all that was filed under it. Undefined when it is none. `given`: what the owner
	 * calls it, and the conversation that becomes the channel.
	 */
	makeChannel(id: number, given: { title?: string; about?: string; threadId?: string } = {}): Topic | undefined {
		if (
			!this.#db
				.select({ id: topics.id })
				.from(topics)
				.where(and(eq(topics.id, id), isIdea))
				.get()
		)
			return undefined;
		const waiting = this.openRequests(id);
		const made = this.#db
			.update(topics)
			.set({
				state: "open",
				thread_id: given.threadId ?? this.#newThread(),
				active_at: NOW,
				...(given.title ? { title: nul(given.title) } : {}),
				...(given.about ? { about: nul(given.about) } : {}),
			})
			.where(eq(topics.id, id))
			.returning()
			.get();
		for (const item of waiting) this.#toChannel(item);
		return made;
	}

	makeProposal(id: number): void {
		this.#db
			.update(topics)
			.set({ state: "proposed", active_at: NOW })
			.where(and(eq(topics.id, id), eq(topics.state, "idea")))
			.run();
	}

	/**
	 * Takes back proposals that nobody writes about any more and that nothing waits in. They count on as ideas, so the
	 * next mention proposes them again, with a new card. Returned as they were, with the old card.
	 */
	withdrawProposals(): Topic[] {
		const waiting = this.#db
			.select({ id: items.topic_id })
			.from(items)
			.where(and(isOpen, isRequest, isNotNull(items.topic_id)));
		const quiet = this.#db
			.select()
			.from(topics)
			.where(
				and(
					eq(topics.state, "proposed"),
					sql`${topics.active_at} < ${NOW} - ${QUIET_DAYS * DAY_MS}`,
					notInArray(topics.id, waiting),
				),
			)
			.all();
		for (const { id } of quiet)
			this.#db.update(topics).set({ state: "idea", card_home: null, card_ref: null }).where(eq(topics.id, id)).run();
		return quiet;
	}

	/** It is not proposed again. */
	refuseIdea(id: number): Topic | undefined {
		return this.#db
			.update(topics)
			.set({ state: "refused" })
			.where(and(eq(topics.id, id), isIdea))
			.returning()
			.get();
	}

	setTopicCard(id: number, home: string, ref: string): void {
		this.#db.update(topics).set({ card_home: home, card_ref: ref }).where(eq(topics.id, id)).run();
	}

	setTopicHome(id: number, home: string | null): void {
		const thread = this.#db.select({ id: topics.thread_id }).from(topics).where(eq(topics.id, id));
		this.#db.update(threads).set({ home }).where(eq(threads.id, thread)).run();
	}

	changeTopic(id: number, change: { title?: string; about?: string }): Topic | undefined {
		return this.#db
			.update(topics)
			.set({
				active_at: NOW,
				...(change.title ? { title: nul(change.title) } : {}),
				...(change.about === undefined ? {} : { about: nul(change.about) }),
			})
			.where(eq(topics.id, id))
			.returning()
			.get();
	}

	/** Nothing is filed under it any more. What still waits in it goes back to the main conversation. */
	closeTopic(id: number): Item[] {
		const waiting = this.openRequests(id);
		for (const item of waiting) this.moveItem(item.id, null);
		this.#db
			.update(topics)
			.set({ state: "closed" })
			.where(and(eq(topics.id, id), isChannel))
			.run();
		this.#db.delete(topicRefs).where(eq(topicRefs.topic_id, id)).run();
		this.#db.update(places).set({ topic_id: null }).where(eq(places.topic_id, id)).run();
		return waiting;
	}

	reopenTopic(id: number): void {
		this.#db
			.update(topics)
			.set({ state: "open", active_at: NOW })
			.where(and(eq(topics.id, id), eq(topics.state, "closed")))
			.run();
	}

	/** The matter that most of these belong to. A channel goes before an idea. */
	topicOfRefs(refs: string[]): number | undefined {
		const best = this.#db
			.select({ topic_id: topicRefs.topic_id })
			.from(topicRefs)
			.innerJoin(topics, eq(topics.id, topicRefs.topic_id))
			.where(inArray(topicRefs.ref, refs))
			.groupBy(topicRefs.topic_id)
			.orderBy(desc(isNotNull(topics.thread_id)), desc(count()))
			.limit(1)
			.get();
		return best?.topic_id;
	}

	/** What names or continues this matter goes to `topicId` from now on; null: to the main conversation. */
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
		const inTopic = topicId === undefined ? undefined : itemsIn(topicId);
		return this.#items(isOpen, isRequest, inTopic).orderBy(items.created_at, items.id).all();
	}

	/** Open requests, and notes that the owner must file. */
	waiting(): Item[] {
		return this.#items(isOpen, or(isRequest, isUnsure)).orderBy(items.created_at, items.id).all();
	}

	/** What was settled or only noted. */
	recent(topicId: number, limit: number): Item[] {
		return this.#items(itemsIn(topicId), or(not(isOpen), and(eq(items.kind, "note"), not(isUnsure))))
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

	/**
	 * The latest requests of a thread that are over, however long ago. The first message of a thread is often read before
	 * there is one, so a request that began with it counts too.
	 */
	closedIn({ key, account, channel, thread_ts }: Place, limit = 10): Item[] {
		if (!thread_ts) return [];
		const began = and(eq(items.account, account), eq(items.channel, channel), eq(items.message_ts, thread_ts));
		return this.#items(not(isOpen), isRequest, or(eq(items.place_key, key), began))
			.orderBy(desc(items.closed_at), desc(items.id))
			.limit(limit)
			.all();
	}

	unshown(): Item[] {
		return this.#items(isOpen, isNull(items.card_ref)).orderBy(items.id).all();
	}

	hasRequests(topicId: number): boolean {
		return this.#items(eq(items.topic_id, topicId)).limit(1).get() !== undefined;
	}

	/** Whether messages in this channel came from this conversation. */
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

	/** The owner answered and will still do it. It stays, as what they mean to do and not as a question left open. */
	promise(id: number, remindAt: Date | null): Item | undefined {
		return this.#change(id, { promised: true, waits_on: "owner", remind_at: remindAt, reminders: 0 });
	}

	/** They did it. Gets a new card, so that the owner hears of it. */
	handBack(id: number, remindAt: Date | null): Item | undefined {
		return this.#change(id, {
			waits_on: "owner",
			promised: false,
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

	/**
	 * null: to the main conversation. A card there stays where it is and becomes the copy of the one in the channel, and
	 * the other way round. A card in a channel that it leaves is forgotten; the caller changes what it says.
	 */
	moveItem(id: number, topicId: number | null): Item | undefined {
		const old = this.item(id);
		if (!old) return undefined;
		const [from, to] = [this.isInChannel(old.topic_id), this.isInChannel(topicId)];
		const moved = this.#change(id, { topic_id: topicId, candidates: [] });
		if (!moved || (!from && !to)) return moved;
		if (!from) return this.#toChannel(moved);
		const copy = to ? undefined : this.copies.take(`item:${id}`);
		return this.#change(id, { card_home: copy?.home ?? null, card_ref: copy?.ref ?? null });
	}

	#toChannel({ id, card_home, card_ref }: Item): Item | undefined {
		if (card_home && card_ref) this.copies.set(`item:${id}`, { home: card_home, ref: card_ref });
		return this.#change(id, { card_home: null, card_ref: null });
	}

	/** False for what the main conversation shows. */
	isInChannel(topicId: number | null): boolean {
		return topicId !== null && this.topic(topicId)?.thread_id != null;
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

	// What others said

	/** False when it is known from there already. */
	addHeard(fact: NewHeard): boolean {
		const content = nul(fact.content);
		if (this.heardIn(fact.place_key, 200).some((known) => known.toLowerCase() === content.toLowerCase())) return false;
		this.#db
			.insert(heard)
			.values({ ...fact, content, aliases: nul(fact.aliases) })
			.run();
		return true;
	}

	/** The latest facts from one place, oldest first. */
	heardIn(placeKey: string, limit = 10): string[] {
		const rows = this.#db
			.select({ content: heard.content })
			.from(heard)
			.where(eq(heard.place_key, placeKey))
			.orderBy(desc(heard.id))
			.limit(limit)
			.all();
		return rows.map((r) => r.content).reverse();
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
