import type pg from "pg";
import { type Queryable, tx } from "../db.ts";
import type { Settings } from "../plugin.ts";

/** What the owner decided for one tool. ask: approval each time. read: it only looks, so it may run by itself. */
export type ToolChoice = "off" | "ask" | "read";

export interface AccountRow {
	/** The plugin, and for every further account a short name: slack, slack-work. Never changes. */
	id: string;
	plugin: string;
	title: string;
	settings: Settings;
	/** Of the shape of the settings. */
	version: number;
	enabled: boolean;
	/** Its news is watched all the time. */
	following: boolean;
	/** By the service's own names of its tools. */
	tools: Record<string, ToolChoice>;
	created_at: Date;
	/** When anything changed that the open account depends on. */
	updated_at: Date;
}
export type AccountChange = Partial<Pick<AccountRow, "title" | "settings" | "version" | "enabled" | "tools">>;

/** Matches ids; the short name has no hyphen, so an id can be read in one way only. */
export const ACCOUNT_ID = /^([a-z][a-z0-9]{0,29})(?:-([a-z0-9]{1,20}))?$/;

/** The accounts of the owner, without their secrets. */
export class AccountStore {
	readonly #pool: pg.Pool;
	constructor(pool: pg.Pool) {
		this.#pool = pool;
	}

	async all(): Promise<AccountRow[]> {
		return (await this.#pool.query("select * from accounts order by created_at, id")).rows;
	}

	async get(id: string): Promise<AccountRow | undefined> {
		return (await this.#pool.query("select * from accounts where id = $1", [id])).rows[0];
	}

	/** Undefined when the id is taken. */
	async add(
		row: Pick<AccountRow, "id" | "plugin" | "title" | "settings" | "version">,
	): Promise<AccountRow | undefined> {
		const { rows } = await this.#pool.query(
			`insert into accounts (id, plugin, title, settings, version) values ($1, $2, $3, $4, $5)
			 on conflict (id) do nothing returning *`,
			[row.id, row.plugin, row.title, JSON.stringify(row.settings), row.version],
		);
		return rows[0];
	}

	async change(id: string, change: AccountChange): Promise<AccountRow | undefined> {
		const { title, settings, version, enabled, tools } = change;
		const { rows } = await this.#pool.query(
			`update accounts set title = coalesce($2, title), settings = coalesce($3, settings), version = coalesce($4, version),
				enabled = coalesce($5, enabled), tools = coalesce($6, tools), updated_at = clock_timestamp()
			 where id = $1 returning *`,
			[
				id,
				title ?? null,
				settings ? JSON.stringify(settings) : null,
				version ?? null,
				enabled ?? null,
				tools ? JSON.stringify(tools) : null,
			],
		);
		return rows[0];
	}

	async follow(id: string, on: boolean): Promise<boolean> {
		const { rowCount } = await this.#pool.query("update accounts set following = $2 where id = $1", [id, on]);
		return rowCount === 1;
	}

	/** Conversations that were shown there stay, without a place of their own. */
	async remove(id: string): Promise<boolean> {
		return tx(this.#pool, async (db) => {
			const { rowCount } = await db.query("delete from accounts where id = $1", [id]);
			if (rowCount === 0) return false;
			await db.query("delete from account_state where account = $1", [id]);
			await db.query("update threads set home = null where split_part(home, ':', 1) = $1", [id]);
			await db.query("update topics set home = null where split_part(home, ':', 1) = $1", [id]);
			for (const table of ["items", "drafts", "habits"])
				await db.query(
					`update ${table} set card_home = null, card_ref = null where split_part(card_home, ':', 1) = $1`,
					[id],
				);
			return true;
		});
	}

	// What the core remembers about an account, such as how far it has read

	async state<T>(id: string, key: string): Promise<T | undefined> {
		const { rows } = await this.#pool.query("select value from account_state where account = $1 and key = $2", [
			id,
			key,
		]);
		return rows[0]?.value;
	}

	async setState(id: string, key: string, value: unknown, db: Queryable = this.#pool): Promise<void> {
		await db.query(
			`insert into account_state (account, key, value) values ($1, $2, $3)
			 on conflict (account, key) do update set value = excluded.value`,
			[id, key, JSON.stringify(value)],
		);
	}
}
