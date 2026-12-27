import { randomUUID } from "node:crypto";
import { createModels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Box } from "./box/box.ts";
import { codeTools, GitHub } from "./box/code.ts";
import { Scripts, scriptTools } from "./box/scripts.ts";
import type { Board, Channel } from "./channel.ts";
import type { Managed } from "./channels/manage.ts";
import * as config from "./config.ts";
import { asker } from "./engine/ask.ts";
import { Engine } from "./engine/engine.ts";
import { say } from "./i18n/say.ts";
import { errorKind, log } from "./log.ts";
import { Memory } from "./memory/memory.ts";
import { Search, searchTool } from "./memory/search.ts";
import type { Database } from "./open.ts";
import { persona } from "./persona.ts";
import { me } from "./profile.ts";
import { Probes } from "./schedules/probe.ts";
import { Scheduler, Schedules, scheduleTool } from "./schedules/schedules.ts";
import { Watch, watchedAccounts } from "./schedules/watch.ts";
import { Watchers } from "./schedules/watchers.ts";
import { slackNames, slackPreview } from "./services/guards.ts";
import { McpService } from "./services/mcp.ts";
import { bearerFetch, fixedToken, GrantFile, TokenSource, type Tokens, vmToken } from "./services/oauth.ts";
import { allServices } from "./services/services.ts";
import { Desk } from "./slack/desk.ts";
import { DeskStore } from "./slack/desk-store.ts";
import { Pulls } from "./slack/pulls.ts";
import { Slack } from "./slack/slack.ts";
import { SlackLive } from "./slack/slack-live.ts";
import { type Purpose, Spending } from "./spending.ts";
import type { Store } from "./store.ts";
import { previewCall } from "./tools.ts";

const NOTICES = "notice_thread";

export interface App {
	engine: Engine;
	store: Store;
	/** Follows Slack; undefined without a board or a Slack key. */
	desk: Desk | undefined;
	/** What the owner can look at and change on the web. */
	managed: Managed;
	/** The one conversation for bank notifications, scheduled reports and alerts. */
	noticeThread(): Promise<string>;
	setNotices(threadId: string): Promise<void>;
	/** Starts the background work; call once the channel can show things. */
	start(): Promise<void>;
	close(): Promise<void>;
}

/** Services with a credential on this machine. Those of one account share its tokens. */
export async function openServices(): Promise<{ services: McpService[]; accounts: Map<string, TokenSource> }> {
	const accounts = new Map<string, TokenSource>();
	const machine = vmToken(me().cloud?.serviceAccount ?? "");
	const services: McpService[] = [];
	for (const service of allServices()) {
		const { connect } = service;
		if ("vm" in connect && !config.onVm) continue;
		if ("command" in connect) {
			const { command, args, env } = connect;
			// The child gets only the basic environment plus env, never this process's secrets.
			services.push(new McpService(service, () => new StdioClientTransport({ command, args, env, stderr: "ignore" })));
			continue;
		}
		let tokens: Tokens;
		let key: string | undefined;
		if ("vm" in connect) tokens = machine;
		else if ("key" in connect) {
			key = config.optionalSecret(connect.key);
			if (!key) continue;
			tokens = fixedToken(service.name, key);
		} else {
			let source = accounts.get(connect.account);
			if (!source) {
				const file = new GrantFile(config.paths.grants, connect.account);
				if (!(await file.read())) continue;
				source = new TokenSource(connect.account, file);
				accounts.set(connect.account, source);
			}
			tokens = (rejected) => source.token(rejected);
		}
		const url = new URL(connect.url);
		const fetchFn = bearerFetch(connect.url, tokens);
		const previews: ConstructorParameters<typeof McpService>[2] = {};
		if (service.name === "slack" && key) previews.slack_send_message = slackPreview(slackNames(key));
		services.push(new McpService(service, () => new StreamableHTTPClientTransport(url, { fetch: fetchFn }), previews));
	}
	return { services, accounts };
}

