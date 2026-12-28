import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { AccountStore } from "../src/accounts/account-store.ts";
import { Accounts } from "../src/accounts/accounts.ts";
import { Channels } from "../src/accounts/channels.ts";
import { CodeHosts } from "../src/accounts/code-hosts.ts";
import { Following, follow } from "../src/accounts/following.ts";
import { Vault } from "../src/accounts/vault.ts";
import type { Connection } from "../src/db.ts";
import { SINCE } from "../src/desk/intake.ts";
import { type CodeHost, definePlugin, type Heard, type Parts, SignInRequired, type Watch } from "../src/plugin.ts";
import type { Store } from "../src/store.ts";
import { database, tool, until } from "./helpers.ts";

let store: Store;
let db: Connection;
let sql: Awaited<ReturnType<typeof database>>["sql"];
let drop: () => Promise<void>;
let secrets: string;
let rows: AccountStore;
let accounts: Accounts;
/** What each account does when it is opened. */
let opening: Record<string, () => Parts>;
let opened: string[];
const plugin = definePlugin({
	api: 1,
	id: "thing",
	title: "Thing",
	about: "x",
	version: 2,
	migrate: (settings, from) => ({ ...settings, from }),
	fields: [{ key: "key", type: "secret", label: "Key" }],
	open(account) {
		opened.push(`${account.id} ${account.secret("key")}`);
		return opening[account.id]?.() ?? { tools: [tool(`${account.name("thing")}__look`, "read")] };
	},
	guide: (all) => `Things: ${all.map((a) => a.name("thing")).join(", ")}`,
});
const make = () =>
	new Accounts({ store: rows, vault: new Vault(secrets), plugins: [plugin], assistant: () => undefined as never });
beforeEach(async () => {
	({ db, store, sql, drop } = await database());
	secrets = mkdtempSync(join(tmpdir(), "accounts-"));
	rows = new AccountStore(db);
	opening = {};
	opened = [];
	accounts = make();
});
afterEach(async () => {
	await accounts.close();
	rmSync(secrets, { recursive: true });
	await drop();
});

test("each account lives by itself: one that fails neither stops the others nor stays down", async () => {
	opening["thing-b"] = () => {
		throw new Error("no network");
	};
	for (const name of ["", "b", "c"]) await accounts.add("thing", name, "", { key: `k${name}` });
	const states = () => ["thing", "thing-b", "thing-c"].map((id) => accounts.state(id));
	assert.deepEqual(states(), ["ready", "down", "ready"]);
	assert.deepEqual(
		accounts.tools().map((t) => [t.name, t.account]),
		[
			["thing__look", "thing"],
			["thing_c__look", "thing-c"],
		],
	);
	assert.deepEqual(accounts.guides(), ["Things: thing, thing_c"]);
	opened = [];
	await accounts.tick();
	assert.deepEqual(opened, [], "not at once again");
	delete opening["thing-b"];
	await accounts.tick(Date.now() + 61_000);
	assert.deepEqual([states(), opened], [["ready", "ready", "ready"], ["thing-b kb"]]);

	opening["thing-c"] = () => {
		throw new SignInRequired("thing-c");
	};
	await accounts.change("thing-c", { title: "C" });
	assert.equal(accounts.state("thing-c"), "sign_in");
	await assert.rejects(accounts.change("nobody", {}));

	await Promise.all(["a", "b", "c"].map((tool) => accounts.change("thing", { tools: { [tool]: "off" } })));
	await accounts.change("thing", { tools: { b: null } });
	assert.deepEqual((await rows.get("thing"))!.tools, { a: "off", c: "off" }, "changes at once do not undo each other");
});

test("what another program changes is taken up, and settings of an older version are brought up to date", async () => {
	await accounts.start();
	await rows.add({ id: "thing", plugin: "thing", title: "T", settings: { a: 1 }, version: 1 });
	await rows.add({ id: "thing-new", plugin: "thing", title: "T", settings: {}, version: 3 });
	await rows.add({ id: "lost", plugin: "lost", title: "T", settings: {}, version: 1 });
	await accounts.tick();
	assert.deepEqual(
		["thing", "thing-new", "lost"].map((id) => accounts.state(id)),
		["setup", "newer", "unknown"],
	);
	assert.deepEqual((await rows.get("thing"))!.settings, { a: 1, from: 1 });
	await new Vault(secrets).setSecret("thing", "key", "k");
	await accounts.tick();
	assert.equal(accounts.state("thing"), "ready", "the key was put in place meanwhile");
	await rows.change("thing", { enabled: false });
	await accounts.tick();
	assert.deepEqual([accounts.state("thing"), accounts.open()], ["off", []]);
});

