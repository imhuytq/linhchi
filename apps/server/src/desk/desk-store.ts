import type pg from "pg";
import { type Queryable, tx } from "../db.ts";
import { say } from "../i18n/say.ts";
import type { Hit } from "../plugin.ts";
import type { ItemKind, RequestKind } from "./triage.ts";

export interface Topic {
	id: number;
	fixed: RequestKind | "habits" | null;
	title: string;
	about: string;
	home: string | null;
	closed: boolean;
	active_at: Date;
}
export interface OpenTopic extends Topic {
	/** How many requests wait in it. */
	open: number;
}
export interface Place {
	key: string;
	/** Whose inbox it is in. */
	account: string;
	channel: string;
	thread_ts: string | null;
	kind: Hit["kind"];
	topic_id: number | null;
	handled_ts: string;
	latest_ts: string;
	dirty_at: Date | null;
}
export interface Item {
	id: number;
	topic_id: number | null;
	kind: ItemKind;
	title: string;
	summary: string;
	ask: string;
	excerpt: string;
	asked_by: string;
	place_key: string;
	place_label: string;
	account: string;
	channel: string;
	thread_ts: string | null;
	message_ts: string;
	refs: string[];
	candidates: number[];
	urgent: boolean;
	state: "open" | "done" | "dropped";
	outcome: string | null;
	card_home: string | null;
	card_ref: string | null;
	remind_at: Date | null;
	reminders: number;
	created_at: Date;
	/** Who must act next: the owner, or the one who asked. */
	waits_on: "owner" | "them";
	/** Why the assistant thinks this is what was meant. */
	basis: string;
	unclear: boolean;
	ask_back: string;
	/** The pull request in one line; "" until it was looked up. */
	detail: string;
	/** Other names for it, for search. */
	aliases: string;
	/** An earlier request much like this one. */
	related: number | null;
}
export type NewItem = Omit<
	Item,
	"id" | "state" | "outcome" | "card_home" | "card_ref" | "reminders" | "waits_on" | "detail"
>;
export interface BotReview {
	id: number;
	item_id: number;
	ref: string;
	comment: string;
	state: "asking" | "waiting" | "done" | "failed";
	asked_at: Date;
}
export interface Draft {
	id: number;
	item_id: number;
	intro: string;
	text: string;
	after: "them" | "done";
	state: "shown" | "sending" | "sent" | "dropped" | "failed";
	card_home: string | null;
	card_ref: string | null;
	changed_at: Date;
}
export interface Habit {
	id: number;
	subject: string;
	rule: string;
	state: "proposed" | "active" | "off";
	card_home: string | null;
	card_ref: string | null;
}

/** The timestamp just before `ts`. */
const before = (ts: string) => {
	const micros = BigInt(ts.replace(".", "")) - 1n;
	return `${micros / 1_000_000n}.${String(micros % 1_000_000n).padStart(6, "0")}`;
};
const OPEN = "(select count(*)::int from items where topic_id = t.id and state = 'open' and kind <> 'note')";
const nul = (text: string) => text.replaceAll("\0", "");

/** Topics, requests and reading positions. Timestamps have one fixed width, so they compare as text. */
export class DeskStore {
	readonly #db: Queryable;
	constructor(db: Queryable) {
		this.#db = db;
	}

	/** All changes of `work`, or none. */
	atomically<T>(work: (store: DeskStore) => Promise<T>): Promise<T> {
		return tx(this.#db as pg.Pool, (db) => work(new DeskStore(db)));
	}

	async #rows<T>(sql: string, values: unknown[] = []): Promise<T[]> {
		return (await this.#db.query(sql, values)).rows;
	}

	// Topics

	async fixedTopic(kind: RequestKind | "habits"): Promise<Topic> {
		await this.#db.query("insert into topics (fixed, title) values ($1, $2) on conflict (fixed) do nothing", [
			kind,
			say().topics[kind],
		]);
		return (await this.#rows<Topic>("select * from topics where fixed = $1", [kind]))[0]!;
	}

