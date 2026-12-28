import { createModels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { Accounts } from "./accounts/accounts.ts";
import { assistantFor, Channels } from "./accounts/channels.ts";
import { CodeHosts } from "./accounts/code-hosts.ts";
import { Following } from "./accounts/following.ts";
import { Box } from "./box/box.ts";
import { codeTools } from "./box/code.ts";
import { Scripts, scriptTools } from "./box/scripts.ts";
import type { Managed } from "./channels/manage.ts";
import * as config from "./config.ts";
import { Desk } from "./desk/desk.ts";
import { DeskStore } from "./desk/desk-store.ts";
import { asker } from "./engine/ask.ts";
import { Engine } from "./engine/engine.ts";
import { say } from "./i18n/say.ts";
import { errorKind, log } from "./log.ts";
import { Memory } from "./memory/memory.ts";
import { Noted } from "./memory/noted.ts";
import { Search, searchTool } from "./memory/search.ts";
import { type Database, openAccounts } from "./open.ts";
import { persona } from "./persona.ts";
import type { ChannelPart } from "./plugin.ts";
import { Probes } from "./schedules/probe.ts";
import { Scheduler, Schedules, scheduleTool } from "./schedules/schedules.ts";
import { putInBox, Skills, skillTool } from "./skills.ts";
import { type Purpose, Spending } from "./spending.ts";
import type { Store } from "./store.ts";

/** The conversation where everything comes together. Chosen once, so that its history stays in one place. */
const MAIN = "main_thread";

export interface App {
	engine: Engine;
	store: Store;
	accounts: Accounts;
	desk: Desk;
	/** What the owner can look at and change on the web. */
	managed: Managed;
	/** The conversation for everything that has no channel: events, scheduled reports, alerts, and talk. */
	mainThread(): Promise<string>;
	/** Calls `listener` when an account was opened, closed or changed; returns a function that ends it. */
	onAccounts(listener: () => void): () => void;
	start(): Promise<void>;
	close(): Promise<void>;
}

/** `terminal`: a channel that belongs to no account. The accounts' own channels then receive nothing. */
export async function createApp({ db, store, unlock }: Database, terminal?: ChannelPart): Promise<App> {
	const models = createModels({ identity: { userAgent: "short", attribution: null } });
	models.setProvider(anthropicProvider());
	const model = models.getModel("anthropic", config.modelId);
	if (!model) throw new Error(say().config.model(config.modelId));
	const apiKey = config.anthropicKey();

	const listeners = new Set<() => void>();
	const { accounts, accountStore } = await openAccounts(db, {
		assistant: (id) => assistantFor(id, () => ({ engine, desk, channels, mainThread })),
		changed: () => {
			for (const listener of listeners) listener();
		},
	});
	const channels = new Channels(() => [
		...(terminal ? [["terminal", terminal] as const] : []),
		...accounts.having("channel"),
	]);
	const code = new CodeHosts(() => accounts.having("code"));
	const inbox = (id: string) => accounts.having("inbox").find(([account]) => account === id)?.[1];

	const memory = new Memory(db);
	const noted = new Noted(memory, store, channels);
	const search = new Search(db);
	const schedules = new Schedules(db);
	const deskStore = new DeskStore(db);
	const spending = new Spending(db);
	const askFor = (purpose: Purpose) => asker(models, model, apiKey, (answer) => spending.add(purpose, answer));

	/** Whether the account that shows a conversation is still there, open or not. */
	const isKept = async (home: string) => (await accountStore.get(home.split(":")[0]!)) !== undefined;
	const findMain = async (): Promise<string> => {
		const { home } = channels;
		if (terminal) return engine.threadAt(home!);
		let id = await store.setting<string>(MAIN);
		if (!id) {
			id = await store.createThread(null);
			await store.setSetting(MAIN, id);
		}
		// The chat app that was connected first shows it, until its account is removed.
		const shownAt = home && (await store.thread(id))?.home;
		if (home && shownAt !== home && !(shownAt && (await isKept(shownAt)))) await store.setHome(id, home);
		return id;
	};
	let finding: Promise<string> | undefined;
	/** One at a time, so that there is never a second one. */
	const mainThread = (): Promise<string> => {
		finding ??= findMain().finally(() => {
			finding = undefined;
		});
		return finding;
	};
	const notify = async (text: string) => engine.notify(await mainThread(), text);

	const desk: Desk = new Desk({
		store,
		desk: deskStore,
		accounts: accountStore,
		board: channels,
		search,
		inbox,
		async followed() {
			const on = new Set((await accountStore.all()).filter((r) => r.following).map((r) => r.id));
			return accounts
				.having("inbox")
				.map(([id]) => id)
				.filter((id) => on.has(id));
		},
		code,
		classify: askFor("requests"),
		mainThread,
		forget: async (note) => (await memory.forget(note)) !== undefined,
		notify: (thread, text) => engine.notify(thread, text),
	});
	const box = new Box();
	const skills = new Skills(config.skillsPath);
	const scripts = new Scripts(db);
	const scriptsInBox = scriptTools(scripts, box, (name) => putInBox(skills, box, name));
	const codeInBox = codeTools(db, box, (repo) => code.for(repo));
	const catalog = () => [...accounts.tools(), ...scriptsInBox, ...(code.any ? codeInBox : [])];
	const probes = new Probes({ schedules, catalog, ask: askFor("check"), notify });
	const deskTools = desk.tools();
	const always = [
		searchTool(search, (item) => desk.link(item)),
		...memory.tools(),
		scheduleTool(schedules, probes),
		...deskTools.always,
	];
	const readSkill = skillTool(skills);
	const reads = () => accounts.having("inbox").length > 0;
	const engine: Engine = new Engine({
		store,
		channel: channels,
		mainHome: async () => (await store.thread(await mainThread()))?.home ?? null,
		model,
		streamFn: (m, context, options) => models.streamSimple(m, context, { ...options, apiKey }),
		persona: () =>
			persona({ guides: accounts.guides(), requests: reads(), code: code.any, skills: skills.list().skills }),
		coreTools: () => [
			...always,
			...(reads() ? deskTools.reads : []),
			...(skills.list().skills.length > 0 ? [readSkill] : []),
		],
		catalog,
		notes: () => memory.forConversation(),
		spent: (purpose, answer) => spending.add(purpose, answer),
		channels: () => desk.list(),
		brief: (thread, text) =>
			desk.brief(thread, text).catch((error) => {
				log("desk.brief_failed", { error: errorKind(error) });
				return "";
			}),
		warning: desk.warning.bind(desk),
	});

	const following = new Following({ store: accountStore, open: () => accounts.open(), desk, notify });
	const scheduler = new Scheduler(schedules, async (key, s) => {
		if (s.check_tool) return probes.run(s);
		const thread = await mainThread();
		// Told by code: the list is worded by others and has no place in a prompt.
		const open = s.with_requests ? await desk.openList() : "";
		if (open) await engine.notify(thread, say().schedules.waiting(open));
		if (s.asks) await engine.receive(thread, key, s.text, "schedule");
		else await engine.notify(thread, `⏰ ${s.text}`);
	});
	const timers: NodeJS.Timeout[] = [];
	return {
		engine,
		store,
		accounts,
		desk,
		managed: {
			store,
			schedules,
			memory,
			search,
			link: (source) => desk.link(source),
			habits: deskStore,
			scripts,
			skills,
			spending,
			accounts,
			accountStore,
			model: model.name,
		},
		mainThread,
		onAccounts(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		async start() {
			await accounts.start();
			await engine.recover();
			if (!terminal) accounts.run();
			const every = (ms: number, name: string, work: () => Promise<void>) =>
				timers.push(setInterval(() => work().catch((e) => log(`${name}.failed`, { error: errorKind(e) })), ms));
			every(60_000, "sweep", () => engine.sweep());
			every(15_000, "accounts", () => accounts.tick());
			scheduler.start();
			following.start();
		},
		async close() {
			for (const timer of timers) clearInterval(timer);
			await Promise.all([scheduler.stop(), following.stop()]);
			desk.stop();
			await Promise.race([desk.idle(), new Promise((resolve) => setTimeout(resolve, 20_000).unref())]);
			await engine.close(20_000);
			await noted.idle();
			await accounts.close();
			unlock();
		},
	};
}
