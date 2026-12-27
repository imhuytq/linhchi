import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { inspect } from "node:util";
import { type Connection, connect, lockSingleInstance, migrate } from "../src/db.ts";
import { DeskStore } from "../src/desk/desk-store.ts";
import { errorKind } from "../src/log.ts";
import type { Profile } from "../src/profile.ts";
import { messages } from "../src/schema.ts";
import { Store } from "../src/store.ts";
import { database } from "./helpers.ts";

let store: Store;
let db: Connection;
let file: string;
let sql: Awaited<ReturnType<typeof database>>["sql"];
let drop: () => Promise<void>;
let secrets: string;
beforeEach(async () => {
	({ db, store, file, sql, drop } = await database());
	secrets = mkdtempSync(join(tmpdir(), "setup-"));
});
afterEach(async () => {
	rmSync(secrets, { recursive: true });
	await drop();
});

/** Runs npm run setup as a new owner would, answering line by line. */
async function run(answers: string[], ...args: string[]): Promise<{ code: number | null; out: string }> {
	const child = spawn(process.execPath, [join(import.meta.dirname, "../src/cli/setup.ts"), ...args], {
		env: { ...process.env, LINHCHI_DATABASE: file, LINHCHI_SECRETS: secrets, NODE_OPTIONS: "" },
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
	const rows = sql("select title, paused, next_at from schedules order by id");
	assert.equal(rows.length, 4);
	assert.ok(rows.every((r) => r.paused && r.next_at === null));
	assert.equal(rows[0].title, "Morning brief");
});

test("a second round keeps what is there; a file can answer instead; what is wrong changes nothing", async () => {
	const answers = join(secrets, "p.json");
	const write = (body: unknown) => writeFileSync(answers, typeof body === "string" ? body : JSON.stringify(body));
	write({ owner: "Bình", assistant: "Mai", language: "vi", timeZone: "Asia/Ho_Chi_Minh" });
	assert.equal((await run([], answers)).code, 0);
	const token = secret("api-token");
	assert.equal((await profile())!.owner, "Bình");
	for (const bad of ["not json", "[]", { opens: "19:00", closes: "18:00" }, { language: "xx" }]) {
		write(bad);
		assert.equal((await run([], answers)).code, 1, JSON.stringify(bad));
	}
	writeFileSync(join(secrets, "anthropic-api-key"), KEY);
	const { code, out } = await run(["", "", "", "", "chị", "", "", "", ""]);
	assert.equal(code, 0, out);
	const saved = (await profile())!;
	assert.deepEqual([saved.assistant, saved.owner, saved.calls.owner], ["Mai", "Bình", "chị"]);
	assert.equal(secret("api-token"), token);
	assert.equal(secret("anthropic-api-key"), KEY);
	assert.equal(sql("select 1 from schedules").length, 4);

	const stopped = await run(["en", "Someone else"]);
	assert.equal(stopped.code, 1, "input that ends early saves nothing");
	assert.equal((await profile())!.assistant, "Mai");
});

test("a file can also list the accounts, whose keys may be there already", async () => {
	mkdirSync(join(secrets, "accounts/telegram"), { recursive: true });
	writeFileSync(join(secrets, "accounts/telegram/token"), BOT);
	const answers = join(secrets, "p.json");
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
	writeFileSync(answers, JSON.stringify({ owner: "Bình", language: "vi", timeZone: "Asia/Ho_Chi_Minh", accounts }));
	const { code, out } = await run([], answers);
	assert.equal(code, 1, "one of them is wrong");
	assert.match(out, /google-bad: /);
	const all = () =>
		sql("select id, title, settings, following from accounts order by id").map((row) => ({
			...row,
			settings: JSON.parse(row.settings),
		}));
	const right = [
		{ id: "google-work", title: "Công ty", settings: { email: "a@b.c", groups: ["gmail"] }, following: 1 },
		{ id: "telegram", title: "Telegram", settings: { owner_id: 1001 }, following: 0 },
	];
	assert.deepEqual(all(), right);
	await run([], answers);
	assert.deepEqual(all(), right, "a second time changes nothing");
});

test("tables are not made or changed under a running app, and only one app runs", async () => {
	const empty = connect(join(secrets, "new/other.db"));
	const unlock = lockSingleInstance(empty);
	assert.throws(() => lockSingleInstance(empty), /đang dùng database/);
	assert.throws(() => migrate(empty), /đang dùng database/);
	migrate(empty, true);
	migrate(empty);
	unlock();
	lockSingleInstance(empty)();
	assert.equal(await new Store(empty).setting("x"), undefined);
	empty.$client.close();
	assert.equal(statSync(join(secrets, "new")).mode & 0o777, 0o700);
	assert.equal(statSync(join(secrets, "new/other.db")).mode & 0o777, 0o600);
});

test("a query that fails does not repeat what people wrote", async () => {
	const failed = await store.db
		.insert(messages)
		.values({ thread_id: "none", epoch: 0, payload: { role: "user", content: "bí mật", timestamp: 0 } })
		.catch((error: Error) => error);
	assert.ok(failed instanceof Error);
	assert.equal(errorKind(failed), "SqliteError:SQLITE_CONSTRAINT_FOREIGNKEY");
	assert.doesNotMatch(`${inspect(failed)}`, /bí mật/);
});

test("changes made together are made as a whole or not at all", () => {
	const desk = new DeskStore(db);
	const failing = () =>
		desk.atomically((inside) => {
			inside.createTopic("A", "");
			throw new Error("stop");
		});
	assert.throws(failing, /stop/);
	assert.throws(() => desk.atomically(async (inside) => inside.createTopic("B", "")), /promise/);
	assert.deepEqual(sql("select title from topics"), []);
});
