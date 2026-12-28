import type {
	AccountInfo,
	CostInfo,
	HeardList,
	MemoryInfo,
	ModelsInfo,
	PauseInfo,
	PluginInfo,
	ProfileInfo,
	ScheduleInfo,
	ScriptInfo,
	SettingsInfo,
	SkillsInfo,
} from "@linhchi/api";
import { type Context, Hono } from "hono";
import type { AccountRow, AccountStore, ToolChoice } from "../accounts/account-store.ts";
import { type Accounts, NotPossible, needsSignIn } from "../accounts/accounts.ts";
import { follow } from "../accounts/following.ts";
import type { Scripts } from "../box/scripts.ts";
import type { DeskStore, Source } from "../desk/desk-store.ts";
import { SKIPPED, skip } from "../desk/intake.ts";
import { type Ai, BadChoice, isMode } from "../engine/ai.ts";
import { say } from "../i18n/say.ts";
import { checkDetail, classify, hideValues, MAX_DETAIL, MAX_LEN } from "../memory/guard.ts";
import type { Memory } from "../memory/memory.ts";
import type { Search } from "../memory/search.ts";
import { inWords, type Plugin } from "../plugin.ts";
import { changeProfile, me, saveProfile } from "../profile.ts";
import { isPast, planFrom, runsPerDay, type Schedule, type Schedules } from "../schedules/schedules.ts";
import type { Skills } from "../skills.ts";
import type { Spending } from "../spending.ts";
import type { Store } from "../store.ts";
import { line } from "../text.ts";
import { body } from "./body.ts";

export interface Managed {
	store: Store;
	schedules: Schedules;
	memory: Memory;
	search: Pick<Search, "heard">;
	/** The address of a message; undefined while its account is closed. */
	link(source: Source): Promise<string | undefined>;
	habits: DeskStore;
	scripts: Scripts;
	skills: Skills;
	spending: Spending;
	accounts: Accounts;
	accountStore: AccountStore;
	/** Everything that the owner did not start. */
	pause: { since(): Date | undefined; set(on: boolean): Promise<void> };
	ai: Pick<Ai, "info" | "change" | "add" | "setAccess" | "test" | "drop" | "writer">;
}

