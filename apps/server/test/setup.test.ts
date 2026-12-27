import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { inspect } from "node:util";
import type pg from "pg";
import { type Connection, lockSingleInstance, migrate } from "../src/db.ts";
import { errorKind } from "../src/log.ts";
import type { Profile } from "../src/profile.ts";
import { messages } from "../src/schema.ts";
import type { Store } from "../src/store.ts";
import { database } from "./helpers.ts";

let store: Store;
let db: Connection;
let pool: pg.Pool;
let drop: () => Promise<void>;
let secrets: string;
beforeEach(async () => {
	({ db, store, pool, drop } = await database());
	secrets = mkdtempSync(join(tmpdir(), "setup-"));
});
afterEach(async () => {
	rmSync(secrets, { recursive: true });
	await drop();
});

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

test("tables are not made or changed under a running app, and only once", async () => {
	await pool.query("drop schema public cascade; create schema public; drop schema drizzle cascade");
	const unlock = await lockSingleInstance(db, () => {});
	await assert.rejects(migrate(db), /đang dùng database/);
	await migrate(db, true);
	await migrate(db);
	unlock();
	assert.deepEqual(await store.setting("x"), undefined);
});

test("a query that fails does not repeat what people wrote", async () => {
	const failed = await store.db
		.insert(messages)
		.values({ thread_id: "none", epoch: 0, payload: { role: "user", content: "bí mật", timestamp: 0 } })
		.catch((error: Error & { code?: string }) => error);
	assert.ok(failed instanceof Error);
	assert.equal(errorKind(failed), "error:23503");
	assert.doesNotMatch(`${inspect(failed)}`, /bí mật/);
});
