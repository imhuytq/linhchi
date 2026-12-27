import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type pg from "pg";
import { lockSingleInstance, MIGRATIONS, migrate } from "../src/db.ts";
import type { Profile } from "../src/profile.ts";
import type { Store } from "../src/store.ts";
import { database } from "./helpers.ts";

let store: Store;
let pool: pg.Pool;
let drop: () => Promise<void>;
let secrets: string;
beforeEach(async () => {
	({ store, pool, drop } = await database());
	secrets = mkdtempSync(join(tmpdir(), "setup-"));
});
afterEach(async () => {
	rmSync(secrets, { recursive: true });
	await drop();
});

const migrationsBefore = (version: number) => MIGRATIONS.slice(0, version - 1);

/** Runs npm run setup as a new owner would, answering line by line. */
async function run(answers: string[], ...args: string[]): Promise<{ code: number | null; out: string }> {
	const child = spawn(process.execPath, [join(import.meta.dirname, "../src/cli/setup.ts"), ...args], {
		env: { ...process.env, DATABASE_URL: pool.options.connectionString, LINHCHI_SECRETS: secrets, NODE_OPTIONS: "" },
	});
	let out = "";
	child.stdout.on("data", (d) => (out += d));
	child.stderr.on("data", (d) => (out += d));
	child.stdin.end(answers.map((a) => `${a}\n`).join(""));
	const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
	return { code, out };
}
const secret = (name: string) => readFileSync(join(secrets, name), "utf8").trim();
const profile = () => store.setting<Profile>("profile");
const KEY = "sk-ant-test-1";
const BOT = `1:${"a".repeat(35)}`;

test("a new owner answers the questions and has a profile, keys and sample schedules", async () => {
	const hours = ["18:00", "09:00", "10:00", "19:00"];
	const { code, out } = await run([
		...["en", "Max", "x<y", "Ada", "Mars/Base", "Europe/Berlin", ...hours],
		...["wrong", KEY],
	]);
	assert.equal(code, 0, out);
	const saved = (await profile())!;
	assert.deepEqual(
		[saved.language, saved.assistant, saved.owner, saved.timeZone, saved.opens, saved.closes],
		["en", "Max", "Ada", "Europe/Berlin", "10:00", "19:00"],
	);
	assert.equal(secret("anthropic-api-key"), KEY);
	assert.equal(statSync(join(secrets, "anthropic-api-key")).mode & 0o777, 0o600);
	assert.match(secret("api-token"), /^[0-9a-f]{64}$/);
	for (const hidden of [KEY, secret("api-token")]) assert.ok(!out.includes(hidden), "keys are not shown");
	assert.match(out, /Connections/);
	const { rows } = await pool.query("select title, paused, next_at from schedules order by id");
	assert.equal(rows.length, 4);
	assert.ok(rows.every((r) => r.paused && r.next_at === null));
	assert.equal(rows[0].title, "Morning brief");
});

test("a second round keeps what is there; a file can answer instead; what is wrong changes nothing", async () => {
	const file = join(secrets, "p.json");
	const write = (body: unknown) => writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
	write({ owner: "Bình", assistant: "Mai", language: "vi", timeZone: "Asia/Ho_Chi_Minh" });
	assert.equal((await run([], file)).code, 0);
	const token = secret("api-token");
	assert.equal((await profile())!.owner, "Bình");
	for (const bad of ["not json", "[]", { opens: "19:00" }, { language: "xx" }]) {
		write(bad);
		assert.equal((await run([], file)).code, 1, JSON.stringify(bad));
	}
	writeFileSync(join(secrets, "anthropic-api-key"), KEY);
	const { code, out } = await run(["", "", "", "", "chị", "", "", "", ""]);
	assert.equal(code, 0, out);
	const saved = (await profile())!;
	assert.deepEqual([saved.assistant, saved.owner, saved.calls.owner], ["Mai", "Bình", "chị"]);
	assert.equal(secret("api-token"), token);
	assert.equal(secret("anthropic-api-key"), KEY);
	assert.equal((await pool.query("select 1 from schedules")).rowCount, 4);

	const stopped = await run(["en", "Someone else"]);
	assert.equal(stopped.code, 1, "input that ends early saves nothing");
	assert.equal((await profile())!.assistant, "Mai");
});

