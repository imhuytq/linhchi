import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type pg from "pg";
import { lockSingleInstance, migrate } from "../src/db.ts";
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
	const google = ["y", "work", "ada@example.com", "gmail calendar", "y", "work", "b@example.com", "files", "n"];
	const hours = ["18:00", "09:00", "10:00", "19:00"];
	const { code, out } = await run([
		...["en", "Max", "x<y", "Ada", "Mars/Base", "Europe/Berlin", ...hours],
		...[...google, "wrong", KEY, BOT, ""],
	]);
	assert.equal(code, 0, out);
	const saved = (await profile())!;
	assert.deepEqual(
		[saved.language, saved.assistant, saved.owner, saved.timeZone, saved.opens, saved.closes],
		["en", "Max", "Ada", "Europe/Berlin", "10:00", "19:00"],
	);
	assert.deepEqual(saved.google, [{ name: "work", email: "ada@example.com", groups: ["gmail", "calendar"] }]);
	assert.deepEqual([secret("anthropic-api-key"), secret("telegram-bot-token")], [KEY, BOT]);
	assert.equal(statSync(join(secrets, "anthropic-api-key")).mode & 0o777, 0o600);
	assert.ok(!existsSync(join(secrets, "telegram-owner-id")));
	assert.match(secret("api-token"), /^[0-9a-f]{64}$/);
	for (const hidden of [KEY, BOT, secret("api-token")]) assert.ok(!out.includes(hidden), "keys are not shown");
	assert.match(out, /npm run connect -- google-work/);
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
	const { code, out } = await run(["", "", "", "", "chị", "", "", "", "k", "", ""]);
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

test("an older database is brought up to date, but not under a running app", async () => {
	await pool.query(`insert into topics (title, about) values ('A', '');
		insert into places (key, channel, kind, handled_ts, latest_ts) values ('C', 'C', 'dm', '1', '1');
		insert into items (kind, title, summary, excerpt, asked_by, place_key, place_label, channel, message_ts)
			values ('ops', 'a', 'b', 'c', 'd', 'C', 'e', 'C', '1'), ('ops', 'a', 'b', 'c', 'd', 'C', 'e', 'C', '2');
		alter table items drop constraint items_waits_on_check;
		update items set waits_on = case message_ts when '1' then 'huy' else 'them' end;
		alter table items alter waits_on set default 'huy', add check (waits_on in ('huy', 'them'));
		delete from schema_version where version = 12`);
	const unlock = await lockSingleInstance(pool, () => {});
	await assert.rejects(migrate(pool), /đang dùng database/);
	unlock();
	await migrate(pool);
	const { rows } = await pool.query("select waits_on from items order by message_ts");
	assert.deepEqual(
		rows.map((r) => r.waits_on),
		["owner", "them"],
	);
	await assert.rejects(pool.query("update items set waits_on = 'huy'"));
	await migrate(pool);
});
