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
import { Search, searchTool } from "./memory/search.ts";
import { type Database, openAccounts } from "./open.ts";
import { persona } from "./persona.ts";
import type { ChannelPart } from "./plugin.ts";
import { Probes } from "./schedules/probe.ts";
import { Scheduler, Schedules, scheduleTool } from "./schedules/schedules.ts";
import { putInBox, Skills, skillTool } from "./skills.ts";
import { type Purpose, Spending } from "./spending.ts";
import type { Store } from "./store.ts";

/** The conversation that the owner chose for notices. */
const NOTICES = "notice_thread";
/** Where they go otherwise: the first channel, also while it is closed for a moment. */
const NOTICE_HOME = "notice_home";
/** And without any channel: a conversation that is only on the web. */
const NOTICES_ON_WEB = "notice_thread_web";

export interface App {
	engine: Engine;
	store: Store;
	accounts: Accounts;
	desk: Desk;
	/** What the owner can look at and change on the web. */
	managed: Managed;
	/** The one conversation for events, scheduled reports and alerts. */
	noticeThread(): Promise<string>;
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
		assistant: (id) =>
			assistantFor(
				id,
				() => engine,
				() => desk,
				(threadId) => store.setSetting(NOTICES, threadId),
			),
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
	const search = new Search(db);
	const schedules = new Schedules(db);
	const deskStore = new DeskStore(db);
	const spending = new Spending(db);
	const askFor = (purpose: Purpose) => asker(models, model, apiKey, (answer) => spending.add(purpose, answer));

	const noticeThread = async (): Promise<string> => {
		const chosen = await store.setting<string>(NOTICES);
		if (chosen) return chosen;
		const known = await store.setting<string>(NOTICE_HOME);
		const { home } = channels;
		if (home && home !== known && !terminal) await store.setSetting(NOTICE_HOME, home);
		// A channel that is only closed for a moment still gets them, later.
		const still = known && (await accountStore.get(known.split(":")[0]!))?.enabled ? known : undefined;
		const place = home ?? still;
		if (place) return engine.threadAt(place);
		const onWeb = await store.setting<string>(NOTICES_ON_WEB);
		if (onWeb) return onWeb;
		const made = await store.createThread(say().notices);
		await store.setSetting(NOTICES_ON_WEB, made);
		return made;
	};
	const notify = async (text: string) => engine.notify(await noticeThread(), text);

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
		notify,
	});
	const box = new Box();
	const skills = new Skills(config.skillsPath);
	const scripts = new Scripts(db);
	const scriptsInBox = scriptTools(scripts, box, (name) => putInBox(skills, box, name));
	const codeInBox = codeTools(db, box, (repo) => code.for(repo));
	const catalog = () => [...accounts.tools(), ...scriptsInBox, ...(code.any ? codeInBox : [])];
	const probes = new Probes({ schedules, catalog, ask: askFor("check"), notify });
	const always = [searchTool(search, (item) => desk.link(item)), ...memory.tools(), scheduleTool(schedules, probes)];
	const readSkill = skillTool(skills);
	const deskTools = desk.tools();
	const reads = () => accounts.having("inbox").length > 0;
	const engine: Engine = new Engine({
		store,
		channel: channels,
		model,
		streamFn: (m, context, options) => models.streamSimple(m, context, { ...options, apiKey }),
		persona: () =>
			persona({ guides: accounts.guides(), requests: reads(), code: code.any, skills: skills.list().skills }),
		coreTools: () => [
			...always,
			...(reads() ? deskTools : []),
			...(skills.list().skills.length > 0 ? [readSkill] : []),
		],
		catalog,
		notes: () => memory.forConversation(),
		spent: (purpose, answer) => spending.add(purpose, answer),
		brief: (thread) =>
			desk.brief(thread).catch((error) => {
				log("desk.brief_failed", { error: errorKind(error) });
				return "";
			}),
		warning: desk.warning.bind(desk),
	});

	const following = new Following({ store: accountStore, open: () => accounts.open(), desk, notify });
	const scheduler = new Scheduler(schedules, async (key, s) => {
		if (s.check_tool) return probes.run(s);
		const thread = await noticeThread();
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
			habits: deskStore,
			scripts,
			skills,
			spending,
			accounts,
			accountStore,
			model: model.name,
		},
		noticeThread,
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
			await accounts.close();
			unlock();
		},
	};
}
