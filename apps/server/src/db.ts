import { join } from "node:path";
import { DrizzleQueryError } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle, type NodePgDatabase, type NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import { migrate as applyMigrations } from "drizzle-orm/node-postgres/migrator";
import { type PgDatabase, PgPreparedQuery } from "drizzle-orm/pg-core";
import pg from "pg";
import { say } from "./i18n/say.ts";

/** The database, or a transaction in it. */
export type Db = PgDatabase<NodePgQueryResultHKT, Record<string, never>>;
export type Connection = NodePgDatabase & { $client: pg.Pool };

// Drizzle puts the values of a failed query into the message of its error, and those are what people wrote. The error of
// Postgres itself says what went wrong without them, and has a code.
const prepared = PgPreparedQuery.prototype as unknown as { queryWithCache(...args: unknown[]): Promise<unknown> };
const run = prepared.queryWithCache;
prepared.queryWithCache = async function (...args) {
	try {
		return await run.apply(this, args);
	} catch (error) {
		throw error instanceof DrizzleQueryError && error.cause ? error.cause : error;
	}
};

export function connect(connectionString: string): Connection {
	const pool = new pg.Pool({ connectionString, max: 8 });
	pool.on("error", () => {}); // an idle connection dropped; the next query opens another
	return drizzle({ client: pool });
}

const migrationsFolder = join(import.meta.dirname, "../migrations");
/** Held by the running app. */
const APP = 727002;
const MIGRATION = 727001;

/** `alone`: this process holds the lock of the running app. Without it, a running app would lose its footing. */
export async function migrate({ $client: pool }: Connection, alone = false): Promise<void> {
	const client = await pool.connect();
	try {
		await client.query("select pg_advisory_lock($1)", [MIGRATION]);
		if (!alone && (await isBehind(client))) {
			const { rows } = await client.query("select pg_try_advisory_lock($1) as ok", [APP]);
			if (!rows[0].ok) throw new Error(say().config.busy);
		}
		await applyMigrations(drizzle({ client }), { migrationsFolder });
	} finally {
		client.release(true); // with the connection, its locks end
	}
}

async function isBehind(client: pg.PoolClient): Promise<boolean> {
	const newest = readMigrationFiles({ migrationsFolder }).at(-1)!.folderMillis;
	const { rows } = await client.query("select to_regclass('drizzle.__drizzle_migrations') is not null as any");
	if (!rows[0].any) return true;
	const last = await client.query("select max(created_at)::float8 as at from drizzle.__drizzle_migrations");
	return (last.rows[0].at ?? 0) < newest;
}

/** Runs are ordered in memory, so only one process may drive the database. Held until the connection ends. */
export async function lockSingleInstance({ $client: pool }: Connection, onLost: () => void): Promise<() => void> {
	const client = await pool.connect();
	const { rows } = await client.query("select pg_try_advisory_lock($1) as ok", [APP]);
	if (!rows[0].ok) {
		client.release();
		throw new Error(say().config.busy);
	}
	let released = false;
	client.on("error", () => {
		if (!released) onLost();
	});
	return () => {
		released = true;
		client.release(true);
	};
}
