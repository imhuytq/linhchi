import { randomUUID } from "node:crypto";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type pg from "pg";
import { type Queryable, tx } from "./db.ts";
import type { Origin } from "./tools.ts";

export interface Thread {
	id: string;
	/** Where answers and cards are shown; null when nothing shows them. */
	home: string | null;
	title: string | null;
	epoch: number;
	halted: boolean;
	resumes: number;
}
export interface InboxItem {
	id: number;
	origin: Origin;
	text: string;
	created_at: Date;
}
export type ApprovalState = "pending" | "approved" | "denied" | "executing" | "done" | "failed" | "cancelled";
export interface Approval {
	id: string;
	thread_id: string;
	/** write: runs a tool once approved. confirm: a question from a service whose call is still open. */
	kind: "write" | "confirm";
	tool_call_id: string;
	tool: string;
	args: Record<string, unknown>;
	preview: string;
	state: ApprovalState;
	card_ref: string | null;
	created_at: Date;
}
export interface ThreadSummary {
	id: string;
	home: string | null;
	title: string | null;
	/** The piece of work it is about. */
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

/** Postgres text cannot hold NUL, which tool output can contain. */
const json = (value: unknown) =>
	JSON.stringify(value, (_key, v) => (typeof v === "string" && v.includes("\0") ? v.replaceAll("\0", "") : v));

export class Store {
	readonly pool: pg.Pool;
	constructor(pool: pg.Pool) {
		this.pool = pool;
	}

	/** The conversation shown at `home`, created on first use. */
	async threadAt(home: string): Promise<string> {
		await this.pool.query("insert into threads (id, home) values ($1, $2) on conflict (home) do nothing", [
			randomUUID(),
			home,
		]);
		const { rows } = await this.pool.query("select id from threads where home = $1", [home]);
		return rows[0].id;
	}

	/** A conversation that no chat app shows. */
	async createThread(title: string | null): Promise<string> {
		const id = randomUUID();
		await this.pool.query("insert into threads (id, title) values ($1, $2)", [id, title]);
		return id;
	}

	/** False when this message was already received. */
	async enqueue(threadId: string, sourceKey: string, text: string, origin: Origin): Promise<boolean> {
		const { rowCount } = await this.pool.query(
			"insert into inbox (thread_id, source_key, text, origin) values ($1, $2, $3, $4) on conflict (source_key) do nothing",
			[threadId, sourceKey, text.replaceAll("\0", ""), origin],
		);
		return rowCount === 1;
	}

	async queued(threadId: string): Promise<InboxItem[]> {
		const { rows } = await this.pool.query(
			"select id, origin, text, created_at from inbox where thread_id = $1 and state = 'queued' order by id",
			[threadId],
		);
		return rows;
	}

	async thread(threadId: string): Promise<Thread | undefined> {
		const { rows } = await this.pool.query("select * from threads where id = $1", [threadId]);
		return rows[0];
	}

	async context(threadId: string): Promise<AgentMessage[]> {
		const { rows } = await this.pool.query(
			`select m.payload from messages m join threads t on t.id = m.thread_id and t.epoch = m.epoch
			 where m.thread_id = $1 order by m.id`,
			[threadId],
		);
		return rows.map((r) => r.payload);
	}

	/** Adds to the current epoch. With inboxId, that inbox item becomes done in the same transaction. */
	async append(
		threadId: string,
		message: AgentMessage,
		options: { inboxId?: number; deliver?: boolean } = {},
	): Promise<number> {
		return tx(this.pool, async (db) => {
			if (options.inboxId !== undefined) {
				await db.query("update inbox set state = 'done' where id = $1", [options.inboxId]);
				await db.query("update threads set halted = false where id = $1", [threadId]);
			}
			return this.#insert(db, threadId, message, options);
		});
	}

	async #insert(
		db: Queryable,
		threadId: string,
		message: AgentMessage,
		options: { inboxId?: number; deliver?: boolean; origin?: string } = {},
	): Promise<number> {
		const { rows } = await db.query(
			`insert into messages (thread_id, epoch, payload, delivery, inbox_id, origin)
			 select id, epoch, $2, $3, $4, coalesce($5, (select origin from inbox where id = $4)) from threads where id = $1
			 returning id`,
			[threadId, json(message), options.deliver ? "pending" : null, options.inboxId ?? null, options.origin ?? null],
		);
		return rows[0].id;
	}

	/** Shows text that no model wrote. It is outside the model's history; the next message carries it along. */
	async addNotice(threadId: string, text: string): Promise<number> {
		const { rows } = await this.pool.query(
			`insert into messages (thread_id, epoch, payload, delivery, origin)
			 select id, -1, $2, case when home is null then null else 'pending' end, 'notice' from threads where id = $1 returning id`,
			[threadId, json({ role: "assistant", content: [{ type: "text", text }], timestamp: Date.now() })],
		);
		return rows[0].id;
	}

