import { chmodSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import SQLite, { type Database, type RunResult } from "better-sqlite3";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import { migrate as applyMigrations } from "drizzle-orm/better-sqlite3/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import { say } from "./i18n/say.ts";

/**
 * The database, or a transaction in it. There is one connection, and it answers at once: the work of a transaction must
 * not wait for anything, or what others write meanwhile would become part of it. Drizzle refuses such work.
 */
export type Db = BaseSQLiteDatabase<"sync", RunResult, Record<string, never>>;
export type Connection = BetterSQLite3Database & { $client: Database };

/** Opens the file, which only this user can read. It is made when it is missing. */
export function connect(file: string): Connection {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	const client = new SQLite(file, { timeout: 5000 });
	chmodSync(file, 0o600); // the files that SQLite puts beside it follow
	// Commands can read while the app writes.
	client.pragma("journal_mode = WAL");
	// What is committed survives a power cut: an approved message must not be sent a second time after it.
	client.pragma("synchronous = FULL");
	client.pragma("foreign_keys = ON");
	return drizzle({ client });
}

const migrationsFolder = join(import.meta.dirname, "../migrations");

/** `alone`: this process holds the lock of the running app. Without it, a running app would lose its footing. */
export function migrate(db: Connection, alone = false): void {
	if (!isBehind(db)) return;
	const unlock = alone ? () => {} : lockSingleInstance(db);
	const { $client: client } = db;
	try {
		// Changing a column makes the table anew, which is only possible while nothing watches what points to it.
		client.pragma("foreign_keys = OFF");
		applyMigrations(db, { migrationsFolder });
		if ((client.pragma("foreign_key_check") as unknown[]).length > 0) throw new Error("A migration broke references");
	} finally {
		client.pragma("foreign_keys = ON");
		unlock();
	}
}

function isBehind({ $client: client }: Connection): boolean {
	const newest = readMigrationFiles({ migrationsFolder }).at(-1)!.folderMillis;
	const any = client.prepare("select 1 from sqlite_master where name = '__drizzle_migrations'").get();
	if (!any) return true;
	const last = client.prepare("select max(created_at) as at from __drizzle_migrations").get() as { at: number | null };
	return (last.at ?? 0) < newest;
}

/**
 * Runs are ordered in memory, so only one process may drive the database. The lock is one of SQLite on a file of its own
 * beside it: it ends with the process, however that ends.
 */
export function lockSingleInstance({ $client: client }: Connection): () => void {
	const lock = new SQLite(`${client.name}.lock`, { timeout: 0 });
	try {
		lock.exec("begin exclusive");
	} catch (error) {
		lock.close();
		if ((error as { code?: string }).code === "SQLITE_BUSY") throw new Error(say().config.busy);
		throw error;
	}
	return () => lock.close();
}