const scheduleInfo = (s: Schedule): ScheduleInfo => ({
	id: s.id,
	title: s.title,
	kind: s.check_tool ? "watch" : s.asks ? "do" : "remind",
	text: s.text,
	withRequests: s.with_requests,
	cron: s.cron,
	onceAt: s.once_at?.toISOString() ?? null,
	paused: s.paused,
	nextAt: s.next_at?.toISOString() ?? null,
	soon: s.run_once,
	tool: s.check_tool,
	until: s.until,
	topic: s.topic_id,
	failingSince: s.failing_since?.toISOString() ?? null,
	perDay: s.asks && !s.check_tool && s.cron ? runsPerDay(s.cron) : 0,
});

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Schedules, memory, scripts, settings and costs. The same rules hold as when the owner asks for a change in a chat. */
export function manageApi(m: Managed): Hono {
	const api = new Hono();
	const id = (c: Context) => (/^\d{1,9}$/.test(c.req.param("id") ?? "") ? Number(c.req.param("id")) : 0);
	const missing = (c: Context) => c.json({ error: "not_found" }, 404);
	/** `said`: why not, for the owner. */
	const refuse = (c: Context, said: string) => c.json({ error: "refused", said }, 422);
	const done = (c: Context, found: unknown) => (found ? c.json({ ok: true }) : missing(c));

	api.get("/schedules", async (c) => c.json({ schedules: (await m.schedules.all()).map(scheduleInfo) }));
	/** What only a chat can set up, such as what to look at, stays as it is. */
	const planOf = async (c: Context, old?: Schedule) => {
		const { kind, title, text, cron, at, with_requests, until, topic } = await body(c);
		// A channel that was closed since then may stay; its results go to the main conversation.
		const isKnown = topic === undefined || topic === null || (old && topic === old.topic_id);
		if (!isKnown && !(typeof topic === "number" && m.habits.topic(topic)?.state === "open"))
			return { wrong: say().schedules.noChannel };
		const input = { title, text, cron, at, with_requests, until, topic_id: topic };
		return planFrom(old?.check_tool ? input : { ...input, kind: kind === "do" ? "do" : "remind" }, old);
	};
	api.post("/schedules", async (c) => {
		const planned = await planOf(c);
		if ("wrong" in planned) return refuse(c, planned.wrong);
		return c.json(scheduleInfo(await m.schedules.add(planned.plan)), 201);
	});
	api.post("/schedules/:id", async (c) => {
		const old = await m.schedules.get(id(c));
		if (!old) return missing(c);
		const planned = await planOf(c, old);
		if ("wrong" in planned) return refuse(c, planned.wrong);
		return done(c, await m.schedules.change(old.id, planned.plan));
	});
	api.post("/schedules/:id/:action{pause|resume|run|remove}", async (c) => {
		const old = await m.schedules.get(id(c));
		if (!old) return missing(c);
		const action = c.req.param("action");
		if (action === "remove") return done(c, await m.schedules.remove(old.id));
		if (action === "run" && m.pause.since()) return refuse(c, say().schedules.allPaused);
		if (action === "run") return done(c, await m.schedules.runOnce(old.id));
		if (action === "resume" && isPast(old)) return refuse(c, say().schedules.pastAgain);
		return done(c, await m.schedules.setPaused(old.id, action === "pause"));
	});

	api.get("/memory", async (c) => {
		const [notes, habits] = await Promise.all([m.memory.notes(), m.habits.habits()]);
		return c.json({
			notes: notes.map((n) => ({
				id: n.id,
				content: n.content,
				detail: n.detail,
				shown: hideValues(n.detail),
				thread: n.thread_id,
				at: n.created_at.toISOString(),
			})),
			labels: say().memory.labels,
			maxLength: MAX_LEN,
			maxDetail: MAX_DETAIL,
			habits: habits
				.filter((h) => h.state !== "off")
				.map((h) => ({ id: h.id, subject: h.subject, rule: h.rule, proposed: h.state === "proposed" })),
		} satisfies MemoryInfo);
	});
	/** The latest facts that others said, or the best matches for `q`. */
	api.get("/heard", async (c) => {
		const text = line(c.req.query("q"), 300);
		const { total, rows } = await m.search.heard({ text, limit: 50 });
		const heard = rows.map(async (h) => ({
			id: h.id,
			content: h.content,
			by: h.said_by,
			place: h.place_label,
			at: h.said_at.toISOString(),
			link: (await m.link(h).catch(() => undefined)) ?? null,
		}));
		return c.json({ total, heard: await Promise.all(heard) } satisfies HeardList);
	});
	api.post("/heard/:id/remove", async (c) => done(c, await m.memory.forgetHeard(id(c))));
	/** Adds a note. With `replaces` that one becomes history. `detail`: left out, it stays as it was. */
	api.post("/notes", async (c) => {
		const { content, detail, replaces } = await body(c);
		if (
			typeof content !== "string" ||
			(detail !== undefined && typeof detail !== "string") ||
			(replaces !== undefined && !Number.isSafeInteger(replaces))
		)
			return c.json({ error: "body" }, 400);
		const checked: { content: string; detail?: string } = { content };
		try {
			checked.content = classify(content).content;
			if (detail !== undefined) checked.detail = checkDetail(detail, true); // written by the owner
		} catch (error) {
			return refuse(c, `${(error as Error).message}.`);
		}
		return done(c, await m.memory.add({ ...checked, replaces: replaces as number | undefined }));
	});
	api.post("/notes/:id/remove", async (c) => done(c, await m.memory.forget(id(c))));

	const habitOf = async (c: Context) => {
		const { subject, rule } = await body(c);
		return { subject: line(subject, 60), rule: line(rule, 300) };
	};
	api.post("/habits", async (c) => {
		const { subject, rule } = await habitOf(c);
		if (!rule) return refuse(c, say().habits.empty);
		return done(c, await m.habits.addHabit(subject, rule, "active"));
	});
	api.post("/habits/:id", async (c) => {
		const habit = await habitOf(c);
		if (!habit.rule) return refuse(c, say().habits.empty);
		if ((await m.habits.habit(id(c)))?.state !== "active") return missing(c);
		return done(c, await m.habits.setHabit(id(c), { ...habit, state: "active" }));
	});
	api.post("/habits/:id/remove", async (c) => {
		const old = await m.habits.habit(id(c));
		return done(c, old?.state === "active" && (await m.habits.setHabit(old.id, { ...old, state: "off" })));
	});

	api.get("/scripts", async (c) =>
		c.json({
			scripts: (await m.scripts.all()).map(
				(s): ScriptInfo => ({ name: s.name, about: s.about, language: s.language, at: s.updated_at.toISOString() }),
			),
		}),
	);
	/** Only to look at: a skill is a folder that the owner puts there. */
	api.get("/skills", (c) => {
		const { skills, wrong } = m.skills.list();
		return c.json({ folder: m.skills.folder, skills, wrong } satisfies SkillsInfo);
	});
	api.get("/scripts/:name", async (c) => {
		const script = await m.scripts.get(c.req.param("name"));
		return script ? c.json({ code: script.code }) : missing(c);
	});
	/** Changes one that is there; new ones are written in a chat. */
	api.post("/scripts/:name", async (c) => {
		const old = await m.scripts.get(c.req.param("name"));
		if (!old) return missing(c);
		const { about, code } = await body(c);
		const wrong = await m.scripts.save({ name: old.name, language: old.language, about, code });
		return wrong ? refuse(c, wrong) : c.json({ ok: true });
	});
	api.post("/scripts/:name/remove", async (c) => done(c, await m.scripts.remove(c.req.param("name"))));

	const pauseInfo = () => ({ since: m.pause.since()?.toISOString() ?? null }) satisfies PauseInfo;
	api.get("/pause", (c) => c.json(pauseInfo()));
	api.post("/pause", async (c) => {
		const { on } = await body(c);
		if (typeof on !== "boolean") return c.json({ error: "body" }, 400);
		await m.pause.set(on);
		return c.json(pauseInfo());
	});

	api.get("/settings", (c) => c.json({ model: m.ai.writer.name } satisfies SettingsInfo));
	const typed = (value: unknown) => (typeof value === "string" ? value.trim() : "");
	const isShort = (value: unknown) => typeof value === "string" && value.length <= 1000;
	/** What is typed in to reach a provider; undefined when its form is wrong. An empty key is the one that is stored. */
	const accessIn = (key: unknown = "", details: unknown = {}) => {
		if (!isShort(key) || !isObject(details) || !Object.values(details).every(isShort)) return undefined;
		return {
			...(typed(key) ? { key: typed(key) } : {}),
			details: Object.fromEntries(Object.entries(details).map(([id, value]) => [id, typed(value)])),
		};
	};
	const choosing = async (c: Context, work: () => Promise<unknown>) => {
		try {
			return c.json({ ok: true, ...((await work()) as object | undefined) });
		} catch (error) {
			if (error instanceof BadChoice) return refuse(c, error.message);
			throw error;
		}
	};
	api.get("/models", (c) => c.json(m.ai.info() satisfies ModelsInfo));
	/** Chooses the model for one part. It is tried out first, and a new key is kept only when that worked. */
	api.post("/models", async (c) => {
		const { part, provider, model, key, details, mode } = await body(c);
		const access = accessIn(key, details);
		if (
			(part !== "writer" && part !== "decider") ||
			(mode !== undefined && !isMode(mode)) ||
			!access ||
			!isShort(provider) ||
			!isShort(model)
		)
			return c.json({ error: "body" }, 400);
		const choice = { part, provider: typed(provider), model: typed(model), ...access } as const;
		return choosing(c, () => m.ai.change({ ...choice, ...(mode === undefined ? {} : { mode }) }));
	});
	/** An account at a service: its key, which both parts can share, what else it needs, and a name. */
	const accountIn = async (c: Context) => {
		const { provider, key, details, name } = await body(c);
		const access = accessIn(key, details);
		if (!access || (name !== undefined && !isShort(name))) return undefined;
		return { service: typed(provider), given: { ...access, ...(name === undefined ? {} : { name: typed(name) }) } };
	};
	api.post("/models/providers", async (c) => {
		const account = await accountIn(c);
		return account ? choosing(c, () => m.ai.add(account.service, account.given)) : c.json({ error: "body" }, 400);
	});
	api.post("/models/providers/:id", async (c) => {
		const account = await accountIn(c);
		return account
			? choosing(c, () => m.ai.setAccess(c.req.param("id"), account.given))
			: c.json({ error: "body" }, 400);
	});
	api.post("/models/providers/:id/test", (c) =>
		choosing(c, async () => ({ said: say().models.answered(await m.ai.test(c.req.param("id"))) })),
	);
	api.post("/models/providers/:id/remove", (c) => choosing(c, () => m.ai.drop(c.req.param("id"))));
	api.get("/profile", (c) => c.json(me() satisfies ProfileInfo));
	/** Changes the fields that are given. */
	api.post("/profile", async (c) => {
		const old = me();
		const changed = changeProfile(await body(c), old);
		if ("wrong" in changed) return refuse(c, say().profile[changed.wrong]);
		await saveProfile(m.store, changed.profile);
		if (changed.profile.timeZone !== old.timeZone) await m.schedules.replan();
		return c.json({ ok: true });
	});

	const { accounts, accountStore } = m;
	const words = (value: Parameters<typeof inWords>[0] | undefined) => (value === undefined ? null : inWords(value));
	const pluginInfo = async (p: Plugin): Promise<PluginInfo> => ({
		id: p.id,
		title: inWords(p.title),
		about: inWords(p.about),
		help: words(p.help),
		unusable: words(p.unusable?.()),
		fields: p.fields.map((f) => ({
			key: f.key,
			type: f.type,
			label: inWords(f.label),
			help: words(f.help),
			options: (f.options ?? []).map((o) => ({ value: o.value, label: inWords(o.label) })),
			optional: f.optional ?? false,
			default: f.default ?? null,
		})),
		app: p.signIn?.app ? { help: inWords(p.signIn.app.help), ready: await accounts.hasApp(p.id) } : null,
	});
	const accountInfo = async (row: AccountRow): Promise<AccountInfo> => {
		const plugin = accounts.plugin(row.plugin);
		const open = accounts.open().find((a) => a.id === row.id);
		const state = accounts.state(row.id);
		const skipped = open?.parts.inbox ? await accountStore.state<string[]>(row.id, SKIPPED) : undefined;
		return {
			id: row.id,
			plugin: row.plugin,
			title: row.title,
			enabled: row.enabled,
			state,
			said: say().accounts.states[state],
			settings: row.settings,
			secrets: plugin ? [...(await accounts.secretsOf(row.id, plugin))] : [],
			signIn: plugin !== undefined && needsSignIn(plugin, row.settings),
			signInProblem: accounts.signInProblem(row.id) ?? null,
			following: open?.parts.inbox || open?.parts.watch || row.following ? row.following : null,
			liveSince: open?.parts.inbox?.live?.since()?.toISOString() ?? null,
			skipped: open?.parts.inbox ? (skipped ?? []) : null,
			webhooks: Object.entries(open?.parts.webhooks ?? {})
				.filter(([, hook]) => hook.secret)
				.map(([name]) => `/webhooks/${row.id}/${name}`),
			tools: (open?.services ?? []).flatMap((s) =>
				s.offered.map((t) => ({
					name: t.name,
					title: t.title,
					access: t.access ?? "off",
					choice: row.tools[t.name] ?? null,
					free: t.free,
				})),
			),
		};
	};
	/** Does what the owner asked, or tells them why it cannot be done. */
	const attempt = async (c: Context, work: () => Promise<Response>): Promise<Response> => {
		try {
			return await work();
		} catch (error) {
			if (error instanceof NotPossible) return refuse(c, error.message);
			throw error;
		}
	};
	const short = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

	api.get("/plugins", async (c) => c.json({ plugins: await Promise.all(accounts.plugins.map(pluginInfo)) }));
	/** The app that the owner registered with the service. */
	api.post("/plugins/:id/app", async (c) => {
		const { client_id, client_secret } = await body(c);
		const app = { client_id: short(client_id, 500), client_secret: short(client_secret, 500) };
		if (!app.client_id || !app.client_secret) return c.json({ error: "body" }, 400);
		return attempt(c, async () => {
			await accounts.setApp(c.req.param("id"), app);
			return c.json({ ok: true });
		});
	});

	api.get("/accounts", async (c) =>
		c.json({ accounts: await Promise.all((await accountStore.all()).map(accountInfo)) }),
	);
	/** `name`: short, for every account of a plugin but one. */
	api.post("/accounts", async (c) => {
		const { plugin, name, title, fields } = await body(c);
		if (typeof plugin !== "string" || !isObject(fields)) return c.json({ error: "body" }, 400);
		return attempt(c, async () =>
			c.json({ id: await accounts.add(plugin, short(name, 40), short(title, 60), fields) }, 201),
		);
	});
	/** Changes what is given. */
	api.post("/accounts/:id", async (c) => {
		const { title, fields, enabled, tools } = await body(c);
		const choices: ToolChoice[] = ["off", "ask", "read"];
		const wrong =
			(fields !== undefined && !isObject(fields)) ||
			(enabled !== undefined && typeof enabled !== "boolean") ||
			(tools !== undefined &&
				(!isObject(tools) || !Object.values(tools).every((v) => v === null || choices.includes(v as ToolChoice))));
		if (wrong) return c.json({ error: "body" }, 400);
		return attempt(c, async () => {
			await accounts.change(c.req.param("id"), {
				...(title === undefined ? {} : { title: short(title, 60) }),
				...(isObject(fields) ? { input: fields } : {}),
				...(typeof enabled === "boolean" ? { enabled } : {}),
				...(isObject(tools) ? { tools: tools as Record<string, ToolChoice | null> } : {}),
			});
			return c.json({ ok: true });
		});
	});
	api.post("/accounts/:id/remove", (c) =>
		attempt(c, async () => {
			await accounts.remove(c.req.param("id"));
			return c.json({ ok: true });
		}),
	);
	/** Returns the address to open. When it worked, the account says so by itself. */
	api.post("/accounts/:id/sign-in", (c) =>
		attempt(c, async () => {
			const { url, hint } = await accounts.signIn(c.req.param("id"));
			return c.json({ url, hint });
		}),
	);
	/** For a browser on another machine: the address that it ended up at. */
	api.post("/accounts/:id/sign-in/finish", async (c) => {
		const { address } = await body(c);
		const ok = accounts.answer(c.req.param("id"), short(address, 5000));
		return ok ? c.json({ ok: true }) : refuse(c, say().accounts.badAnswer);
	});
	api.post("/accounts/:id/following", async (c) => {
		const { on } = await body(c);
		if (typeof on !== "boolean") return c.json({ error: "body" }, 400);
		return done(c, await follow(accountStore, c.req.param("id"), on));
	});
	/** Leaves a person or a #channel alone, or reads them again. */
	api.post("/accounts/:id/skipped", async (c) => {
		const { name, on } = await body(c);
		if (typeof name !== "string" || !name.trim() || name.length > 100 || typeof on !== "boolean")
			return c.json({ error: "body" }, 400);
		if (!(await accountStore.get(c.req.param("id")))) return missing(c);
		await skip(accountStore, c.req.param("id"), name, on);
		return c.json({ ok: true });
	});

	api.get("/costs", async (c) => {
		const days = Number(c.req.query("days") ?? 30);
		if (!Number.isInteger(days) || days < 1 || days > 366) return c.json({ error: "query" }, 400);
		return c.json({ days: await m.spending.days(days) } satisfies CostInfo);
	});
	return api;
}
