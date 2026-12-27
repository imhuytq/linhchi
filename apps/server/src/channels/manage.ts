import type {
	CostInfo,
	MemoryInfo,
	ProfileInfo,
	ProfileSaved,
	ScheduleInfo,
	ScriptInfo,
	SettingsInfo,
} from "@linhchi/api";
import { type Context, Hono } from "hono";
import type { Scripts } from "../box/scripts.ts";
import { say } from "../i18n/say.ts";
import { classify, MAX_LEN, type Memory } from "../memory/memory.ts";
import { changeProfile, me, type Profile, saveProfile } from "../profile.ts";
import { isPast, planFrom, runsPerDay, type Schedule, type Schedules } from "../schedules/schedules.ts";
import { follow, SOURCES } from "../schedules/watchers.ts";
import type { DeskStore } from "../slack/desk-store.ts";
import { SKIPPED, skip } from "../slack/intake.ts";
import type { Spending } from "../spending.ts";
import type { Store } from "../store.ts";
import { line } from "../text.ts";
import { body } from "./body.ts";

export interface Managed {
	store: Store;
	schedules: Schedules;
	memory: Memory;
	habits: DeskStore;
	scripts: Scripts;
	spending: Spending;
	model: string;
	/** Undefined when Slack cannot be followed. */
	slack(): { liveSince: Date | undefined } | undefined;
	services(): SettingsInfo["services"];
	/** Whether a Google account is signed in. */
	google: boolean;
}

/** Read once, when the app starts. */
const AT_START: readonly (keyof Profile)[] = ["google", "slackKey", "ledger", "cloud"];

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
	perDay: s.asks && !s.check_tool && s.cron ? runsPerDay(s.cron) : 0,
});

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
		const { kind, title, text, cron, at, with_requests, until } = await body(c);
		const input = { title, text, cron, at, with_requests, until };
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
		if (action === "run") return done(c, await m.schedules.runOnce(old.id));
		if (action === "resume" && isPast(old)) return refuse(c, say().schedules.pastAgain);
		return done(c, await m.schedules.setPaused(old.id, action === "pause"));
	});

	api.get("/memory", async (c) => {
		const [notes, habits] = await Promise.all([m.memory.notes(), m.habits.habits()]);
		return c.json({
			notes: notes.map((n) => ({ id: n.id, content: n.content, at: n.created_at.toISOString() })),
			labels: say().memory.labels,
			maxLength: MAX_LEN,
			habits: habits
				.filter((h) => h.state !== "off")
				.map((h) => ({ id: h.id, subject: h.subject, rule: h.rule, proposed: h.state === "proposed" })),
		} satisfies MemoryInfo);
	});
	/** Adds a note. With `replaces` that one becomes history. */
	api.post("/notes", async (c) => {
		const { content, replaces } = await body(c);
		if (typeof content !== "string" || (replaces !== undefined && !Number.isSafeInteger(replaces)))
			return c.json({ error: "body" }, 400);
		let checked: string;
		try {
			checked = classify(content).content;
		} catch (error) {
			return refuse(c, `${(error as Error).message}.`);
		}
		return done(c, await m.memory.add(checked, undefined, replaces as number | undefined));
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

	api.get("/settings", async (c) => {
		const [on, skipped] = await Promise.all([m.store.watching(), m.store.setting<string[]>(SKIPPED)]);
		const slack = m.slack();
		const ready = { slack: slack !== undefined, google: m.google };
		return c.json({
			model: m.model,
			sources: SOURCES.map((s) => ({
				name: s.name,
				title: say().sources[s.name],
				on: on.has(s.name),
				ready: ready[s.name],
			})),
			slackLive: slack?.liveSince?.toISOString() ?? null,
			skipped: skipped ?? [],
			services: m.services(),
		} satisfies SettingsInfo);
	});
	api.get("/profile", (c) => c.json(me() satisfies ProfileInfo));
	/** Changes the fields that are given. */
	api.post("/profile", async (c) => {
		const old = me();
		const changed = changeProfile(await body(c), old);
		if ("wrong" in changed) return refuse(c, say().profile[changed.wrong]);
		const { profile } = changed;
		await saveProfile(m.store, profile);
		if (profile.timeZone !== old.timeZone) await m.schedules.replan();
		const restart = AT_START.some((key) => JSON.stringify(profile[key]) !== JSON.stringify(old[key]));
		return c.json({ restart } satisfies ProfileSaved);
	});
	api.post("/settings/sources/:name", async (c) => {
		const source = SOURCES.find((s) => s.name === c.req.param("name"));
		const { on } = await body(c);
		if (!source || typeof on !== "boolean") return c.json({ error: "body" }, 400);
		await follow(m.store, source.name, on);
		return c.json({ ok: true });
	});
	api.post("/settings/skipped", async (c) => {
		const { name, on } = await body(c);
		if (typeof name !== "string" || !name.trim() || name.length > 100 || typeof on !== "boolean")
			return c.json({ error: "body" }, 400);
		await skip(m.store, name, on);
		return c.json({ ok: true });
	});

	api.get("/costs", async (c) => {
		const days = Number(c.req.query("days") ?? 30);
		if (!Number.isInteger(days) || days < 1 || days > 366) return c.json({ error: "query" }, 400);
		return c.json({ days: await m.spending.days(days) } satisfies CostInfo);
	});
	return api;
}
