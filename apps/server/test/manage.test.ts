import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import type pg from "pg";
import { Scripts } from "../src/box/scripts.ts";
import { createHttp } from "../src/channels/http.ts";
import type { Managed } from "../src/channels/manage.ts";
import { migrate } from "../src/db.ts";
import { asker } from "../src/engine/ask.ts";
import { Memory } from "../src/memory/memory.ts";
import { DEFAULT, loadProfile, me, setProfile } from "../src/profile.ts";
import { Schedules } from "../src/schedules/schedules.ts";
import { DeskStore } from "../src/slack/desk-store.ts";
import { SINCE } from "../src/slack/intake.ts";
import { Spending } from "../src/spending.ts";
import type { Store } from "../src/store.ts";
import { database, setup } from "./helpers.ts";
import { TESTER } from "./profile.ts";

let store: Store;
let pool: pg.Pool;
let drop: () => Promise<void>;
beforeEach(async () => ({ store, pool, drop } = await database()));
afterEach(() => drop());

const TOKEN = "t".repeat(40);
function open(over: Partial<Managed> = {}) {
	const { engine } = setup(store);
	const managed: Managed = {
		store,
		schedules: new Schedules(pool),
		memory: new Memory(pool),
		habits: new DeskStore(pool),
		scripts: new Scripts(pool),
		spending: new Spending(pool),
		model: "M",
		slack: () => undefined,
		services: () => [],
		google: false,
		...over,
	};
	const config = { host: "", port: 0, access: undefined, apiToken: TOKEN, bankSecret: undefined };
	const http = createHttp(config, { engine, store, noticeThread: async () => "t", managed });
	const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	const get = async (path: string) => (await http.request(`/api${path}`, { headers })).json() as Promise<any>;
	const post = async (path: string, body: object = {}) => {
		const r = await http.request(`/api${path}`, { method: "POST", headers, body: JSON.stringify(body) });
		return { ...((await r.json()) as any), status: r.status } as Record<string, any>;
	};
	return { http, managed, get, post };
}

test("nothing here opens without the key", async () => {
	const { http } = open();
	for (const path of ["/schedules", "/memory", "/scripts", "/settings", "/costs", "/profile"])
		assert.equal((await http.request(`/api${path}`)).status, 403, path);
	const body = { method: "POST", headers: { "content-type": "application/json" }, body: "{}" };
	for (const path of ["/schedules", "/schedules/1/run", "/notes/1/remove", "/settings/sources/slack", "/profile"])
		assert.equal((await http.request(`/api${path}`, body)).status, 403, path);
});

test("schedules: added, changed, paused and removed under the same rules as in a chat", async () => {
	const { managed, get, post } = open();
	const before = (await get("/schedules")).schedules.length;
	const added = await post("/schedules", { kind: "do", title: "Báo cáo", text: "Tóm tắt thư", cron: "*/30 * * * *" });
	assert.equal(added.status, 201);
	assert.deepEqual([added.kind, added.paused, added.perDay], ["do", false, 48]);
	const path = `/schedules/${added.id}`;
	assert.equal((await post("/schedules", { title: "x", text: "y", cron: "0 8 * *" })).status, 422);
	assert.match((await post("/schedules", { title: "x", text: "y", at: "2020-01-01T08:00" })).said, /đã qua/);
	assert.equal(
		(await post(path, { kind: "remind", title: "Nhắc", text: "Uống nước", at: "2099-01-01T08:00" })).status,
		200,
	);
	const find = async () => (await get("/schedules")).schedules.find((s: any) => s.id === added.id);
	const { kind, cron, onceAt, title } = await find();
	assert.deepEqual([kind, cron, onceAt, title], ["remind", null, "2099-01-01T01:00:00.000Z", "Nhắc"]);
	assert.equal((await post(`${path}/pause`)).status, 200);
	assert.deepEqual([(await find()).paused, (await find()).nextAt], [true, null]);
	await pool.query("update schedules set once_at = now() - interval '1 hour' where id = $1", [added.id]);
	assert.equal((await post(`${path}/resume`)).status, 422);
	assert.equal((await post(`${path}/run`)).status, 200);
	assert.equal((await find()).soon, true);
	assert.equal((await post(`${path}/drop`)).status, 404);
	assert.equal((await post(`${path}/remove`)).status, 200);
	assert.equal((await post(`${path}/remove`)).status, 404);
	assert.equal((await get("/schedules")).schedules.length, before);

	const watching = await managed.schedules.add({
		title: "PR",
		text: "Báo khi merge",
		asks: true,
		with_requests: false,
		cron: "*/5 * * * *",
		once_at: null,
		check_tool: "github__pull_request_read",
		check_args: { number: 7 },
		until: "đã merge",
		seen: "mở",
	});
	await post(`/schedules/${watching.id}`, { kind: "remind", title: "PR 7", text: "Báo khi merge", cron: "0 * * * *" });
	const now = (await managed.schedules.get(watching.id))!;
	assert.deepEqual(
		[now.title, now.check_tool, now.check_args, now.until, now.seen],
		["PR 7", "github__pull_request_read", { number: 7 }, "đã merge", "mở"],
	);
});