	/** Notices shown since the model last saw a message. */
	async unseenNotices(threadId: string): Promise<string[]> {
		const { rows } = await this.pool.query(
			`select payload->'content'->0->>'text' as text from messages
			 where thread_id = $1 and origin = 'notice'
			   and id > coalesce((select max(id) from messages where thread_id = $1 and origin in ('owner', 'schedule', 'bank')), 0)
			 order by id desc limit 10`,
			[threadId],
		);
		return rows.map((r) => r.text).reverse();
	}

	/** Where the message that the current work answers came from. */
	async lastOrigin(threadId: string): Promise<Origin> {
		const { rows } = await this.pool.query(
			"select origin from messages where thread_id = $1 and origin in ('owner', 'schedule', 'bank') order by id desc limit 1",
			[threadId],
		);
		return rows[0]?.origin ?? "owner";
	}

	/** Starts a new epoch holding only `messages`; the thread then waits for the next message. */
	async newEpoch(threadId: string, messages: AgentMessage[]): Promise<void> {
		await tx(this.pool, async (db) => {
			await db.query("update threads set epoch = epoch + 1, halted = true where id = $1", [threadId]);
			for (const message of messages) await this.#insert(db, threadId, message, { origin: "summary" });
		});
	}

	async markDelivered(messageId: number): Promise<void> {
		await this.pool.query("update messages set delivery = 'sent' where id = $1", [messageId]);
	}

	async undelivered(threadId: string): Promise<Undelivered[]> {
		const { rows } = await this.pool.query(
			"select id, thread_id, payload from messages where delivery = 'pending' and thread_id = $1 order by id",
			[threadId],
		);
		return rows;
	}

	async halt(threadId: string): Promise<void> {
		await this.pool.query("update threads set halted = true where id = $1", [threadId]);
	}

	/** Stop: none of the owner's queued messages or open cards survive. Bank notifications and schedules do. */
	async cancelAll(threadId: string): Promise<Approval[]> {
		return tx(this.pool, async (db) => {
			await db.query("update threads set halted = true where id = $1", [threadId]);
			await db.query(
				"update inbox set state = 'cancelled' where thread_id = $1 and state = 'queued' and origin = 'owner'",
				[threadId],
			);
			const { rows } = await db.query(
				"update approvals set state = 'cancelled', decided_at = now() where thread_id = $1 and kind = 'write' and state = 'pending' returning *",
				[threadId],
			);
			return rows;
		});
	}

	async setResumes(threadId: string, resumes: number): Promise<void> {
		await this.pool.query("update threads set resumes = $2 where id = $1", [threadId, resumes]);
	}

	async createApproval(
		a: Pick<Approval, "thread_id" | "kind" | "tool_call_id" | "tool" | "args" | "preview">,
	): Promise<Approval> {
		const { rows } = await this.pool.query(
			`insert into approvals (thread_id, kind, tool_call_id, tool, args, preview)
			 values ($1, $2, $3, $4, $5, $6) returning *`,
			[a.thread_id, a.kind, a.tool_call_id, a.tool, json(a.args), a.preview],
		);
		return rows[0];
	}

	async openApprovals(threadId: string): Promise<Approval[]> {
		const { rows } = await this.pool.query(
			`select * from approvals where thread_id = $1 and kind = 'write' and not settled
			 order by created_at, id`,
			[threadId],
		);
		return rows;
	}

	async approval(id: string): Promise<Approval | undefined> {
		const { rows } = await this.pool.query("select * from approvals where id = $1", [id]);
		return rows[0];
	}

	async setCardRef(id: string, ref: string): Promise<void> {
		await this.pool.query("update approvals set card_ref = $2 where id = $1", [id, ref]);
	}

	/** Moves an approval only if it is still in `from`; the loser of a race gets undefined. */
	async transition(id: string, from: ApprovalState, to: ApprovalState): Promise<Approval | undefined> {
		const { rows } = await this.pool.query(
			`update approvals set state = $3, decided_at = coalesce(decided_at, now())
			 where id = $1 and state = $2 returning *`,
			[id, from, to],
		);
		return rows[0];
	}

	/** Records the tool result and closes the approval together, so a call never gets two results. */
	async settle(approval: Approval, state: ApprovalState, result: ToolResultMessage): Promise<void> {
		await tx(this.pool, async (db) => {
			const { rowCount } = await db.query(
				`update approvals set state = $2, settled = true, decided_at = coalesce(decided_at, now())
				 where id = $1 and not settled`,
				[approval.id, state],
			);
			if (rowCount === 1) await this.#insert(db, approval.thread_id, result);
		});
	}

