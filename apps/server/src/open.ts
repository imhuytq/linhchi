import type pg from "pg";
import { AccountStore } from "./accounts/account-store.ts";
import { Accounts, type AccountsOptions } from "./accounts/accounts.ts";
import { Vault } from "./accounts/vault.ts";
import * as config from "./config.ts";
import { createPool, lockSingleInstance, migrate } from "./db.ts";
import type { Assistant } from "./plugin.ts";
import { loadPlugins } from "./plugins/index.ts";
import { loadProfile } from "./profile.ts";
import { useRefs } from "./refs.ts";
import { Store } from "./store.ts";

export interface Database {
	pool: pg.Pool;
	store: Store;
	unlock(): void;
}

/** Opens the database at its newest version. `onLost`: for the app itself, which must be the only one. */
export async function openPool(onLost?: () => void): Promise<Database> {
	const pool = createPool(config.databaseUrl);
	await pool.query("SELECT 1").catch((error) => {
		if (error.code !== "ECONNREFUSED") throw error;
		console.error("The database is not running. Start it: npm run db\nDatabase chưa chạy. Bật lên: npm run db");
		process.exit(1);
	});
	const unlock = onLost ? await lockSingleInstance(pool, onLost) : () => {};
	await migrate(pool, onLost !== undefined);
	return { pool, store: new Store(pool), unlock };
}

/** The same, with the owner's profile in force. Ends the program when there is none, as nothing can be worded then. */
export async function openDatabase(onLost?: () => void): Promise<Database> {
	const db = await openPool(onLost);
	if (!(await loadProfile(db.store))) {
		console.error("There is no profile yet. Run: npm run setup\nChưa có hồ sơ. Chạy: npm run setup");
		process.exit(1);
	}
	return db;
}

/** For commands, which nobody talks to through a channel. */
const nobody = new Proxy({} as Assistant, {
	get: () => () => {
		throw new Error("Only the running app can do this");
	},
});

/** The owner's accounts, still closed. */
export async function openAccounts(
	pool: pg.Pool,
	options: Partial<Pick<AccountsOptions, "assistant" | "changed">> = {},
): Promise<{ accounts: Accounts; accountStore: AccountStore }> {
	const plugins = await loadPlugins();
	useRefs(plugins);
	const accountStore = new AccountStore(pool);
	const vault = new Vault(config.secretsPath);
	const accounts = new Accounts({ store: accountStore, vault, plugins, assistant: () => nobody, ...options });
	return { accounts, accountStore };
}