test("a file can also list the accounts, whose keys may be there already", async () => {
	mkdirSync(join(secrets, "accounts/telegram"), { recursive: true });
	writeFileSync(join(secrets, "accounts/telegram/token"), BOT);
	const file = join(secrets, "p.json");
	const accounts = [
		{ plugin: "telegram", fields: { owner_id: 1001 } },
		{
			plugin: "google",
			name: "work",
			title: "Công ty",
			following: true,
			fields: { email: "a@b.c", groups: ["gmail"] },
		},
		{ plugin: "google", name: "bad", fields: { email: "a" } },
	];
	writeFileSync(file, JSON.stringify({ owner: "Bình", language: "vi", timeZone: "Asia/Ho_Chi_Minh", accounts }));
	const { code, out } = await run([], file);
	assert.equal(code, 1, "one of them is wrong");
	assert.match(out, /google-bad: /);
	const all = async () => (await pool.query("select id, title, settings, following from accounts order by id")).rows;
	const right = [
		{ id: "google-work", title: "Công ty", settings: { email: "a@b.c", groups: ["gmail"] }, following: true },
		{ id: "telegram", title: "Telegram", settings: { owner_id: 1001 }, following: false },
	];
	assert.deepEqual(await all(), right);
	await run([], file);
	assert.deepEqual(await all(), right, "a second time changes nothing");
});

test("an older database is brought up to date, not under a running app, and nothing is lost", async () => {
	const old = migrationsBefore(12);
	await pool.query("drop schema public cascade; create schema public");
	await pool.query("create table schema_version (version int primary key)");
	for (const [i, sql] of old.entries()) {
		await pool.query(sql);
		await pool.query("insert into schema_version values ($1)", [i + 1]);
	}
	await pool.query(`
		insert into threads (id, home) values ('00000000-0000-4000-8000-000000000001', 'tg:77:5');
		insert into inbox (thread_id, source_key, text, origin) values ('00000000-0000-4000-8000-000000000001', 'k', 'x', 'bank');
		insert into topics (title, about, home) values ('A', '', 'tg:77:5');
		insert into places (key, channel, kind, handled_ts, latest_ts) values ('C1:9', 'C1', 'channel', '1', '1');
		insert into items (kind, title, summary, excerpt, asked_by, place_key, place_label, channel, message_ts, card_home, card_ref, waits_on)
			values ('ops', 'a', 'b', 'c', 'd', 'C1:9', 'e', 'C1', '1', 'tg:77:5', '3', 'huy');
		insert into settings (key, value) values ('slack_since', '"2026-12-01T00:00:00Z"'), ('slack_skipped', '["ồn"]'), ('watch', '{}');
		insert into watchers (name, enabled) values ('slack', true) on conflict (name) do update set enabled = true`);
	const unlock = await lockSingleInstance(pool, () => {});
	await assert.rejects(migrate(pool), /đang dùng database/);
	unlock();
	await migrate(pool);
	await migrate(pool);
	const one = async (sql: string) => (await pool.query(sql)).rows;
	assert.deepEqual(await one("select home from threads union select home from topics"), [{ home: "telegram:77:5" }]);
	assert.deepEqual(await one("select origin from inbox"), [{ origin: "event:ezbookkeeping" }]);
	assert.deepEqual(
		await one(
			"select i.account, i.waits_on, i.place_key, i.card_home, p.account as at from items i join places p on p.key = i.place_key",
		),
		[{ account: "slack", waits_on: "owner", place_key: "slack:C1:9", card_home: "telegram:77:5", at: "slack" }],
	);
	assert.deepEqual(await one("select id, settings, following from accounts order by id"), [
		{ id: "slack", settings: {}, following: true },
		{ id: "telegram", settings: { owner_id: 77 }, following: false },
	]);
	assert.deepEqual(await one("select key, value from account_state order by key"), [
		{ key: "since", value: "2026-12-01T00:00:00Z" },
		{ key: "skipped", value: ["ồn"] },
	]);
	assert.deepEqual(await one("select key from settings where key like 'slack%' or key = 'watch'"), []);
});