test("memory: notes pass the guard, a changed one replaces the old, habits can be taught", async () => {
	const { get, post } = open();
	const { memory } = open().managed;
	const first = (await memory.add("Sở thích: Anh thích trà", "tea, đồ uống"))!;
	const refused = await post("/notes", { content: "Dự án: mật khẩu là abc" });
	assert.equal(refused.status, 422);
	assert.match(refused.said, /mật/);
	assert.equal((await post("/notes", { content: "Sở thích: Anh thích cà phê", replaces: first })).status, 200);
	assert.equal((await post("/notes", { content: "Sở thích: Anh thích nước", replaces: first })).status, 404);
	const { notes } = await get("/memory");
	assert.deepEqual(
		notes.map((n: any) => n.content),
		["Sở thích: Anh thích cà phê"],
	);
	const { rows } = await pool.query("select aliases from notes where id = $1", [notes[0].id]);
	assert.equal(rows[0].aliases, "tea, đồ uống", "still found by the same words");
	const twin = (await memory.add("Sở thích: Anh thích bia"))!;
	await post("/notes", { content: "Sở thích: Anh thích cà phê", replaces: twin });
	assert.equal((await get("/memory")).notes.length, 1, "changed into one that is there already");
	assert.equal((await post(`/notes/${notes[0].id}/remove`)).status, 200);
	assert.deepEqual((await get("/memory")).notes, []);

	assert.equal((await post("/habits", { subject: "An", rule: " " })).status, 422);
	await post("/habits", { subject: "An", rule: "gọi là em" });
	const asked = await new DeskStore(pool).addHabit("", "bỏ qua bot", "proposed");
	assert.equal((await post(`/habits/${asked.id}`, { rule: "khác" })).status, 404, "answered with its buttons instead");
	const [taught, proposed] = (await get("/memory")).habits;
	assert.deepEqual([taught.subject, taught.proposed, proposed.proposed], ["An", false, true]);
	await post(`/habits/${taught.id}`, { subject: "An", rule: "gọi là An" });
	assert.deepEqual(await new DeskStore(pool).habitLines(), ["An: gọi là An"]);
	assert.equal((await post(`/habits/${taught.id}/remove`)).status, 200);
	assert.equal((await get("/memory")).habits.length, 1);
});

test("scripts can be read, changed and removed", async () => {
	const { managed, get, post } = open();
	assert.equal(await managed.scripts.save({ name: "dem", about: "Đếm", language: "bash", code: "wc -l" }), undefined);
	assert.equal((await get("/scripts")).scripts[0].name, "dem");
	assert.equal((await post("/scripts/dem", { about: "Đếm dòng", code: " " })).status, 422);
	assert.equal((await post("/scripts/dem", { about: "Đếm dòng", code: "wc -l *" })).status, 200);
	assert.deepEqual(await get("/scripts/dem"), { code: "wc -l *" });
	assert.equal((await post("/scripts/moi", { about: "x", code: "y" })).status, 404);
	assert.equal((await post("/scripts/dem/remove")).status, 200);
	assert.deepEqual((await get("/scripts")).scripts, []);
});