test("removing an account takes its keys, and leaves conversations and work without a place", async () => {
	await accounts.add("thing", "", "", { key: "k" });
	const thread = await store.threadAt("thing:77:1");
	const other = await store.threadAt("thing-b:77:1");
	sql("insert into topics (title, state, card_home, card_ref) values ('A', 'proposed', 'thing:77:1', '5')");
	sql("insert into copies values ('item:1', 'thing:77:1', '6'), ('item:2', 'thing-b:77:1', '7')");
	await rows.setState("thing", "x", 1);
	await accounts.remove("thing");
	assert.equal(await new Vault(secrets).secret("thing", "key"), undefined);
	assert.deepEqual([(await store.thread(thread))!.home, (await store.thread(other))!.home], [null, "thing-b:77:1"]);
	assert.deepEqual({ ...sql("select card_home, card_ref from topics")[0] }, { card_home: null, card_ref: null });
	assert.deepEqual(
		sql("select key from copies").map((c) => c.key),
		["item:2"],
	);
	assert.equal(await rows.state("thing", "x"), undefined);
});

test("channels receive once the app runs, and one that breaks off is opened again", async () => {
	let end: (error: Error) => void = () => {};
	let runs = 0;
	const channel = {
		home: "main",
		run: () => {
			runs++;
			return new Promise<void>((_, reject) => (end = reject));
		},
		deliver: async (home: string, text: string) => void said.push(`${home} ${text}`),
	};
	const said: string[] = [];
	opening.thing = () => ({ channel: channel as never });
	await accounts.add("thing", "", "", { key: "k" });
	const channels = new Channels(() => accounts.having("channel"));
	assert.deepEqual([runs, channels.home, channels.hasBoard], [0, "thing:main", false]);
	accounts.run();
	assert.equal(runs, 1);
	await channels.deliver("thing:a:b", "chào");
	assert.deepEqual(said, ["a:b chào"]);
	await assert.rejects(channels.deliver("thing-b:a", "x"));
	channels.live("thing-b:a").update("nowhere to show it");
	end(new Error("gone"));
	await until(() => accounts.state("thing") === "down");
	assert.equal(channels.home, undefined);
	await accounts.tick(Date.now() + 61_000);
	assert.equal(runs, 2);
});

test("a repository goes to the account that can see it, first to one that may write", async () => {
	const host = (sees: Record<string, "read" | "write">) =>
		({ access: async (repo: string) => sees[repo] }) as unknown as CodeHost;
	const [me, work] = [host({ "a/open": "read", "a/mine": "write" }), host({ "a/open": "write", "a/work": "read" })];
	const hosts = new CodeHosts(() => [
		["me", me],
		["work", work],
	]);
	const pick = async (what: string) => [me, work].indexOf((await hosts.for(what))!);
	assert.deepEqual(
		[await pick("a/open"), await pick("a/mine#5"), await pick("a/work"), await pick("a/none")],
		[1, 0, 1, -1],
	);
	assert.equal(await new CodeHosts(() => []).for("a/b"), undefined);
});

