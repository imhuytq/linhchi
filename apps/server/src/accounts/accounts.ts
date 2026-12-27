import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import {
	type Account,
	API,
	type Assistant,
	inWords,
	type Parts,
	type Plugin,
	type Settings,
	type SignIn,
	SignInRequired,
} from "../plugin.ts";
import { type CatalogTool, previewCall } from "../tools.ts";
import { ACCOUNT_ID, type AccountRow, type AccountStore, type ToolChoice } from "./account-store.ts";
import { readFields } from "./fields.ts";
import { McpService } from "./mcp.ts";
import { type OpenSignIn, signIn, TokenSource } from "./oauth.ts";
import type { OAuthApp, Vault } from "./vault.ts";

const MINUTE = 60_000;
const MAX_PAUSE = 10 * MINUTE;

/**
 * off: by the owner's choice. setup: a key is missing. sign_in: never signed in, or the service wants it again.
 * down: tried again by itself. newer: stored by a newer version of the plugin. unknown: there is no such plugin.
 */
export type AccountState = "off" | "setup" | "sign_in" | "connecting" | "ready" | "down" | "newer" | "unknown";

interface Entry {
	row: AccountRow;
	plugin: Plugin | undefined;
	/** Why it is not open. */
	closed: Exclude<AccountState, "ready" | "connecting"> | undefined;
	parts: Parts;
	services: McpService[];
	abort: AbortController;
	openedAt: number;
	failures: number;
	retryAt: number;
	/** The channel is receiving. */
	receiving: boolean;
}
/** An account that is open. */
export interface OpenAccount {
	id: string;
	row: AccountRow;
	plugin: Plugin;
	parts: Parts;
	services: readonly McpService[];
}

/** What the owner asked for cannot be done; the text says why. */
export class NotPossible extends Error {}

/** null: as the plugin says. */
const merged = (old: Record<string, ToolChoice>, change: Record<string, ToolChoice | null>) =>
	Object.fromEntries(Object.entries({ ...old, ...change }).filter((e): e is [string, ToolChoice] => e[1] !== null));

export interface AccountsOptions {
	store: AccountStore;
	vault: Vault;
	plugins: readonly Plugin[];
	assistant: (account: string) => Assistant;
	/** An account opened, closed or changed its state. */
	changed?: () => void;
}

export const needsSignIn = ({ signIn: how }: Plugin, settings: Settings): boolean =>
	how !== undefined && (how.needed?.(settings) ?? true);
export const suffixOf = (id: string) => ACCOUNT_ID.exec(id)?.[2] ?? "";
/** gmail for the account google, gmail_work for google-work. */
export const nameFor = (id: string) => (base: string) => (suffixOf(id) ? `${base}_${suffixOf(id)}` : base);

/**
 * Opens the owner's accounts and keeps them open. Each has a life of its own: it can be added, changed or removed while
 * the others go on, and one that fails is tried again without disturbing them.
 */
export class Accounts {
	readonly #o: AccountsOptions;
	readonly #plugins: Map<string, Plugin>;
	readonly #entries = new Map<string, Entry>();
	/** One change at a time for each account. */
	readonly #queues = new Map<string, Promise<unknown>>();
	readonly #signIns = new Map<string, OpenSignIn>();
	/** Why the last sign-in did not work. */
	readonly #refused = new Map<string, string>();
	#running = false;
	#stopped = false;

	constructor(options: AccountsOptions) {
		this.#o = options;
		this.#plugins = new Map(options.plugins.filter((p) => p.api === API).map((p) => [p.id, p]));
	}

