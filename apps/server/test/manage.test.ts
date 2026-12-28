import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { AccountStore } from "../src/accounts/account-store.ts";
import { Accounts } from "../src/accounts/accounts.ts";
import { Vault } from "../src/accounts/vault.ts";
import { Scripts } from "../src/box/scripts.ts";
import { createHttp } from "../src/channels/http.ts";
import type { Managed } from "../src/channels/manage.ts";
import type { Connection } from "../src/db.ts";
import { DeskStore } from "../src/desk/desk-store.ts";
import { SINCE } from "../src/desk/intake.ts";
import { BadChoice } from "../src/engine/ai.ts";
import { asker } from "../src/engine/ask.ts";
import { Memory } from "../src/memory/memory.ts";
import { Search } from "../src/memory/search.ts";
import { Pause } from "../src/pause.ts";
import { definePlugin } from "../src/plugin.ts";
import { DEFAULT, loadProfile, me, setProfile } from "../src/profile.ts";
import { Schedules } from "../src/schedules/schedules.ts";
import { Skills } from "../src/skills.ts";
import { Spending } from "../src/spending.ts";
import type { Store } from "../src/store.ts";
import { database, setup } from "./helpers.ts";
import { TESTER } from "./profile.ts";

let store: Store;
let db: Connection;
let sql: Awaited<ReturnType<typeof database>>["sql"];
let drop: () => Promise<void>;
let secrets: string;
beforeEach(async () => {
	({ db, store, sql, drop } = await database());
	secrets = mkdtempSync(join(tmpdir(), "manage-"));
});
afterEach(async () => {
	rmSync(secrets, { recursive: true });
	await drop();
});

const chat = definePlugin({
	api: 1,
	id: "chat",
	title: "Chat",
	about: { en: "Talks", vi: "Trò chuyện" },
	version: 1,
	fields: [
		{ key: "server", type: "url", label: { en: "Server", vi: "Máy chủ" } },
		{ key: "key", type: "secret", label: { en: "Key", vi: "Khoá" }, pattern: /k-\S+/ },
	],
	open: () => ({
		inbox: { service: "Chat" } as never,
		webhooks: { ping: { secret: "s".repeat(32), read: () => undefined } },
	}),
});

const TOKEN = "t".repeat(40);
function open(over: Partial<Managed> = {}) {
	const { engine } = setup(store);
	const accountStore = new AccountStore(db);
	const accounts = new Accounts({
		store: accountStore,
		vault: new Vault(secrets),
		plugins: [chat],
		assistant: () => undefined as never,
	});
	const managed: Managed = {
		store,
		schedules: new Schedules(db),
		memory: new Memory(db),
		search: new Search(db),
		link: async (source) => `https://chat/${source.message_ts}`,
		habits: new DeskStore(db),
		scripts: new Scripts(db),
		skills: new Skills("/nowhere"),
		spending: new Spending(db),
		ai: { writer: { name: "M" }, info: () => ({ mode: "off" }), change: async () => {} } as never,
		accounts,
		accountStore,
		pause: { since: () => undefined, set: async () => {} },
		...over,
	};
	const config = { host: "", port: 0, access: undefined, origins: [], apiToken: TOKEN };
	const http = createHttp(config, { engine, store, mainThread: async () => "t", managed });
	const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	const get = async (path: string) => (await http.request(`/api${path}`, { headers })).json() as Promise<any>;
	const post = async (path: string, body: object = {}) => {
		const r = await http.request(`/api${path}`, { method: "POST", headers, body: JSON.stringify(body) });
		return { ...((await r.json()) as any), status: r.status } as Record<string, any>;
	};
	return { http, managed, get, post };
}

test("everything can be paused, which survives a restart", async () => {
	const pause = await Pause.open(store);
	const { get, post } = open({ pause: { since: () => pause.since, set: (on) => pause.set(on) } });
	assert.deepEqual(await get("/pause"), { since: null });
	assert.equal((await post("/pause", { on: "yes" })).status, 400);
	const { since } = await post("/pause", { on: true });
	assert.ok(Date.parse(since) > 0);
	await pause.set(true, new Date(0));
	const again = await Pause.open(store);
	assert.deepEqual([again.on, again.since!.toISOString()], [true, since], "since the first time");
	assert.equal((await post("/pause", { on: false })).since, null);
	assert.equal((await Pause.open(store)).on, false);
});

