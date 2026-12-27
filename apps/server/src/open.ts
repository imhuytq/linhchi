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

/** Opens the database at its newest version. `alone`: for the app itself, which must be the only one. */
export async function openStore({ alone = false } = {}): Promise<Database> {
	const db: Connection = connect(config.databasePath);
	const unlock = alone ? lockSingleInstance(db) : () => {};
	migrate(db, alone);
	return { db, store: new Store(db), unlock, close: async () => void db.$client.close() };
}

/** The same, with the owner's profile in force. Ends the program when there is none, as nothing can be worded then. */
export async function openDatabase(options?: { alone: boolean }): Promise<Database> {
	const database = await openStore(options);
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