	/** Closes a confirmation; undefined when it was already closed. The call it belongs to carries on by itself. */
	async closeConfirm(id: string, state: "approved" | "denied" | "cancelled"): Promise<Approval | undefined> {
		const { rows } = await this.pool.query(
			`update approvals set state = $2, settled = true, decided_at = now()
			 where id = $1 and kind = 'confirm' and state = 'pending' returning *`,
			[id, state],
		);
		return rows[0];
	}

	/** Confirmations whose process is gone, so nothing can use an answer any more. */
	async openConfirms(): Promise<Approval[]> {
		const { rows } = await this.pool.query("select * from approvals where kind = 'confirm' and not settled");
		return rows;
	}

	/** Threads that may hold work after a restart. `interrupted`: a run was cut off, not merely waiting for an answer. */
	async unfinishedThreads(): Promise<{ id: string; interrupted: boolean; resumes: number }[]> {
		const { rows } = await this.pool.query(
			`select * from (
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
			 where waiting or interrupted`,
		);
		return rows;
	}

	/** Threads with something to show, or with messages that waited behind an open card. */
	async waitingThreads(): Promise<string[]> {
		const { rows } = await this.pool.query(
			`select thread_id from messages where delivery = 'pending'
			 union select a.thread_id from approvals a join threads t on t.id = a.thread_id
			   where kind = 'write' and state = 'pending' and card_ref is null and t.home is not null
			 union select thread_id from inbox where state = 'queued' and created_at < now() - interval '1 minute'`,
		);
		return rows.map((r) => r.thread_id);
	}

	/** For a screen: newest first, titled by the piece of work or the first message when it has no title. */
	async listThreads(limit: number): Promise<ThreadSummary[]> {
		const { rows } = await this.pool.query(
			`select t.id, t.home, m.at as "lastAt", p.id as topic,
				coalesce(t.title, p.title, (select left(text, 80) from inbox where thread_id = t.id and origin = 'owner' order by id limit 1)) as title,
				(select count(*)::int from approvals where thread_id = t.id and state = 'pending') as pending
			 from threads t left join topics p on p.home = t.home
			 left join lateral (select created_at as at from messages where thread_id = t.id order by id desc limit 1) m on true
			 order by coalesce(m.at, t.created_at) desc limit $1`,
			[limit],
		);
		return rows;
	}

	/** What was said, newest first, across compactions. Text is as it was received, without what was added for the model. */
	async history(threadId: string, before: number, limit: number): Promise<HistoryItem[]> {
		const { rows } = await this.pool.query(
			`select m.id, m.payload, m.origin, m.created_at, i.text from messages m left join inbox i on i.id = m.inbox_id
			 where m.thread_id = $1 and m.id < $2 and m.payload->>'role' in ('user', 'assistant') and m.origin is distinct from 'summary'
			 order by m.id desc limit $3`,
			[threadId, before, limit],
		);
		return rows.map(({ id, payload, origin, created_at, text }) => {
			const content: { type: string; text?: string; name?: string }[] = Array.isArray(payload.content)
				? payload.content
				: [{ type: "text", text: payload.content }];
			return {
				id,
				role: payload.role,
				origin,
				at: created_at,
				text: text ?? content.flatMap((c) => (c.type === "text" ? [c.text ?? ""] : [])).join("\n"),
				tools: content.flatMap((c) => (c.type === "toolCall" ? [c.name ?? ""] : [])),
				failed: payload.stopReason === "error" || payload.stopReason === "aborted",
			};
		});
	}

	async pendingApprovals(): Promise<Approval[]> {
		const { rows } = await this.pool.query("select * from approvals where state = 'pending' order by created_at, id");
		return rows;
	}

	/** The sources that are followed all the time. */
	async watching(): Promise<Set<string>> {
		const { rows } = await this.pool.query("select name from watchers where enabled");
		return new Set(rows.map((r) => r.name));
	}

	async setWatching(name: string, enabled: boolean): Promise<void> {
		await this.pool.query(
			"insert into watchers values ($1, $2) on conflict (name) do update set enabled = excluded.enabled",
			[name, enabled],
		);
	}

	async setting<T>(key: string): Promise<T | undefined> {
		const { rows } = await this.pool.query("select value from settings where key = $1", [key]);
		return rows[0]?.value;
	}

	async setSetting(key: string, value: unknown): Promise<void> {
		await this.pool.query(
			"insert into settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value",
			[key, json(value)],
		);
	}
}
