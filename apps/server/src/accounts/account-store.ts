import { and, eq, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import type { Db } from "../db.ts";
import { accountState, accounts, cleanJson, copies, drafts, habits, items, NOW, threads, topics } from "../schema.ts";

/** What the owner decided for one tool. ask: approval each time. read: it only looks, so it may run by itself. */
export type ToolChoice = "off" | "ask" | "read";

export type AccountRow = typeof accounts.$inferSelect;
export type AccountChange = Partial<Pick<AccountRow, "title" | "settings" | "version" | "enabled" | "tools">>;

/** Matches ids; the short name has no hyphen, so an id can be read in one way only. */
export const ACCOUNT_ID = /^([a-z][a-z0-9]{0,29})(?:-([a-z0-9]{1,20}))?$/;

/** The accounts of the owner, without their secrets. */
export class AccountStore {
	readonly #db: Db;
	constructor(db: Db) {
		this.#db = db;
	}

	all(): Promise<AccountRow[]> {
		return this.#db.select().from(accounts).orderBy(accounts.created_at, sql`${accounts}.rowid`);
	}

	async get(id: string): Promise<AccountRow | undefined> {
		return (await this.#db.select().from(accounts).where(eq(accounts.id, id)))[0];
	}

	/** Undefined when the id is taken. */
	async add(
		row: Pick<AccountRow, "id" | "plugin" | "title" | "settings" | "version">,
	): Promise<AccountRow | undefined> {
		return (await this.#db.insert(accounts).values(row).onConflictDoNothing().returning())[0];
	}

	async change(id: string, change: AccountChange): Promise<AccountRow | undefined> {
		const [changed] = await this.#db
			.update(accounts)
			.set({ ...change, updated_at: NOW })
			.where(eq(accounts.id, id))
			.returning();
		return changed;
	}

	async follow(id: string, on: boolean): Promise<boolean> {
		return (await this.#db.update(accounts).set({ following: on }).where(eq(accounts.id, id))).changes === 1;
	}

	/** Conversations that were shown there stay, without a place of their own. */
	async remove(id: string): Promise<boolean> {
		return this.#db.transaction((tx) => {
			if (tx.delete(accounts).where(eq(accounts.id, id)).run().changes === 0) return false;
			tx.delete(accountState).where(eq(accountState.account, id)).run();
			const isThere = (home: SQLiteColumn) => sql`substr(${home}, 1, ${id.length + 1}) = ${`${id}:`}`;
			tx.update(threads).set({ home: null }).where(isThere(threads.home)).run();
			tx.delete(copies).where(isThere(copies.home)).run();
			for (const table of [items, drafts, habits, topics])
				tx.update(table).set({ card_home: null, card_ref: null }).where(isThere(table.card_home)).run();
			return true;
		});
	}

	// What the core remembers about an account, such as how far it has read

	async state<T>(id: string, key: string): Promise<T | undefined> {
		const [row] = await this.#db
			.select({ value: accountState.value })
			.from(accountState)
			.where(and(eq(accountState.account, id), eq(accountState.key, key)));
		return row?.value as T | undefined;
	}

	async setState(id: string, key: string, value: unknown): Promise<void> {
		await this.#db
			.insert(accountState)
			// Written as JSON, so that null is a value too.
			.values({ account: id, key, value: sql`${cleanJson(value)}` })
			.onConflictDoUpdate({ target: [accountState.account, accountState.key], set: { value: sql`excluded.value` } });
	}
}