/** `home`: where notifications go until the owner picks another place. `board`: where Slack requests are laid out. */
export async function createApp(
	{ pool, store, unlock }: Database,
	channel: Channel,
	home: string,
	board?: Board,
): Promise<App> {
	const models = createModels({ identity: { userAgent: "short", attribution: null } });
	models.setProvider(anthropicProvider());
	const model = models.getModel("anthropic", config.modelId);
	if (!model) throw new Error(say().config.model(config.modelId));
	const apiKey = config.anthropicKey();

	const { services, accounts } = await openServices();
	const connected = new Set(services.map((s) => s.service.name));
	const known = allServices().filter((s) => config.onVm || !("vm" in s.connect));
	const memory = new Memory(pool);
	const search = new Search(pool);
	const schedules = new Schedules(pool);
	const slackKey = config.optionalSecret(me().slackKey);
	const github = accounts.get("github");
	const slack =
		slackKey === undefined
			? undefined
			: new Slack(slackKey, () =>
					services
						.find((s) => s.service.name === "slack")
						?.tools.find((t) => t.name === "slack__slack_search_public_and_private"),
				);
	const spending = new Spending(pool);
	const askFor = (purpose: Purpose) => asker(models, model, apiKey, (answer) => spending.add(purpose, answer));
	const appToken = config.slackAppToken();
	const desk: Desk | undefined =
		board && slack
			? new Desk({
					live: () => live?.connectedAt,
					store,
					desk: new DeskStore(pool),
					board,
					search,
					slack,
					pulls: github && new Pulls(github.fetchFor("https://api.github.com/")),
					classify: askFor("slack"),
					async act(name, args) {
						const tool = services.flatMap((s) => s.tools).find((t) => t.name === name);
						if (!tool) throw new Error("Service is not connected");
						await previewCall(tool, args); // the same rules as for a call by the model
						const result = await tool.execute(randomUUID(), args);
						log("desk.acted", { tool: name, ok: !result.isError });
						return !result.isError;
					},
				})
			: undefined;
	const live: SlackLive | undefined =
		desk && appToken ? new SlackLive(appToken, (message) => void desk.hear(message)) : undefined;
	const box = new Box();
	const scripts = new Scripts(pool);
	const boxTools = [
		...scriptTools(scripts, box),
		...(github ? codeTools(pool, box, new GitHub(github.fetchFor("https://api.github.com/"))) : []),
	];
	const catalog = () => [...services.flatMap((s) => s.tools), ...boxTools];
	const probes = new Probes({
		schedules,
		catalog,
		ask: askFor("check"),
		notify: async (text) => engine.notify(await noticeThread(), text),
	});
	const engine: Engine = new Engine({
		store,
		channel,
		model,
		streamFn: (m, context, options) => models.streamSimple(m, context, { ...options, apiKey }),
		persona: () => persona(connected),
		coreTools: [
			searchTool(search, slack && ((i) => slack.link(i.channel, i.message_ts, i.thread_ts))),
			...memory.tools(),
			scheduleTool(schedules, probes),
			...(desk ? desk.tools() : []),
		],
		catalog,
		notes: () => memory.forConversation(),
		spent: (purpose, answer) => spending.add(purpose, answer),
		...(desk
			? {
					brief: (thread: string) =>
						desk.brief(thread).catch((error) => {
							log("slack.brief_failed", { error: errorKind(error) });
							return "";
						}),
					warning: desk.warning.bind(desk),
				}
			: {}),
	});

	const connectMissing = () =>
		Promise.all(
			services
				.filter((s) => s.tools.length === 0)
				.map((s) =>
					s.connect().catch((error) => log("mcp.unavailable", { service: s.service.name, error: errorKind(error) })),
				),
		);
	const noticeThread = async () => (await store.setting<string>(NOTICES)) ?? (await engine.threadAt(home));
	const watch = new Watch(store, watchedAccounts(accounts));
	const watchers = new Watchers(store, {
		google: {
			async check() {
				const alerts = await watch.check();
				if (alerts.length > 0) await engine.notify(await noticeThread(), alerts.join("\n"));
				await watch.save(); // after showing them: a crash in between repeats an alert rather than losing it
			},
		},
		slack: {
			async check() {
				live?.start();
				desk?.kick();
			},
			async off() {
				await live?.stop();
				desk?.stop();
			},
		},
	});
	const scheduler = new Scheduler(schedules, async (key, s) => {
		if (s.check_tool) return probes.run(s);
		const thread = await noticeThread();
		// Told by code: the list is worded by others and has no place in a prompt.
		const open = s.with_requests ? await desk?.openList() : "";
		if (open) await engine.notify(thread, say().schedules.waiting(open));
		if (s.asks) await engine.receive(thread, key, s.text, "schedule");
		else await engine.notify(thread, `⏰ ${s.text}`);
	});
	let timer: NodeJS.Timeout | undefined;
	return {
		engine,
		store,
		desk,
		managed: {
			store,
			schedules,
			memory,
			habits: new DeskStore(pool),
			scripts,
			spending,
			model: model.name,
			slack: () => (desk ? { liveSince: live?.connectedAt } : undefined),
			services: () =>
				known.map((s) => {
					const open = services.find((o) => o.service.name === s.name);
					return {
						name: s.name,
						title: s.title,
						state: open?.state ?? "missing",
						tools: open?.tools.length ?? 0,
						account: "account" in s.connect ? s.connect.account : null,
					};
				}),
			google: [...accounts.keys()].some((name) => name.startsWith("google")),
		},
		noticeThread,
		setNotices: (threadId) => store.setSetting(NOTICES, threadId),
		async start() {
			await connectMissing();
			await engine.recover();
			timer = setInterval(() => {
				void connectMissing();
				engine.sweep().catch((error) => log("sweep.failed", { error: errorKind(error) }));
			}, 60_000);
			scheduler.start();
			watchers.start();
		},
		async close() {
			clearInterval(timer);
			await Promise.all([scheduler.stop(), watchers.stop()]);
			await live?.stop();
			desk?.stop();
			await Promise.race([desk?.idle(), new Promise((resolve) => setTimeout(resolve, 20_000).unref())]);
			await engine.close(20_000);
			await Promise.all(services.map((s) => s.close()));
			unlock();
		},
	};
}