test("nothing here opens without the key", async () => {
	const { http } = open();
	for (const path of [
		"/schedules",
		"/memory",
		"/heard",
		"/scripts",
		"/skills",
		"/settings",
		"/models",
		"/costs",
		"/profile",
		"/plugins",
		"/accounts",
	])
		assert.equal((await http.request(`/api${path}`)).status, 403, path);
	const body = { method: "POST", headers: { "content-type": "application/json" }, body: "{}" };
	for (const path of [
		"/schedules",
		"/schedules/1/run",
		"/notes/1/remove",
		"/heard/1/remove",
		"/accounts",
		"/accounts/chat/sign-in",
		"/profile",
		"/models",
	])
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
	sql("update schedules set once_at = unixepoch() * 1000 - 3600000 where id = ?", added.id);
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

	const page = managed.habits.createTopic("Trang thanh toán", "");
	const daily = { kind: "remind", title: "Nhắc", text: "Uống nước", cron: "0 8 * * *" };
	const inChannel = await post("/schedules", { ...daily, topic: page.id });
	assert.equal(inChannel.topic, page.id);
	managed.habits.closeTopic(page.id);
	assert.equal((await post("/schedules", { ...daily, topic: page.id })).status, 422, "closed");
	assert.equal((await post("/schedules", { ...daily, topic: "1" })).status, 422);
	assert.equal((await post(`/schedules/${inChannel.id}`, { ...daily, topic: page.id })).status, 200, "it was there");
	assert.equal((await post(`/schedules/${inChannel.id}`, { ...daily, topic: null })).status, 200);
	assert.equal((await managed.schedules.get(inChannel.id))!.topic_id, null);
});

test("memory: notes pass the guard, a changed one replaces the old, habits can be taught", async () => {
	const { get, post } = open();
	const { memory } = open().managed;
	const first = (await memory.add({ content: "Sở thích: Anh thích trà", detail: "Ô long", aliases: "tea, đồ uống" }))!;
	const refused = await post("/notes", { content: "Dự án: mật khẩu là hoahong" });
	assert.equal(refused.status, 422);
	assert.match(refused.said, /mật/);
	assert.equal((await post("/notes", { content: "Sở thích: Anh thích cà phê", replaces: first })).status, 200);
	assert.equal((await post("/notes", { content: "Sở thích: Anh thích nước", replaces: first })).status, 404);
	const { notes } = await get("/memory");
	assert.deepEqual(
		notes.map((n: any) => [n.content, n.detail]),
		[["Sở thích: Anh thích cà phê", "Ô long"]],
	);
	const same = { content: "Sở thích: Anh thích cà phê", replaces: notes[0].id };
	assert.equal((await post("/notes", { ...same, detail: "Mật khẩu là hoahong" })).status, 200, "Minh wrote it");
	assert.equal((await get("/memory")).notes[0].shown, "Mật khẩu là [đã ẩn]");
	assert.equal((await post("/notes", { ...same, detail: "Không đường" })).status, 200);
	assert.deepEqual(
		(await get("/memory")).notes.map((n: any) => [n.id, n.detail]),
		[[notes[0].id, "Không đường"]],
		"only the longer part changed",
	);
	const rows = sql("select aliases from notes where id = ?", notes[0].id);
	assert.equal(rows[0].aliases, "tea, đồ uống", "still found by the same words");
	const twin = (await memory.add({ content: "Sở thích: Anh thích bia" }))!;
	await post("/notes", { content: "Sở thích: Anh thích cà phê", replaces: twin });
	assert.equal((await get("/memory")).notes.length, 1, "changed into one that is there already");
	assert.equal((await post(`/notes/${notes[0].id}/remove`)).status, 200);
	assert.deepEqual((await get("/memory")).notes, []);

	assert.equal((await post("/habits", { subject: "An", rule: " " })).status, 422);
	await post("/habits", { subject: "An", rule: "gọi là em" });
	const asked = await new DeskStore(db).addHabit("", "bỏ qua bot", "proposed");
	assert.equal((await post(`/habits/${asked.id}`, { rule: "khác" })).status, 404, "answered with its buttons instead");
	const [taught, proposed] = (await get("/memory")).habits;
	assert.deepEqual([taught.subject, taught.proposed, proposed.proposed], ["An", false, true]);
	await post(`/habits/${taught.id}`, { subject: "An", rule: "gọi là An" });
	assert.deepEqual(await new DeskStore(db).habitLines(), ["An: gọi là An"]);
	assert.equal((await post(`/habits/${taught.id}/remove`)).status, 200);
	assert.equal((await get("/memory")).habits.length, 1);
});