test("followed accounts: silent at first, then each change once, and overlaps across all of them", async () => {
	const said: string[] = [];
	const at = (minute: number) => new Date(Date.parse("2026-12-28T08:00:00Z") + minute * 60_000);
	type Result = Awaited<ReturnType<Watch["check"]>>;
	const found: Record<string, Result | Error> = {};
	for (const id of ["thing", "thing-b"]) {
		opening[id] = () => ({
			watch: {
				everyMinutes: 5,
				check: async () => {
					const result = found[id]!;
					if (result instanceof Error) throw result;
					return result;
				},
			},
		});
		await accounts.add("thing", id === "thing" ? "" : "b", id === "thing" ? "Nhà" : "Công ty", { key: "k" });
	}
	const mail = (id: string) => ({ key: id, version: 1, news: `thư ${id}` });
	const meeting = (id: string, start: number, end: number, version = 1) => ({
		thing: { key: id, version, news: `lịch ${id}`, gone: { text: `huỷ ${id}`, until: at(end).getTime() } },
		busy: { key: id, start: at(start).getTime(), end: at(end).getTime(), label: `họp ${id}` },
	});
	const [a, b] = [meeting("a", 60, 120), meeting("b", 90, 150)];
	found.thing = { things: [mail("1"), a.thing], busy: [a.busy] };
	found["thing-b"] = { things: [], busy: [] };
	const kicked: string[] = [];
	const following = new Following({
		store: rows,
		open: () => accounts.open(),
		desk: { hear: async () => {}, kick: () => void kicked.push("kick"), stop: () => {} },
		notify: async (text) => void said.push(text),
	});
	const round = async (minute: number) => {
		said.length = 0;
		await following.tick(at(minute));
		await following.idle();
		return said.join("\n");
	};
	assert.equal(await round(0), "", "nothing is followed yet");
	assert.equal(await rows.state("thing", "seen"), undefined);
	await follow(rows, "thing", true);
	await follow(rows, "thing-b", true);
	assert.equal(await round(1), "", "the first look only notes what there is");
	found.thing = { things: [mail("1"), mail("2"), a.thing], busy: [a.busy] };
	assert.equal(await round(3), "", "not due yet");
	found["thing-b"] = { things: [b.thing], busy: [b.busy] };
	assert.equal(await round(6), "thư 2\nlịch b\nTrùng lịch: họp a và họp b");
	assert.equal(await round(11), "");
	found.thing = new Error("down");
	assert.match(await round(16), /^Không kiểm tra được tài khoản Nhà/);
	assert.equal(await round(21), "", "said once");
	found.thing = { things: [mail("1"), mail("2"), a.thing], busy: [a.busy] };
	assert.equal(await round(26), "Tài khoản Nhà đã kiểm tra lại được.", "a failure looks like no cancellation");
	found.thing = { things: [mail("2")], busy: [] };
	assert.equal(await round(31), "huỷ a", "mail that is no longer new is no news");
	assert.equal(kicked.length, 0, "nobody writes here");
	await follow(rows, "thing", false);
	found.thing = { things: [mail("9")] };
	assert.equal(await round(60), "");
	await following.stop();
});

test("an inbox that tells by itself is listened to only while it is followed", async () => {
	const heard: string[] = [];
	const log: string[] = [];
	let hear: (message: Heard) => void = () => {};
	const live = {
		start(h: typeof hear) {
			log.push("start");
			hear = h;
		},
		stop: async () => void log.push("stop"),
		since: () => undefined,
	};
	opening.thing = () => ({ inbox: { service: "Chat", live } as never });
	await accounts.add("thing", "", "", { key: "k" });
	const following = new Following({
		store: rows,
		open: () => accounts.open(),
		desk: {
			hear: async (account, m) => void heard.push(`${account} ${m.text}`),
			kick: () => void log.push("kick"),
			stop: () => void log.push("desk off"),
		},
		notify: async () => {},
		paused: () => paused,
	});
	let paused = false;
	const now = Date.now();
	await following.tick(new Date(now));
	await rows.setState("thing", SINCE, "2020-01-01T00:00:00Z");
	await follow(rows, "thing", true);
	assert.equal(await rows.state("thing", SINCE), null, "what was written while it was off stays unread");
	for (const seconds of [15, 30, 76]) await following.tick(new Date(now + seconds * 1000));
	hear({ text: "chào" } as Heard);
	paused = true;
	await following.tick(new Date(now + 80_000));
	paused = false;
	await following.tick(new Date(now + 85_000));
	await follow(rows, "thing", false);
	await following.tick(new Date(now + 90_000));
	const twice = ["stop", "desk off", "start", "stop", "desk off"];
	assert.deepEqual(log, ["desk off", "start", "kick", "kick", ...twice]);
	assert.deepEqual(heard, ["thing chào"]);
});