	async topic(id: number): Promise<Topic | undefined> {
		return (await this.#rows<Topic>("select * from topics where id = $1", [id]))[0];
	}

	async topicAt(home: string): Promise<Topic | undefined> {
		return (await this.#rows<Topic>("select * from topics where home = $1", [home]))[0];
	}

	/** For a screen: what is going on, the latest first. */
	async openTopics(): Promise<OpenTopic[]> {
		return this.#rows(
			`select * from (select t.*, ${OPEN} as open from topics t where not closed and fixed is distinct from 'habits') s
			 where open > 0 or fixed is not null or active_at > now() - interval '45 days'
			 order by active_at desc, id desc limit 200`,
		);
	}

	async openTopic(id: number): Promise<OpenTopic | undefined> {
		return (await this.#rows<OpenTopic>(`select t.*, ${OPEN} as open from topics t where id = $1`, [id]))[0];
	}

	/** Pieces of work that a message may belong to, the latest first. */
	async workTopics(limit = 30): Promise<Topic[]> {
		return this.#rows(
			`select * from topics where fixed is null and not closed and active_at > now() - interval '45 days'
			 order by active_at desc, id desc limit $1`,
			[limit],
		);
	}

	/**
	 * Pieces of work left alone for long whose title is mostly found in `text`, best match first. Short words are left
	 * out: they are in everything.
	 */
	async forgottenTopics(text: string, known: number[], limit = 5): Promise<Topic[]> {
		return this.#rows(
			`select t.* from topics t,
				lateral (select array(select w from unnest(words(t.title)) w where length(w) > 2) as title) x,
				lateral (select count(*) as hits from unnest(x.title) w where w = any(words($1))) y
			 where t.fixed is null and not t.closed and not t.id = any($2)
				and y.hits >= 2 and y.hits * 2 >= cardinality(x.title)
			 order by y.hits::float / cardinality(x.title) desc, t.active_at desc limit $3`,
			[nul(text), known, limit],
		);
	}