test("settings: sources and who is left alone", async () => {
	const { get, post } = open({ slack: () => ({ liveSince: undefined }) });
	await store.setSetting(SINCE, "2020-01-01T00:00:00Z");
	assert.equal((await post("/settings/sources/slack", { on: true })).status, 200);
	assert.equal(await store.setting(SINCE), null, "what was written while it was off stays unread");
	assert.equal((await post("/settings/sources/other", { on: true })).status, 400);
	await post("/settings/skipped", { name: " #Ồn-ào ", on: true });
	await post("/settings/skipped", { name: "Bình", on: true });
	await post("/settings/skipped", { name: "bình", on: false });
	const { sources, skipped } = await get("/settings");
	assert.deepEqual(skipped, ["#ồn-ào"]);
	assert.deepEqual(
		sources.map((s: any) => [s.name, s.on, s.ready]),
		[
			["slack", true, true],
			["google", false, false],
		],
	);
});

test("the profile: checked, in force at once, and schedules follow a new time zone", async (t) => {
	t.after(() => setProfile(TESTER));
	const { managed, get, post } = open();
	const { id } = await managed.schedules.add({
		...{ title: "a", text: "b", asks: true, with_requests: false },
		...{ cron: "0 8 * * *", once_at: null },
	});
	assert.equal((await get("/profile")).owner, "Minh");
	const bad = await post("/profile", { timeZone: "Mars/Base" });
	assert.equal(bad.status, 422);
	assert.match(bad.said, /múi giờ/i);
	assert.equal(me().timeZone, "Asia/Ho_Chi_Minh");

	const moved = await post("/profile", { timeZone: "Europe/Berlin", language: "en", assistant: "Ada" });
	assert.deepEqual([moved.status, moved.restart], [200, false]);
	const { next_at } = (await managed.schedules.get(id))!;
	assert.equal(next_at!.toLocaleTimeString("en-GB", { timeZone: "Europe/Berlin" }), "08:00:00");
	assert.match((await post("/schedules", { title: "x", text: "y", cron: "0 8 * *" })).said, /[a-z]/);
	assert.equal((await post("/profile", { google: [] })).restart, true, "accounts are connected at the start");

	setProfile(DEFAULT);
	assert.ok(await loadProfile(store));
	assert.deepEqual([me().assistant, me().owner, me().google], ["Ada", "Minh", []]);
});

test("costs: every model call counts, by day in Vietnam and by what it was for", async () => {
	const { managed, get } = open();
	const { spending } = managed;
	const usage = (usd: number) => ({
		...{ input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15 },
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: usd },
	});
	await spending.add("slack", { model: "m", usage: usage(0.5) });
	await spending.add("slack", { model: "m", usage: { ...usage(0), totalTokens: 0 } });
	await spending.add("bank", { model: "m", usage: usage(0.25) });
	await pool.query("update spending set at = '2026-12-30T16:59:00Z' where purpose = 'slack'");
	await pool.query("update spending set at = '2026-12-30T17:01:00Z' where purpose = 'bank'");
	assert.deepEqual(await spending.days(3, new Date("2026-12-31T10:00:00Z")), [
		{ day: "2026-12-29", usd: 0, calls: 0, by: {} },
		{ day: "2026-12-30", usd: 0.5, calls: 1, by: { slack: 0.5 } },
		{ day: "2026-12-31", usd: 0.25, calls: 1, by: { bank: 0.25 } },
	]);
	assert.equal((await get("/costs?days=7")).days.length, 7);

	const faux = fauxProvider({ models: [{ id: "m" }] });
	const models = createModels();
	models.setProvider(faux.provider);
	faux.setResponses([fauxAssistantMessage("{}")]);
	const ask = asker(models, faux.getModel(), "k", (answer) => spending.add("check", answer));
	await ask("a", "b");
	const { engine } = setup(store, {
		responses: [fauxAssistantMessage("Chào anh")],
		spent: (purpose, answer) => spending.add(purpose, answer),
	});
	const thread = await store.createThread(null);
	await engine.receive(thread, "k", "chào");
	await engine.idle();
	const { rows } = await pool.query("select purpose, input + output > 0 as counted from spending order by id");
	assert.deepEqual(rows.slice(2), [
		{ purpose: "check", counted: true },
		{ purpose: "owner", counted: true },
	]);
	// What conversations cost before this table was there.
	await pool.query("drop table spending; delete from schema_version where version >= 11");
	await migrate(pool);
	const old = await pool.query("select purpose, model, output > 0 as counted from spending");
	assert.deepEqual(old.rows, [{ purpose: "earlier", model: "m", counted: true }]);
});
