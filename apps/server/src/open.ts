import { AccountStore } from "./accounts/account-store.ts";
import { Accounts, type AccountsOptions } from "./accounts/accounts.ts";
import { Vault } from "./accounts/vault.ts";
import * as config from "./config.ts";
import { type Connection, connect, type Db, lockSingleInstance, migrate } from "./db.ts";
import type { Assistant } from "./plugin.ts";
import { loadPlugins } from "./plugins/index.ts";
import { loadProfile } from "./profile.ts";
import { useRefs } from "./refs.ts";
import { Store } from "./store.ts";

export interface Database {
	db: Db;
	store: Store;
	unlock(): void;
	close(): Promise<void>;
}

/** Opens the database at its newest version. `onLost`: for the app itself, which must be the only one. */
export async function openStore(onLost?: () => void): Promise<Database> {
	const db: Connection = connect(config.databaseUrl);
	await db.$client.query("select 1").catch((error) => {
		if (error.code !== "ECONNREFUSED") throw error;
		console.error("The database is not running. Start it: npm run db\nDatabase chưa chạy. Bật lên: npm run db");
		process.exit(1);
	});
	const unlock = onLost ? await lockSingleInstance(db, onLost) : () => {};
	await migrate(db, onLost !== undefined);
	return { db, store: new Store(db), unlock, close: () => db.$client.end() };
}

/** The same, with the owner's profile in force. Ends the program when there is none, as nothing can be worded then. */
export async function openDatabase(onLost?: () => void): Promise<Database> {
	const database = await openStore(onLost);
	if (!(await loadProfile(database.store))) {
		console.error("There is no profile yet. Run: npm run setup\nChưa có hồ sơ. Chạy: npm run setup");
		process.exit(1);
	}
	return database;
}

/** For commands, which nobody talks to through a channel. */
const nobody = new Proxy({} as Assistant, {
	get: () => () => {
		throw new Error("Only the running app can do this");
	},
});

/** The owner's accounts, still closed. */
export async function openAccounts(
	db: Db,
	options: Partial<Pick<AccountsOptions, "assistant" | "changed">> = {},
): Promise<{ accounts: Accounts; accountStore: AccountStore }> {
	const plugins = await loadPlugins();
	useRefs(plugins);
	const accountStore = new AccountStore(db);
	const vault = new Vault(config.secretsPath);
	const accounts = new Accounts({ store: accountStore, vault, plugins, assistant: () => nobody, ...options });
	return { accounts, accountStore };
}
