import { randomUUID } from "node:crypto";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { and, asc, desc, eq, inArray, isNull, like, lt, not, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "./db.ts";
import { approvals, cleanJson, inbox, messages, NOW, nul, settings, threads } from "./schema.ts";
import type { Origin } from "./tools.ts";

export type Thread = typeof threads.$inferSelect;
export type InboxItem = Pick<typeof inbox.$inferSelect, "id" | "origin" | "text" | "created_at">;
export type Approval = typeof approvals.$inferSelect;
export type ApprovalState = Approval["state"];
export interface ThreadSummary {
	id: string;
	home: string | null;
	title: string | null;
	/** The channel it is. */
	topic: number | null;
	lastAt: Date | null;
	pending: number;
}
export interface HistoryItem {
	id: number;
	role: "user" | "assistant";
	/** user: who wrote it. assistant: "notice" when no model wrote it. */
	origin: string | null;
	at: Date;
	text: string;
	tools: string[];
	failed: boolean;
}
export interface Undelivered {
	id: number;
	thread_id: string;
	payload: AgentMessage;
}

/** A message with how it came in: the sender's own words and id, when there is a sender. */
export interface Said {
	id: number;
	payload: AgentMessage;
	origin: string | null;
	at: Date;
	text: string | null;
	source_key: string | null;
}

/** Messages that began a piece of work, as opposed to answers and texts of the app. */
const received = or(inArray(messages.origin, ["owner", "schedule"]), like(messages.origin, "event:%"));
const notSummary = or(isNull(messages.origin), not(eq(messages.origin, "summary")));
const isQueued = eq(inbox.state, "queued");
/** In the order they were made, also within a millisecond. */
const oldestFirst = [asc(approvals.created_at), sql`${approvals}.rowid`] as const;

export class Store {
	readonly db: Db;
	constructor(db: Db) {
		this.db = db;
	}

	/** The conversation shown at `home`, created on first use. */
	async threadAt(home: string): Promise<string> {
		await this.db.insert(threads).values({ id: randomUUID(), home }).onConflictDoNothing({ target: threads.home });
		const [thread] = await this.db.select({ id: threads.id }).from(threads).where(eq(threads.home, home));
		return thread!.id;
	}

	/** A conversation that no chat app shows. */
	async createThread(title: string | null): Promise<string> {
		const id = randomUUID();
		await this.db.insert(threads).values({ id, title });
		return id;
	}

	/** The conversation with this id, which an app of the owner chose; created on first use. */
	async openThread(id: string): Promise<void> {
		await this.db.insert(threads).values({ id }).onConflictDoNothing();
	}

	/** The owner has seen what is there. */
	async markSeen(threadId: string): Promise<void> {
		await this.db.update(threads).set({ seen_at: NOW }).where(eq(threads.id, threadId));
	}

	/** What a conversation is about: its title, or how the owner began it. */
	async subject(threadId: string): Promise<string> {
		const [first] = await this.db
			.select({ text: inbox.text })
			.from(inbox)
			.where(and(eq(inbox.thread_id, threadId), eq(inbox.origin, "owner")))
			.orderBy(inbox.id)
			.limit(1);
		return (await this.thread(threadId))?.title ?? first?.text ?? "";
	}

	/** Shows a conversation at `home` from now on, in place of any other. */
	async setHome(threadId: string, home: string): Promise<void> {
		this.db.transaction((tx) => {
			tx.update(threads).set({ home: null }).where(eq(threads.home, home)).run();
			tx.update(threads).set({ home }).where(eq(threads.id, threadId)).run();
		});
	}

	/** Which of these messages were received before. */
	async received(sourceKeys: string[]): Promise<Set<string>> {
		const rows = await this.db
			.select({ key: inbox.source_key })
			.from(inbox)
			.where(inArray(inbox.source_key, sourceKeys));
		return new Set(rows.map((r) => r.key));
	}

	/** False when this message was already received. */
	async enqueue(threadId: string, sourceKey: string, text: string, origin: Origin): Promise<boolean> {
		const { changes } = await this.db
			.insert(inbox)
			.values({ thread_id: threadId, source_key: sourceKey, text: nul(text), origin })
			.onConflictDoNothing({ target: inbox.source_key });
		if (changes === 1 && origin === "owner") await this.markSeen(threadId);
		return changes === 1;
	}

	queued(threadId: string): Promise<InboxItem[]> {
		return this.db
			.select({ id: inbox.id, origin: inbox.origin, text: inbox.text, created_at: inbox.created_at })
			.from(inbox)
			.where(and(eq(inbox.thread_id, threadId), isQueued))
			.orderBy(inbox.id);
	}

	async thread(threadId: string): Promise<Thread | undefined> {
		return (await this.db.select().from(threads).where(eq(threads.id, threadId)))[0];
	}

	async context(threadId: string): Promise<AgentMessage[]> {
		const rows = await this.db
			.select({ payload: messages.payload })
			.from(messages)
			.innerJoin(threads, and(eq(threads.id, messages.thread_id), eq(threads.epoch, messages.epoch)))
			.where(eq(messages.thread_id, threadId))
			.orderBy(messages.id);
		return rows.map((r) => r.payload);
	}

	/** Adds to the current epoch. With inboxId, that inbox item becomes done in the same transaction. */
	async append(
		threadId: string,
		message: AgentMessage,
		options: { inboxId?: number; deliver?: boolean } = {},
	): Promise<number> {
		return this.db.transaction((tx) => {
			if (options.inboxId !== undefined) {
				tx.update(inbox).set({ state: "done" }).where(eq(inbox.id, options.inboxId)).run();
				tx.update(threads).set({ halted: false }).where(eq(threads.id, threadId)).run();
			}
			return this.#insert(tx, threadId, message, options);
		});
	}

	#insert(
		db: Db,
		threadId: string,
		message: AgentMessage,
		{ inboxId, deliver, origin }: { inboxId?: number; deliver?: boolean; origin?: string } = {},
	): number {
		return db
			.insert(messages)
			.values({
				thread_id: threadId,
				epoch: sql`(select epoch from threads where id = ${threadId})`,
				payload: message,
				delivery: deliver ? "pending" : null,
				inbox_id: inboxId ?? null,
				origin: inboxId === undefined ? (origin ?? null) : sql`(select origin from inbox where id = ${inboxId})`,
			})
			.returning({ id: messages.id })
			.get().id;
	}

	/** Shows text that no model wrote. It is outside the model's history; the next message carries it along. */
	async addNotice(threadId: string, text: string): Promise<number> {
		const [row] = await this.db
			.insert(messages)
			.values({
				thread_id: threadId,
				epoch: -1,
				payload: { role: "assistant", content: [{ type: "text", text }], timestamp: Date.now() } as AgentMessage,
				delivery: sql`(select case when home is not null then 'pending' end from threads where id = ${threadId})`,
				origin: "notice",
			})
			.returning({ id: messages.id });
		return row!.id;
	}

	/** What a conversation ends with, when no model and nobody else wrote it. */
	async lastNotice(threadId: string): Promise<string | undefined> {
		const [last] = await this.db
			.select({ origin: messages.origin, text: sql<string>`payload->'content'->0->>'text'` })
			.from(messages)
			.where(eq(messages.thread_id, threadId))
			.orderBy(desc(messages.id))
			.limit(1);
		return last?.origin === "notice" ? last.text : undefined;
	}

	/** Notices shown since the model last saw a message. */
	async unseenNotices(threadId: string): Promise<string[]> {
		const last = this.db
			.select({ id: sql`coalesce(max(${messages.id}), 0)` })
			.from(messages)
			.where(and(eq(messages.thread_id, threadId), received));
		const rows = await this.db
			.select({ text: sql<string>`payload->'content'->0->>'text'` })
			.from(messages)
			.where(and(eq(messages.thread_id, threadId), eq(messages.origin, "notice"), sql`${messages.id} > (${last})`))
			.orderBy(desc(messages.id))
			.limit(10);
		return rows.map((r) => r.text).reverse();
	}

	/** Where the message that the current work answers came from. */
	async lastOrigin(threadId: string): Promise<Origin> {
		const [last] = await this.db
			.select({ origin: messages.origin })
			.from(messages)
			.where(and(eq(messages.thread_id, threadId), received))
			.orderBy(desc(messages.id))
			.limit(1);
		return (last?.origin as Origin | undefined) ?? "owner";
	}

	/** The sender's id of the message that was worked on last. */
	async lastKey(threadId: string): Promise<string | undefined> {
		const [last] = await this.db
			.select({ key: inbox.source_key })
			.from(messages)
			.innerJoin(inbox, eq(inbox.id, messages.inbox_id))
			.where(and(eq(messages.thread_id, threadId), received))
			.orderBy(desc(messages.id))
			.limit(1);
		return last?.key;
	}

	/** Starts a new epoch holding only `kept`; the thread then waits for the next message. */
	async newEpoch(threadId: string, kept: AgentMessage[]): Promise<void> {
		this.db.transaction((tx) => {
			tx.update(threads)
				.set({ epoch: sql`${threads.epoch} + 1`, halted: true })
				.where(eq(threads.id, threadId))
				.run();
			for (const message of kept) this.#insert(tx, threadId, message, { origin: "summary" });
		});
	}

	async markDelivered(messageId: number): Promise<void> {
		await this.db.update(messages).set({ delivery: "sent" }).where(eq(messages.id, messageId));
	}

	undelivered(threadId: string): Promise<Undelivered[]> {
		return this.db
			.select({ id: messages.id, thread_id: messages.thread_id, payload: messages.payload })
			.from(messages)
			.where(and(eq(messages.delivery, "pending"), eq(messages.thread_id, threadId)))
			.orderBy(messages.id);
	}

	async halt(threadId: string): Promise<void> {
		await this.db.update(threads).set({ halted: true }).where(eq(threads.id, threadId));
	}

	/** Stop: none of the owner's queued messages or open cards survive. Those of services and schedules do. */
	async cancelAll(threadId: string): Promise<Approval[]> {
		return this.db.transaction((tx) => {
			tx.update(threads).set({ halted: true }).where(eq(threads.id, threadId)).run();
			tx.update(inbox)
				.set({ state: "cancelled" })
				.where(and(eq(inbox.thread_id, threadId), isQueued, eq(inbox.origin, "owner")))
				.run();
			return tx
				.update(approvals)
				.set({ state: "cancelled", decided_at: NOW })
				.where(and(eq(approvals.thread_id, threadId), eq(approvals.kind, "write"), eq(approvals.state, "pending")))
				.returning()
				.all();
		});
	}

	async setResumes(threadId: string, resumes: number): Promise<void> {
		await this.db.update(threads).set({ resumes }).where(eq(threads.id, threadId));
	}

	async createApproval(
		a: Pick<Approval, "thread_id" | "kind" | "tool_call_id" | "tool" | "args" | "preview">,
	): Promise<Approval> {
		return (await this.db.insert(approvals).values(a).returning())[0]!;
	}

	openApprovals(threadId: string): Promise<Approval[]> {
		return this.db
			.select()
			.from(approvals)
			.where(and(eq(approvals.thread_id, threadId), eq(approvals.kind, "write"), not(approvals.settled)))
			.orderBy(...oldestFirst);
	}

	async approval(id: string): Promise<Approval | undefined> {
		return (await this.db.select().from(approvals).where(eq(approvals.id, id)))[0];
	}

	async setCardRef(id: string, ref: string): Promise<void> {
		await this.db.update(approvals).set({ card_ref: ref }).where(eq(approvals.id, id));
	}

	/** Moves an approval only if it is still in `from`; the loser of a race gets undefined. */
	async transition(id: string, from: ApprovalState, to: ApprovalState): Promise<Approval | undefined> {
		const [moved] = await this.db
			.update(approvals)
			.set({ state: to, decided_at: sql`coalesce(${approvals.decided_at}, ${NOW})` })
			.where(and(eq(approvals.id, id), eq(approvals.state, from)))
			.returning();
		return moved;
	}

	/** Records the tool result and closes the approval together, so a call never gets two results. */
	async settle(approval: Approval, state: ApprovalState, result: ToolResultMessage): Promise<number | undefined> {
		return this.db.transaction((tx) => {
			const { changes } = tx
				.update(approvals)
				.set({ state, settled: true, decided_at: sql`coalesce(${approvals.decided_at}, ${NOW})` })
				.where(and(eq(approvals.id, approval.id), not(approvals.settled)))
				.run();
			return changes === 1 ? this.#insert(tx, approval.thread_id, result) : undefined;
		});
	}

	/** Closes a confirmation; undefined when it was already closed. The call it belongs to carries on by itself. */
	async closeConfirm(id: string, state: "approved" | "denied" | "cancelled"): Promise<Approval | undefined> {
		const [closed] = await this.db
			.update(approvals)
			.set({ state, settled: true, decided_at: NOW })
			.where(and(eq(approvals.id, id), eq(approvals.kind, "confirm"), eq(approvals.state, "pending")))
			.returning();
		return closed;
	}

	/** Confirmations whose process is gone, so nothing can use an answer any more. */
	openConfirms(): Promise<Approval[]> {
		return this.db
			.select()
			.from(approvals)
			.where(and(eq(approvals.kind, "confirm"), not(approvals.settled)));
	}

	/** Threads that may hold work after a restart. `interrupted`: a run was cut off, not merely waiting for an answer. */
	async unfinishedThreads(): Promise<{ id: string; interrupted: boolean; resumes: number }[]> {
		const rows = this.db.all<{ id: string; interrupted: number; resumes: number }>(sql`
			select id, resumes, interrupted from (
				select t.id, t.resumes,
					exists (select 1 from inbox where thread_id = t.id and state = 'queued')
					or exists (select 1 from approvals where thread_id = t.id and kind = 'write' and not settled)
					or exists (select 1 from messages where thread_id = t.id and delivery = 'pending') as waiting,
				not t.halted
					and not exists (select 1 from approvals where thread_id = t.id and state = 'pending')
					and coalesce((
						select payload->>'role' <> 'assistant' or payload->>'stopReason' = 'toolUse'
						from messages where thread_id = t.id and epoch = t.epoch order by messages.id desc limit 1), false) as interrupted
				from threads t) as s
			where waiting or interrupted`);
		return rows.map((r) => ({ ...r, interrupted: r.interrupted === 1 }));
	}

	/** Threads with something to show, or with messages that waited behind an open card. */
	async waitingThreads(): Promise<string[]> {
		const rows = this.db.all<{ thread_id: string }>(sql`
			select thread_id from messages where delivery = 'pending'
			union select a.thread_id from approvals a join threads t on t.id = a.thread_id
				where kind = 'write' and state = 'pending' and card_ref is null and t.home is not null
			union select thread_id from inbox where state = 'queued' and created_at < ${NOW} - 60000`);
		return rows.map((r) => r.thread_id);
	}

	/** For a screen: newest first, titled by its channel or the first message when it has no title. */
	async listThreads(limit: number): Promise<ThreadSummary[]> {
		type Row = Omit<ThreadSummary, "lastAt"> & { last_at: number | null };
		const rows = this.db.all<Row>(sql`
			select t.id, t.home, p.id as topic,
				(select created_at from messages where thread_id = t.id order by id desc limit 1) as last_at,
				coalesce(p.title, t.title, (select substr(text, 1, 80) from inbox where thread_id = t.id and origin = 'owner' order by id limit 1)) as title,
				(select count(*) from approvals where thread_id = t.id and state = 'pending') as pending
			from threads t left join topics p on p.thread_id = t.id
			order by coalesce(last_at, t.created_at) desc limit ${limit}`);
		return rows.map(({ last_at, ...t }) => ({ ...t, lastAt: last_at === null ? null : new Date(last_at) }));
	}

	#said(...where: (SQL | undefined)[]) {
		return this.db
			.select({
				...{ id: messages.id, payload: messages.payload, origin: messages.origin, at: messages.created_at },
				...{ text: inbox.text, source_key: inbox.source_key },
			})
			.from(messages)
			.leftJoin(inbox, eq(inbox.id, messages.inbox_id))
			.where(and(...where));
	}

	async said(messageId: number): Promise<Said | undefined> {
		return (await this.#said(eq(messages.id, messageId)))[0];
	}

	/** The latest of a conversation, oldest first, with tool results. */
	async transcript(threadId: string, limit: number): Promise<Said[]> {
		const rows = await this.#said(eq(messages.thread_id, threadId), notSummary).orderBy(desc(messages.id)).limit(limit);
		return rows.reverse();
	}

	/** What was said, newest first, across compactions. Text is as it was received, without what was added for the model. */
	async history(threadId: string, before: number, limit: number): Promise<HistoryItem[]> {
		const spoken = sql`${messages.payload}->>'role' in ('user', 'assistant')`;
		const rows = await this.#said(eq(messages.thread_id, threadId), lt(messages.id, before), spoken, notSummary)
			.orderBy(desc(messages.id))
			.limit(limit);
		return rows.map(({ id, payload, origin, at, text }) => {
			const { role, stopReason, ...message } = payload as AgentMessage & { stopReason?: string };
			const { content: said } = message as { content: string | { type: string; text?: string; name?: string }[] };
			const content = typeof said === "string" ? [{ type: "text", text: said, name: undefined }] : said;
			return {
				id,
				role: role as HistoryItem["role"],
				origin,
				at,
				text: text ?? content.flatMap((c) => (c.type === "text" ? [c.text ?? ""] : [])).join("\n"),
				tools: content.flatMap((c) => (c.type === "toolCall" ? [c.name ?? ""] : [])),
				failed: stopReason === "error" || stopReason === "aborted",
			};
		});
	}

	pendingApprovals(threadId?: string): Promise<Approval[]> {
		return this.db
			.select()
			.from(approvals)
			.where(and(eq(approvals.state, "pending"), threadId ? eq(approvals.thread_id, threadId) : undefined))
			.orderBy(...oldestFirst);
	}

	/** The latest that no longer wait, newest first; without `threadId` those of every conversation. */
	answeredApprovals(threadId: string | undefined, limit: number): Promise<Approval[]> {
		return this.db
			.select()
			.from(approvals)
			.where(and(not(eq(approvals.state, "pending")), threadId ? eq(approvals.thread_id, threadId) : undefined))
			.orderBy(desc(approvals.created_at), sql`${approvals}.rowid desc`)
			.limit(limit);
	}

	async setting<T>(key: string): Promise<T | undefined> {
		const [row] = await this.db.select({ value: settings.value }).from(settings).where(eq(settings.key, key));
		return row?.value as T | undefined;
	}

	async setSetting(key: string, value: unknown): Promise<void> {
		await this.db
			.insert(settings)
			// Written as JSON, so that null is a value too.
			.values({ key, value: sql`${cleanJson(value)}` })
			.onConflictDoUpdate({ target: settings.key, set: { value: sql`excluded.value` } });
	}
}