test("what others said can be looked through and removed", async () => {
	const { get, post } = open();
	const desk = new DeskStore(db);
	const place = { key: "chat:C1", account: "chat", channel: "C1", thread_ts: null, kind: "channel" } as const;
	desk.markNew(place, "1.0", new Date(1000));
	const fact = {
		...{ aliases: "", said_by: "An", place_key: "chat:C1", place_label: "#chung", account: "chat", channel: "C1" },
		...{ thread_ts: null, message_ts: "1.0", said_at: new Date(1000) },
	};
	assert.equal(desk.addHeard({ ...fact, content: "Dùng pnpm" }), true);
	assert.equal(desk.addHeard({ ...fact, content: "dùng PNPM" }), false);
	desk.addHeard({ ...fact, content: "Họp thứ Hai" });
	assert.equal((await get("/heard")).heard.length, 2);
	const { heard, total } = await get("/heard?q=pnpm");
	assert.deepEqual([total, heard[0].content, heard[0].by, heard[0].link], [1, "Dùng pnpm", "An", "https://chat/1.0"]);
	assert.equal((await post(`/heard/${heard[0].id}/remove`)).status, 200);
	assert.equal((await post(`/heard/${heard[0].id}/remove`)).status, 404);
	assert.equal((await get("/heard")).total, 1);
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

test("accounts: added from the plugin's form, keys never shown, followed, changed and removed", async () => {
	const { get, post } = open();
	const [plugin] = (await get("/plugins")).plugins;
	assert.deepEqual(
		[plugin.about, plugin.fields.map((f: any) => f.label), plugin.app],
		["Trò chuyện", ["Máy chủ", "Khoá"], null],
	);
	const fields = { server: "https://chat.example/", key: "k-secret" };
	assert.match((await post("/accounts", { plugin: "chat", fields: { ...fields, key: "x" } })).said, /Khoá/);
	assert.equal((await post("/accounts", { plugin: "nothing", fields })).status, 422);
	assert.deepEqual(await post("/accounts", { plugin: "chat", fields }), { id: "chat", status: 201 });
	assert.equal((await post("/accounts", { plugin: "chat", fields })).status, 422, "the second one needs a name");
	assert.equal((await post("/accounts", { plugin: "chat", name: "Work!", fields })).status, 422);
	assert.equal((await post("/accounts", { plugin: "chat", name: "work", title: "Công ty", fields })).id, "chat-work");

	const { accounts } = await get("/accounts");
	assert.doesNotMatch(JSON.stringify(accounts), /k-secret|ssssss/);
	assert.deepEqual(
		accounts.map((a: any) => [a.id, a.title, a.state, a.settings, a.secrets, a.following, a.webhooks]),
		[
			["chat", "Chat", "ready", { server: fields.server }, ["key"], false, ["/webhooks/chat/ping"]],
			["chat-work", "Công ty", "ready", { server: fields.server }, ["key"], false, ["/webhooks/chat-work/ping"]],
		],
	);
	assert.equal(readFileSync(join(secrets, "accounts/chat-work/key"), "utf8").trim(), "k-secret");

	const store = new AccountStore(db);
	await store.setState("chat", SINCE, "2020-01-01T00:00:00Z");
	assert.equal((await post("/accounts/chat/following", { on: true })).status, 200);
	assert.equal(await store.state("chat", SINCE), null, "what was written while it was off stays unread");
	assert.equal((await post("/accounts/other/following", { on: true })).status, 404);
	await post("/accounts/chat/skipped", { name: " #Ồn-ào ", on: true });
	await post("/accounts/chat/skipped", { name: "Bình", on: true });
	await post("/accounts/chat/skipped", { name: "bình", on: false });
	const [first, second] = (await get("/accounts")).accounts;
	assert.deepEqual([first.following, first.skipped, second.following, second.skipped], [true, ["#ồn-ào"], false, []]);

	assert.equal((await post("/accounts/chat", { fields: { server: "file:///x" } })).status, 422);
	assert.equal((await post("/accounts/chat", { tools: { a: "write" } })).status, 400);
	assert.equal(
		(await post("/accounts/chat", { fields: { server: "https://new.example" }, enabled: false })).status,
		200,
	);
	const changed = (await get("/accounts")).accounts[0];
	assert.deepEqual([changed.state, changed.settings.server, changed.secrets], ["off", "https://new.example/", ["key"]]);
	assert.equal((await post("/accounts/chat/sign-in")).status, 422, "it has none");
	assert.equal((await post("/accounts/chat/remove")).status, 200);
	assert.deepEqual(
		(await get("/accounts")).accounts.map((a: any) => a.id),
		["chat-work"],
	);
	assert.throws(() => readFileSync(join(secrets, "accounts/chat/key")));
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
	assert.equal(moved.status, 200);
	const { next_at } = (await managed.schedules.get(id))!;
	assert.equal(next_at!.toLocaleTimeString("en-GB", { timeZone: "Europe/Berlin" }), "08:00:00");
	assert.match((await post("/schedules", { title: "x", text: "y", cron: "0 8 * *" })).said, /[a-z]/);

	setProfile(DEFAULT);
	assert.ok(await loadProfile(store));
	assert.deepEqual([me().assistant, me().owner], ["Ada", "Minh"]);
});

test("costs: every model call counts, by day in Vietnam and by what it was for", async () => {
	const { managed, get } = open();
	const { spending } = managed;
	const usage = (usd: number) => ({
		...{ input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15 },
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: usd },
	});
	await spending.add("requests", { model: "m", usage: usage(0.5) });
	await spending.add("requests", { model: "m", usage: { ...usage(0), totalTokens: 0 } });
	await spending.add("event", { model: "m", usage: usage(0.25) });
	sql("update spending set at = unixepoch('2026-12-30T16:59:00Z') * 1000 where purpose = 'requests'");
	sql("update spending set at = unixepoch('2026-12-30T17:01:00Z') * 1000 where purpose = 'event'");
	assert.deepEqual(await spending.days(3, new Date("2026-12-31T10:00:00Z")), [
		{ day: "2026-12-29", usd: 0, calls: 0, by: {} },
		{ day: "2026-12-30", usd: 0.5, calls: 1, by: { requests: 0.5 } },
		{ day: "2026-12-31", usd: 0.25, calls: 1, by: { event: 0.25 } },
	]);
	assert.equal((await get("/costs?days=7")).days.length, 7);

	const faux = fauxProvider({ models: [{ id: "m" }] });
	const models = createModels();
	models.setProvider(faux.provider);
	faux.setResponses([fauxAssistantMessage("{}")]);
	const ask = asker(models, faux.getModel(), { apiKey: "k" }, (answer) => spending.add("check", answer));
	await ask("a", "b");
	const { engine } = setup(store, {
		responses: [fauxAssistantMessage("Chào anh")],
		spent: (purpose, answer) => spending.add(purpose, answer),
	});
	const thread = await store.createThread(null);
	await engine.receive(thread, "k", "chào");
	await engine.idle();
	const rows = sql("select purpose, input + output > 0 as counted from spending order by id");
	assert.deepEqual(rows.slice(2), [
		{ purpose: "check", counted: 1 },
		{ purpose: "owner", counted: 1 },
	]);
});

test("models: a choice is checked for its form, and what is wrong with it is said", async () => {
	const changes: unknown[] = [];
	const ai = {
		writer: { name: "M" },
		info: () => ({ mode: "off" }),
		change: async (change: { model: string }) => {
			if (change.model === "bad") throw new BadChoice("Không có");
			changes.push(change);
		},
		add: async (...given: object[]) => void changes.push(given),
		setAccess: async (...given: object[]) => void changes.push(given),
		test: async (id: string) => {
			changes.push(`test ${id}`);
			return ["M"];
		},
		drop: async (id: string) => void changes.push(`drop ${id}`),
	} as never;
	const { get, post } = open({ ai });
	assert.deepEqual([(await get("/settings")).model, (await get("/models")).mode], ["M", "off"]);
	const choice = { part: "decider", provider: "openai", model: "gpt-6-luna", mode: "on" };
	const change = { ...choice, key: " k ", details: { account: " a " } };
	assert.equal((await post("/models", change)).status, 200);
	assert.deepEqual(changes, [{ ...choice, key: "k", details: { account: "a" } }]);
	const bad = await post("/models", { ...change, model: "bad" });
	assert.deepEqual([bad.status, bad.said], [422, "Không có"]);
	for (const [path, sent] of [
		["", { key: " k ", details: { account: " a " } }],
		["/test", {}],
		["/remove", {}],
	] as const)
		assert.equal((await post(`/models/providers/openai${path}`, sent)).status, 200);
	assert.deepEqual(changes.splice(1), [
		["openai", { key: "k", details: { account: "a" } }],
		"test openai",
		"drop openai",
	]);
	const second = { provider: "openai", key: "k", name: " công ty " };
	assert.equal((await post("/models/providers", second)).status, 200);
	assert.deepEqual(changes.splice(1), [["openai", { key: "k", details: {}, name: "công ty" }]]);
	assert.equal((await post("/models/providers", { ...second, name: 5 })).status, 400);
	assert.equal((await post("/models/providers/openai", { key: 5 })).status, 400);
	for (const wrong of [
		{ part: "x" },
		{ mode: "try" },
		{ key: 5 },
		{ model: undefined },
		{ details: "a" },
		{ details: { account: 5 } },
	])
		assert.equal((await post("/models", { ...change, ...wrong })).status, 400, JSON.stringify(wrong));
});