	get plugins(): Plugin[] {
		return [...this.#plugins.values()];
	}

	plugin(id: string): Plugin | undefined {
		return this.#plugins.get(id);
	}

	/** In the order in which they were added. */
	open(): OpenAccount[] {
		return [...this.#entries.values()]
			.filter((e) => !e.closed && e.plugin)
			.sort((a, b) => a.row.created_at.getTime() - b.row.created_at.getTime() || a.row.id.localeCompare(b.row.id))
			.map(({ row, plugin, parts, services }) => ({ id: row.id, row, plugin: plugin!, parts, services }));
	}

	/** One kind of part of every account that brings it. */
	having<K extends keyof Parts>(part: K): (readonly [account: string, part: NonNullable<Parts[K]>])[] {
		return this.open().flatMap((a) => {
			const found = a.parts[part];
			return found ? [[a.id, found as NonNullable<Parts[K]>] as const] : [];
		});
	}

	tools(): CatalogTool[] {
		return this.open().flatMap((a) => [...a.services.flatMap((s) => s.tools), ...(a.parts.tools ?? [])]);
	}

	/** What the model must know about the services, one text for each plugin in use. */
	guides(): string[] {
		const open = this.open();
		return this.plugins.flatMap((p) => {
			const accounts = open.filter((a) => a.plugin === p);
			const text =
				accounts.length > 0 &&
				p.guide?.(accounts.map(({ id, row }) => ({ id, title: row.title, settings: row.settings, name: nameFor(id) })));
			return text ? [text] : [];
		});
	}

	state(id: string): AccountState {
		const entry = this.#entries.get(id);
		if (!entry) return "off";
		if (entry.closed) return entry.closed;
		const states = entry.services.map((s) => s.state);
		return (["sign_in", "down", "connecting"] as const).find((s) => states.includes(s)) ?? "ready";
	}

	#serially<T>(id: string, work: () => Promise<T>): Promise<T> {
		const next = (this.#queues.get(id) ?? Promise.resolve()).then(work, work);
		const settled = next.catch(() => {});
		this.#queues.set(id, settled);
		void settled.then(() => {
			if (this.#queues.get(id) === settled) this.#queues.delete(id);
			this.#o.changed?.();
		});
		return next;
	}

	/** Opens everything, and waits until each account is connected or has failed. */
	async start(): Promise<void> {
		const rows = await this.#o.store.all();
		await Promise.all(rows.map((row) => this.#serially(row.id, () => this.#reopen(row.id))));
	}

	/** From now on channels receive. */
	run(): void {
		this.#running = true;
		for (const entry of this.#entries.values()) this.#receive(entry);
	}

	/** Tries again what failed, and takes up what another program changed. */
	async tick(now = Date.now()): Promise<void> {
		if (this.#stopped) return;
		const rows = await this.#o.store.all();
		const known = new Set(rows.map((r) => r.id));
		const gone = [...this.#entries.keys()].filter((id) => !known.has(id));
		const due = rows.filter((row) => {
			const entry = this.#entries.get(row.id);
			if (!entry || entry.row.updated_at.getTime() !== row.updated_at.getTime()) return true;
			return entry.closed === "down" ? entry.retryAt <= now : false;
		});
		const work = [...gone, ...due.map((r) => r.id)].map((id) => this.#serially(id, () => this.#reopen(id)));
		await Promise.allSettled([...work, ...[...this.#entries.values()].map((e) => this.#nurse(e))]);
	}

	/** Reconnects services, and looks whether the owner has signed in or put a key in place meanwhile. */
	async #nurse(entry: Entry): Promise<void> {
		const { id } = entry.row;
		const state = this.state(id);
		if (state === "setup" || state === "sign_in") {
			const signedIn = (await this.#o.vault.grantedAt(id)) > entry.openedAt;
			if (signedIn || (entry.closed && (await this.#ready(entry.row, entry.plugin!)) === undefined))
				return this.#serially(id, () => this.#reopen(id));
		}
		if (entry.closed) return;
		const waiting = entry.services.filter((s) => s.state !== "ready");
		await Promise.all(waiting.map((s) => this.#connect(s)));
		if (waiting.length > 0 && this.state(id) !== state) this.#o.changed?.();
	}

	async #connect(service: McpService): Promise<void> {
		await service.connect().catch((error) => {
			log("mcp.unavailable", { service: service.service.name, error: errorKind(error) });
		});
	}

	/** What the owner still has to do before it can be opened, or undefined. */
	async #ready(row: AccountRow, plugin: Plugin): Promise<"setup" | "sign_in" | undefined> {
		const { vault } = this.#o;
		for (const field of plugin.fields)
			if (field.type === "secret" && !field.optional && !(await vault.secret(row.id, field.key))) return "setup";
		if (!needsSignIn(plugin, row.settings)) return undefined;
		const grant = await vault.grant(row.id);
		if (!grant) return "sign_in";
		const wanted = plugin.signIn!.scope?.(row.settings).split(" ") ?? [];
		const granted = grant.scope?.split(" ");
		return granted && wanted.some((s) => !granted.includes(s)) ? "sign_in" : undefined;
	}

	/** Closes the account and opens it as it is stored now. Rejects only when the database cannot be asked. */
	async #reopen(id: string): Promise<void> {
		const old = this.#entries.get(id);
		if (old) await this.#close(old);
		this.#entries.delete(id);
		const row = this.#stopped ? undefined : await this.#o.store.get(id);
		if (!row) return;
		const plugin = this.#plugins.get(row.plugin);
		const entry: Entry = {
			row,
			plugin,
			closed: undefined,
			parts: {},
			services: [],
			abort: new AbortController(),
			openedAt: Date.now(),
			failures: old?.closed === "down" ? old.failures : 0,
			retryAt: 0,
			receiving: false,
		};
		try {
			entry.closed = await this.#open(entry);
		} catch (error) {
			await this.#close(entry);
			this.#failed(entry, error);
		}
		this.#entries.set(id, entry);
		if (!entry.closed) this.#receive(entry);
		log("account.opened", { account: id, state: this.state(id) });
	}

	async #open(entry: Entry): Promise<Entry["closed"]> {
		const { plugin } = entry;
		if (!plugin) return "unknown";
		if (!entry.row.enabled) return "off";
		if (entry.row.version > plugin.version) return "newer";
		if (entry.row.version < plugin.version) {
			const settings = plugin.migrate?.(entry.row.settings, entry.row.version) ?? entry.row.settings;
			entry.row = (await this.#o.store.change(entry.row.id, { settings, version: plugin.version })) ?? entry.row;
		}
		if (plugin.unusable?.()) {
			entry.retryAt = Date.now() + MAX_PAUSE;
			return "down";
		}
		const missing = await this.#ready(entry.row, plugin);
		if (missing) return missing;
		entry.parts = await plugin.open(await this.#account(entry, plugin));
		const { id, tools } = entry.row;
		for (const tool of entry.parts.tools ?? []) tool.account = id;
		entry.services = (entry.parts.services ?? []).map((s) => new McpService(s, id, tools));
		await Promise.all(entry.services.map((s) => this.#connect(s)));
		return undefined;
	}

	#failed(entry: Entry, error: unknown): void {
		const { id } = entry.row;
		entry.closed = error instanceof SignInRequired ? "sign_in" : "down";
		entry.parts = {};
		entry.services = [];
		entry.failures++;
		entry.retryAt = Date.now() + Math.min(MINUTE * 2 ** (entry.failures - 1), MAX_PAUSE);
		log("account.failed", { account: id, failures: entry.failures, error: errorKind(error) });
	}

	async #account(entry: Entry, plugin: Plugin): Promise<Account> {
		const { id, title, settings } = entry.row;
		const { vault } = this.#o;
		const secrets = new Map<string, string>();
		for (const { key, type } of plugin.fields)
			if (type === "secret") secrets.set(key, (await vault.secret(id, key)) ?? "");
		const source = plugin.signIn && new TokenSource(id, vault.grants(id));
		const tool = (name: string) =>
			[...entry.services.flatMap((s) => s.tools), ...(entry.parts.tools ?? [])].find((t) => t.name === name);
		return {
			id,
			title,
			settings,
			name: nameFor(id),
			secret: (key) => secrets.get(key) ?? "",
			fetch: (serverUrl) => {
				if (!source) throw new Error("This plugin has no sign-in");
				return source.fetchFor(serverUrl);
			},
			signal: entry.abort.signal,
			tool,
			async call(name, args) {
				const found = tool(name);
				if (!found) throw new Error("The service is not connected");
				await previewCall(found, args); // the same rules as for a call by the model
				const result = await found.execute(crypto.randomUUID(), args);
				log("account.acted", { tool: name, ok: !result.isError });
				return !result.isError;
			},
			assistant: this.#o.assistant(id),
		};
	}

	/** Lets the channel of an open account receive. When it breaks off, the account is opened again. */
	#receive(entry: Entry): void {
		const { channel } = entry.parts;
		if (!channel || !this.#running || entry.receiving || entry.closed) return;
		entry.receiving = true;
		channel.run().then(
			() => {},
			async (error) => {
				if (entry.abort.signal.aborted) return;
				await this.#serially(entry.row.id, async () => {
					if (this.#entries.get(entry.row.id) !== entry) return;
					await this.#close(entry);
					this.#failed(entry, error);
				}).catch(() => {});
			},
		);
	}

	async #close(entry: Entry): Promise<void> {
		entry.abort.abort();
		const quietly = (work: Promise<unknown> | undefined) => work?.catch(() => {});
		// Without an answer from the other side, closing must not take for ever.
		await Promise.race([
			Promise.all([
				quietly(entry.parts.inbox?.live?.stop()),
				quietly(entry.parts.close?.()),
				...entry.services.map((s) => quietly(s.close())),
			]),
			new Promise((resolve) => setTimeout(resolve, 5000).unref()),
		]);
	}

	async close(): Promise<void> {
		this.#stopped = true;
		for (const waiting of this.#signIns.values()) waiting.cancel();
		await Promise.all([...this.#entries.keys()].map((id) => this.#serially(id, () => this.#reopen(id))));
	}

	// What the owner changes. Everything here throws NotPossible with a text for them.

	async #row(id: string): Promise<{ row: AccountRow; plugin: Plugin }> {
		const row = await this.#o.store.get(id);
		if (!row) throw new NotPossible(say().accounts.none);
		const plugin = this.#plugins.get(row.plugin);
		if (!plugin) throw new NotPossible(say().accounts.states.unknown);
		return { row, plugin };
	}

	async secretsOf(id: string, plugin: Plugin): Promise<Set<string>> {
		const kept = await Promise.all(
			plugin.fields.map(
				async (f) => f.type === "secret" && (await this.#o.vault.secret(id, f.key)) !== undefined && f.key,
			),
		);
		return new Set(kept.filter((k): k is string => typeof k === "string"));
	}

	/** `name`: short, needed for every account of a plugin but one. */
	async add(pluginId: string, name: string, title: string, input: Record<string, unknown>): Promise<string> {
		const words = say().accounts;
		const plugin = this.#plugins.get(pluginId);
		if (!plugin) throw new NotPossible(words.states.unknown);
		const id = name ? `${pluginId}-${name}` : pluginId;
		if (!ACCOUNT_ID.test(id)) throw new NotPossible(words.name);
		if (await this.#o.store.get(id)) throw new NotPossible(name ? words.taken : words.nameNeeded);
		const read = readFields(plugin, input);
		if ("wrong" in read) throw new NotPossible(words.wrong(read.wrong));
		await this.#serially(id, async () => {
			await this.#o.vault.forget(id); // of an account that had this name before
			for (const [key, value] of Object.entries(read.secrets)) await this.#o.vault.setSecret(id, key, value);
			const row = await this.#o.store.add({
				id,
				plugin: pluginId,
				title: title.trim().slice(0, 60) || (name ? `${inWords(plugin.title)} (${name})` : inWords(plugin.title)),
				settings: read.settings,
				version: plugin.version,
			});
			if (!row) throw new NotPossible(words.taken);
			await this.#reopen(id);
		});
		return id;
	}

	/**
	 * Writes down an account without opening it, for setting things up from a file. One that is there gets the new
	 * settings. Its keys may be stored already.
	 */
	async declare(id: string, pluginId: string, title: string, input: Record<string, unknown>): Promise<void> {
		const plugin = this.#plugins.get(pluginId);
		if (!plugin) throw new NotPossible(say().accounts.states.unknown);
		if (ACCOUNT_ID.exec(id)?.[1] !== pluginId) throw new NotPossible(say().accounts.name);
		const old = await this.#o.store.get(id);
		// A missing key does not stand in the way: the account then says so itself.
		const secrets = new Set(plugin.fields.filter((f) => f.type === "secret").map((f) => f.key));
		const read = readFields(plugin, input, old?.settings, secrets);
		if ("wrong" in read) throw new NotPossible(say().accounts.wrong(read.wrong));
		for (const [key, value] of Object.entries(read.secrets)) await this.#o.vault.setSecret(id, key, value);
		const { settings } = read;
		const { version } = plugin;
		if (old) await this.#o.store.change(id, { settings, version, ...(title ? { title } : {}) });
		else await this.#o.store.add({ id, plugin: pluginId, title: title || inWords(plugin.title), settings, version });
	}

	async change(
		id: string,
		change: {
			title?: string;
			input?: Record<string, unknown>;
			enabled?: boolean;
			tools?: Record<string, ToolChoice | null>;
		},
	): Promise<void> {
		// Read in turn too: of two changes at once, neither may undo the other.
		await this.#serially(id, async () => {
			const { row, plugin } = await this.#row(id);
			let settings: Settings | undefined;
			if (change.input) {
				const read = readFields(plugin, change.input, row.settings, await this.secretsOf(id, plugin));
				if ("wrong" in read) throw new NotPossible(say().accounts.wrong(read.wrong));
				settings = read.settings;
				for (const [key, value] of Object.entries(read.secrets)) await this.#o.vault.setSecret(id, key, value);
			}
			const title = change.title?.trim().slice(0, 60);
			await this.#o.store.change(id, {
				...(title ? { title } : {}),
				...(settings ? { settings } : {}),
				...(change.enabled === undefined ? {} : { enabled: change.enabled }),
				...(change.tools ? { tools: merged(row.tools, change.tools) } : {}),
			});
			await this.#reopen(id);
		});
	}

	/** With its keys and sign-in. What it brought in stays. */
	async remove(id: string): Promise<void> {
		this.#signIns.get(id)?.cancel();
		this.#refused.delete(id);
		await this.#serially(id, async () => {
			if (!(await this.#o.store.remove(id))) throw new NotPossible(say().accounts.none);
			await this.#reopen(id);
			await this.#o.vault.forget(id);
		});
	}

	async setApp(pluginId: string, app: OAuthApp): Promise<void> {
		if (!this.#plugins.get(pluginId)?.signIn?.app) throw new NotPossible(say().accounts.noSignIn);
		await this.#o.vault.setApp(pluginId, app);
	}

	async hasApp(pluginId: string): Promise<boolean> {
		return (await this.#o.vault.app(pluginId)) !== undefined;
	}

	/** Why the last sign-in of an account did not work, for the owner. */
	signInProblem(id: string): string | undefined {
		return this.#refused.get(id);
	}

	/** Returns the address to open. `done` settles once the owner is back, with why not when it did not work. */
	async signIn(id: string): Promise<{ url: string; hint: string; done: Promise<void> }> {
		const { row, plugin } = await this.#row(id);
		const how = plugin.signIn;
		if (!how || !needsSignIn(plugin, row.settings)) throw new NotPossible(say().accounts.noSignIn);
		const app = how.app && (await this.#o.vault.app(plugin.id));
		if (how.app && !app) throw new NotPossible(say().accounts.appNeeded);
		const { authServer, callback } = how;
		const { host, port } = callback ?? { host: "127.0.0.1", port: 27895 };
		// Only one can wait at the same address.
		for (const waiting of this.#signIns.values()) waiting.cancel();
		const scope = how.scope?.(row.settings);
		const extraParams = how.params?.(row.settings);
		const waiting = await signIn({
			serverUrl: typeof how.serverUrl === "string" ? how.serverUrl : how.serverUrl(row.settings),
			host,
			port,
			...(app ? { client: { client_id: app.client_id, client_secret: app.client_secret } } : {}),
			...(scope ? { scope } : {}),
			...(extraParams ? { extraParams } : {}),
			...(authServer
				? {
						authServer: {
							url: authServer.issuer,
							metadata: {
								issuer: authServer.issuer,
								authorization_endpoint: authServer.authorize,
								token_endpoint: authServer.token,
								response_types_supported: ["code"],
								code_challenge_methods_supported: ["S256"],
								token_endpoint_auth_methods_supported: ["client_secret_post"],
							},
						},
					}
				: {}),
		});
		this.#signIns.set(id, waiting);
		const done = this.#finish(id, waiting, how, row.settings).finally(() => {
			if (this.#signIns.get(id) === waiting) this.#signIns.delete(id);
		});
		this.#refused.delete(id);
		done.catch((error) => {
			log("account.not_signed_in", { account: id, error: errorKind(error) });
			// Only our own texts are meant for the owner.
			const ours = error instanceof NotPossible || error?.constructor === Error;
			this.#refused.set(id, ours ? error.message : errorKind(error));
			this.#o.changed?.();
		});
		return { url: waiting.url, hint: how.hint?.(row.settings) ?? "", done };
	}

	async #finish(id: string, waiting: OpenSignIn, how: SignIn, settings: Settings): Promise<void> {
		const grant = await waiting.grant;
		if (!grant.refreshToken) throw new NotPossible(say().accounts.noRefresh);
		await how.check?.(
			(url, init) =>
				fetch(url, {
					signal: AbortSignal.timeout(20_000),
					...init,
					headers: { ...init?.headers, authorization: `Bearer ${grant.accessToken}` },
				}),
			settings,
			grant.scope ?? "",
		);
		await this.#serially(id, async () => {
			await this.#o.vault.grants(id).write(grant);
			await this.#reopen(id);
		});
	}

	/** The address that a browser on another machine ended up at. */
	answer(id: string, address: string): boolean {
		return this.#signIns.get(id)?.answer(address) ?? false;
	}
}