	async createTopic(title: string, about: string): Promise<Topic> {
		const rows = await this.#rows<Topic>("insert into topics (title, about) values ($1, $2) returning *", [
			nul(title),
			nul(about),
		]);
		return rows[0]!;
	}

	async touchTopic(id: number, about: string): Promise<void> {
		await this.#db.query("update topics set active_at = now(), about = coalesce(nullif($2, ''), about) where id = $1", [
			id,
			nul(about),
		]);
	}

	async setTopicHome(id: number, home: string | null): Promise<void> {
		await this.#db.query("update topics set home = $2 where id = $1", [id, home]);
	}

	async renameTopic(home: string, title: string): Promise<void> {
		await this.#db.query("update topics set title = $2 where home = $1", [home, title]);
	}

	/** Nothing is filed under it any more. */
	async closeTopic(id: number): Promise<void> {
		await this.#db.query("update topics set closed = true where id = $1", [id]);
		await this.#db.query("delete from topic_refs where topic_id = $1", [id]);
		await this.#db.query("update places set topic_id = null where topic_id = $1", [id]);
	}

	async topicOfRefs(refs: string[]): Promise<number | undefined> {
		const rows = await this.#rows<{ topic_id: number }>(
			"select topic_id from topic_refs where ref = any($1) group by topic_id order by count(*) desc limit 1",
			[refs],
		);
		return rows[0]?.topic_id;
	}

	/** What names or continues this matter goes to `topicId` from now on; null: to no topic of its own. */
	async bind(refs: string[], placeKey: string | null, topicId: number | null): Promise<void> {
		if (topicId === null) await this.#db.query("delete from topic_refs where ref = any($1)", [refs]);
		else
			await this.#db.query(
				`insert into topic_refs (ref, topic_id) select unnest($1::text[]), $2
				 on conflict (ref) do update set topic_id = excluded.topic_id`,
				[refs, topicId],
			);
		if (placeKey)
			await this.#db.query("update places set topic_id = $2 where key = $1 and thread_ts is not null", [
				placeKey,
				topicId,
			]);
	}

	// Places

	async places(keys: string[]): Promise<Map<string, Place>> {
		const rows = await this.#rows<Place>("select * from places where key = any($1)", [keys]);
		return new Map(rows.map((p) => [p.key, p]));
	}

	/** Notes a new message. A place seen for the first time is new from this message on. */
	async markNew(
		place: Pick<Place, "key" | "account" | "channel" | "thread_ts" | "kind">,
		ts: string,
		now: Date,
	): Promise<void> {
		await this.#db.query(
			`insert into places (key, account, channel, thread_ts, kind, handled_ts, latest_ts, dirty_at)
			 values ($1, $2, $3, $4, $5, $6, $7, $8)
			 on conflict (key) do update set
				latest_ts = greatest(places.latest_ts, excluded.latest_ts),
				dirty_at = coalesce(places.dirty_at, excluded.dirty_at)
			 where excluded.latest_ts > places.handled_ts`,
			[place.key, place.account, place.channel, place.thread_ts, place.kind, before(ts), ts, now],
		);
	}

	/** Places with something new that has gone quiet, or has waited long enough. `soon`: keys that wait only `quiet.soon`. */
	async duePlaces(
		now: Date,
		quiet: { soon: number; dm: number; other: number },
		soon: string[],
		maxWaitMs: number,
	): Promise<Place[]> {
		return this.#rows(
			`select * from places where dirty_at is not null
				and (split_part(latest_ts, '.', 1)::bigint * 1000 <= $1::bigint
					- case when key = any($3) then $4::int when kind = 'dm' then $5::int else $6::int end or dirty_at <= $2)
			 order by latest_ts`,
			[now.getTime(), new Date(now.getTime() - maxWaitMs), soon, quiet.soon, quiet.dm, quiet.other],
		);
	}

	async markHandled(key: string, ts: string, now: Date): Promise<void> {
		await this.#db.query(
			`update places set handled_ts = greatest(handled_ts, $2),
				dirty_at = case when latest_ts > $2 then $3::timestamptz end where key = $1`,
			[key, ts, now],
		);
	}

	// Items

	async addItem(i: NewItem): Promise<Item> {
		const rows = await this.#rows<Item>(
			`insert into items (topic_id, kind, title, summary, ask, excerpt, asked_by, place_key, place_label, channel,
				thread_ts, message_ts, refs, candidates, urgent, remind_at, created_at, basis, unclear, ask_back, aliases, related, account)
			 values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23) returning *`,
			[
				i.topic_id,
				i.kind,
				nul(i.title),
				nul(i.summary),
				nul(i.ask),
				nul(i.excerpt),
				nul(i.asked_by),
				i.place_key,
				nul(i.place_label),
				i.channel,
				i.thread_ts,
				i.message_ts,
				i.refs,
				i.candidates,
				i.urgent,
				i.remind_at,
				i.created_at,
				nul(i.basis),
				i.unclear,
				nul(i.ask_back),
				nul(i.aliases),
				i.related,
				i.account,
			],
		);
		return rows[0]!;
	}

	async item(id: number): Promise<Item | undefined> {
		return (await this.#rows<Item>("select * from items where id = $1", [id]))[0];
	}

	async itemAt(home: string, ref: string): Promise<Item | undefined> {
		return (await this.#rows<Item>("select * from items where card_home = $1 and card_ref = $2", [home, ref]))[0];
	}

	/** Requests still waiting for the owner, oldest first. */
	async openRequests(topicId?: number): Promise<Item[]> {
		return this.#rows(
			`select * from items where state = 'open' and kind <> 'note' and ($1::bigint is null or topic_id = $1)
			 order by created_at, id`,
			[topicId ?? null],
		);
	}

	/** Open requests, and notes that the owner must file. */
	async waiting(): Promise<Item[]> {
		return this.#rows(
			"select * from items where state = 'open' and (kind <> 'note' or topic_id is null) order by created_at, id",
		);
	}

	async recent(topicId: number, limit: number): Promise<Item[]> {
		return this.#rows(
			"select * from items where topic_id = $1 and state <> 'open' order by created_at desc, id desc limit $2",
			[topicId, limit],
		);
	}

	async settledLately(): Promise<Item[]> {
		return this.#rows(
			`select * from items where state <> 'open' and kind <> 'note' and closed_at > now() - interval '24 hours'
			 order by closed_at desc limit 20`,
		);
	}

	async unshown(): Promise<Item[]> {
		return this.#rows("select * from items where state = 'open' and card_ref is null order by id");
	}

	/** Whether messages in this topic came from this conversation. */
	async cameFrom(topicId: number, account: string, channel: string): Promise<boolean> {
		const rows = await this.#rows("select from items where topic_id = $1 and account = $2 and channel = $3 limit 1", [
			topicId,
			account,
			channel,
		]);
		return rows.length > 0;
	}

	async setCard(id: number, home: string | null, ref: string | null): Promise<void> {
		await this.#db.query("update items set card_home = $2, card_ref = $3 where id = $1", [id, home, ref]);
	}

	/** News of a request that is still open. */
	async updateItem(
		id: number,
		news: { summary: string; ask: string; refs: string[]; basis: string; unclear: boolean; aliases: string },
	): Promise<Item | undefined> {
		const rows = await this.#rows<Item>(
			`update items set summary = coalesce(nullif($2, ''), summary), ask = coalesce(nullif($3, ''), ask),
				refs = array(select distinct unnest(refs || $4::text[])), basis = coalesce(nullif($5, ''), basis),
				unclear = unclear and $6, aliases = left(array_to_string(array(
					select distinct a from unnest(string_to_array(aliases || ', ' || $7, ', ')) a where a <> '' order by a), ', '), 1000), detail = case when $4::text[] <@ refs then detail else '' end
			 where id = $1 and state = 'open' returning *`,
			[id, nul(news.summary), nul(news.ask), news.refs, nul(news.basis), news.unclear, nul(news.aliases)],
		);
		return rows[0];
	}

	async setDetail(id: number, detail: string): Promise<void> {
		await this.#db.query("update items set detail = $2 where id = $1", [id, nul(detail)]);
	}

	/** The assistant was wrong about what is meant. */
	async forgetObject(id: number): Promise<Item | undefined> {
		const rows = await this.#rows<Item>(
			`update items set refs = '{}', basis = '', detail = '', unclear = true where id = $1 and state = 'open' returning *`,
			[id],
		);
		return rows[0];
	}

	/** The next step is up to the one who asked. */
	async waitOnThem(id: number): Promise<Item | undefined> {
		const rows = await this.#rows<Item>(
			"update items set waits_on = 'them', remind_at = null where id = $1 and state = 'open' returning *",
			[id],
		);
		return rows[0];
	}

	/** They did it. Gets a new card, so that the owner hears of it. */
	async handBack(id: number, remindAt: Date | null): Promise<Item | undefined> {
		const rows = await this.#rows<Item>(
			`update items set waits_on = 'owner', remind_at = $2, reminders = 0, card_home = null, card_ref = null
			 where id = $1 and state = 'open' returning *`,
			[id, remindAt],
		);
		return rows[0];
	}

	/** Undefined when it was closed already. */
	async closeItem(id: number, state: "done" | "dropped", outcome: string): Promise<Item | undefined> {
		const rows = await this.#rows<Item>(
			`update items set state = $2, outcome = $3, closed_at = now(), remind_at = null
			 where id = $1 and state = 'open' returning *`,
			[id, state, outcome],
		);
		return rows[0];
	}

	async moveItem(id: number, topicId: number): Promise<Item | undefined> {
		const rows = await this.#rows<Item>(
			`update items set topic_id = $2, candidates = '{}', card_home = null, card_ref = null
			 where id = $1 and state = 'open' returning *`,
			[id, topicId],
		);
		return rows[0];
	}

	async setReminder(id: number, at: Date | null, reminders: number): Promise<Item | undefined> {
		const rows = await this.#rows<Item>(
			"update items set remind_at = $2, reminders = $3 where id = $1 and state = 'open' returning *",
			[id, at, reminders],
		);
		return rows[0];
	}

	/** Requests to remind the owner of by `at`. */
	async dueItems(at: Date): Promise<Item[]> {
		return this.#rows(
			"select * from items where state = 'open' and kind <> 'note' and remind_at <= $1 order by created_at, id",
			[at],
		);
	}

	/** Open requests not looked at since `since`; reviews, which the owner does elsewhere, since `reviewsSince`. */
	async uncheckedItems(since: Date, reviewsSince: Date, limit: number): Promise<Item[]> {
		return this.#rows(
			`select * from items where state = 'open' and kind <> 'note'
				and checked_at < case when kind = 'review' and refs <> '{}' then $2::timestamptz else $1::timestamptz end
			 order by checked_at limit $3`,
			[since, reviewsSince, limit],
		);
	}

	async markChecked(id: number): Promise<void> {
		await this.#db.query("update items set checked_at = now() where id = $1", [id]);
	}

	// Reviews by bots

	/** Undefined while another one for the same pull request is open. */
	async startReview(itemId: number, ref: string, comment: string, at: Date): Promise<BotReview | undefined> {
		const rows = await this.#rows<BotReview>(
			`insert into bot_reviews (item_id, ref, comment, state, asked_at) values ($1, $2, $3, 'asking', $4)
			 on conflict do nothing returning *`,
			[itemId, ref, comment, at],
		);
		return rows[0];
	}

	async setReview(id: number, state: BotReview["state"]): Promise<void> {
		await this.#db.query("update bot_reviews set state = $2 where id = $1", [id, state]);
	}

	async openReviews(itemId?: number): Promise<BotReview[]> {
		return this.#rows(
			`select * from bot_reviews where state in ('asking', 'waiting') and ($1::bigint is null or item_id = $1)
			 order by id`,
			[itemId ?? null],
		);
	}

	async lastReview(itemId: number, ref: string): Promise<BotReview | undefined> {
		const rows = await this.#rows<BotReview>(
			"select * from bot_reviews where item_id = $1 and ref = $2 order by asked_at desc limit 1",
			[itemId, ref],
		);
		return rows[0];
	}

	// Messages for the owner to send

	async addDraft(itemId: number, intro: string, text: string, after: Draft["after"]): Promise<void> {
		await this.#db.query("insert into drafts (item_id, intro, text, after) values ($1, $2, $3, $4)", [
			itemId,
			nul(intro),
			nul(text),
			after,
		]);
	}

	async draft(id: number): Promise<Draft | undefined> {
		return (await this.#rows<Draft>("select * from drafts where id = $1", [id]))[0];
	}

	async draftAt(home: string, ref: string): Promise<Draft | undefined> {
		return (await this.#rows<Draft>("select * from drafts where card_home = $1 and card_ref = $2", [home, ref]))[0];
	}

	async shownDrafts(itemId: number): Promise<Draft[]> {
		return this.#rows("select * from drafts where item_id = $1 and state = 'shown' order by id", [itemId]);
	}

	async unshownDrafts(): Promise<Draft[]> {
		return this.#rows("select * from drafts where state = 'shown' and card_ref is null order by id");
	}

	async stuckDrafts(since: Date): Promise<Draft[]> {
		return this.#rows("select * from drafts where state = 'sending' and changed_at < $1", [since]);
	}

	async setDraftCard(id: number, home: string, ref: string): Promise<void> {
		await this.#db.query("update drafts set card_home = $2, card_ref = $3 where id = $1", [id, home, ref]);
	}

	/** Undefined when it was no longer in state `from`. `text`: what the owner made of it. */
	async moveDraft(id: number, from: Draft["state"], to: Draft["state"], text?: string): Promise<Draft | undefined> {
		const rows = await this.#rows<Draft>(
			`update drafts set state = $3, changed_at = now(), text = coalesce($4, text)
			 where id = $1 and state = $2 returning *`,
			[id, from, to, text === undefined ? null : nul(text)],
		);
		return rows[0];
	}

	// Habits

	async addHabit(subject: string, rule: string, state: Habit["state"]): Promise<Habit> {
		const rows = await this.#rows<Habit>("insert into habits (subject, rule, state) values ($1, $2, $3) returning *", [
			nul(subject),
			nul(rule),
			state,
		]);
		return rows[0]!;
	}

	async habit(id: number): Promise<Habit | undefined> {
		return (await this.#rows<Habit>("select * from habits where id = $1", [id]))[0];
	}

	async habits(): Promise<Habit[]> {
		return this.#rows("select * from habits order by id");
	}

	/** What the owner confirmed, for a prompt. */
	async habitLines(): Promise<string[]> {
		const rows = await this.#rows<{ line: string }>(
			`select case when subject = '' then rule else subject || ': ' || rule end as line
			 from habits where state = 'active' order by id desc limit 60`,
		);
		return rows.map((r) => r.line);
	}

	async setHabit(id: number, habit: Pick<Habit, "subject" | "rule" | "state">): Promise<Habit | undefined> {
		const rows = await this.#rows<Habit>(
			"update habits set subject = $2, rule = $3, state = $4 where id = $1 returning *",
			[id, nul(habit.subject), nul(habit.rule), habit.state],
		);
		return rows[0];
	}

	async setHabitCard(id: number, home: string, ref: string): Promise<void> {
		await this.#db.query("update habits set card_home = $2, card_ref = $3 where id = $1", [id, home, ref]);
	}

	async addCorrection(detail: string): Promise<void> {
		await this.#db.query("insert into corrections (detail) values ($1)", [nul(detail)]);
	}

	/** The latest corrections, for a prompt. */
	async corrections(limit = 10): Promise<string[]> {
		const rows = await this.#rows<{ detail: string }>("select detail from corrections order by id desc limit $1", [
			limit,
		]);
		return rows.map((r) => r.detail);
	}

	async unlearned(): Promise<{ id: number; detail: string }[]> {
		return this.#rows("select id, detail from corrections where not learned order by id limit 50");
	}

	async markLearned(ids: number[]): Promise<void> {
		await this.#db.query("update corrections set learned = true where id = any($1)", [ids]);
	}
}
