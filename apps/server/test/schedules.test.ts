import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { badCron, moment, nextRun, Scheduler, Schedules, scheduleTool } from "../src/schedules/schedules.ts";
import { Watch, type WatchedAccount } from "../src/schedules/watch.ts";
import { Watchers } from "../src/schedules/watchers.ts";
import type { Store } from "../src/store.ts";
import { mayUse } from "../src/tools.ts";
import { database } from "./helpers.ts";

let store: Store;
let drop: () => Promise<void>;
let schedules: Schedules;
beforeEach(async () => {
	const db = await database();
	({ store, drop } = db);
	schedules = new Schedules(db.pool);
	await schedules.seed();
});
afterEach(() => drop());

const at = (time: string) => new Date(`2026-12-28T${time}+07:00`);

const plan = { title: "Báo cáo", text: "Tóm tắt thư", asks: true, with_requests: false, cron: null, once_at: null };

test("schedules run in Vietnam time, and only patterns that make sense are taken", () => {
	const next = (cron: string) => nextRun({ cron, once_at: null }, at("07:30:00"))!.toISOString();
	assert.equal(next("30 7 * * *"), "2026-12-29T00:30:00.000Z");
	assert.equal(next("0 20 * * 0"), "2027-01-03T13:00:00.000Z");
	for (const good of ["* * * * *", "0,5 8 * * *", "0 8 * * 1-5", "0 9 1 * *"])
		assert.equal(badCron(good), undefined, good);
	for (const bad of ["* * * * * *", "0 0 8 * * *", "2027-01-01T00:00:00", "0 0 30 2 *", "a b c d e", ""])
		assert.ok(badCron(bad), bad);
	assert.equal(moment("2026-12-31 15:00")!.toISOString(), "2026-12-31T08:00:00.000Z");
	for (const bad of ["2026-02-31 15:00", "2026-12-31", "25:00", "2026-12-31 25:00"])
		assert.equal(moment(bad), undefined);
});

test("a new owner gets four sample reports, all off", async () => {
	const all = await schedules.all();
	assert.deepEqual(
		all.map((s) => [s.title, s.paused, s.with_requests]),
		[
			["Bản tin sáng", true, true],
			["Thư chờ trả lời", true, false],
			["Tổng kết ngày", true, false],
			["Kế hoạch tuần", true, false],
		],
	);
	assert.equal(await schedules.seed(), false, "only once");
	assert.deepEqual([...(await store.watching())], []);
});

test("runs what is due once, skips a report that is too late, and leaves paused ones alone", async () => {
	const keys: string[] = [];
	let fail = false;
	const scheduler = new Scheduler(schedules, async (key) => {
		if (fail) throw new Error("no database");
		keys.push(key);
	});
	await scheduler.tick(at("07:30:05"));
	assert.equal(keys.length, 0, "nothing runs until Minh turns it on");

	await schedules.setPaused(1, false, at("07:00:00"));
	await scheduler.tick(at("07:29:59"));
	assert.equal(keys.length, 0);
	await scheduler.tick(at("07:30:05"));
	await scheduler.tick(at("07:30:20"));
	assert.deepEqual(keys, ["schedule:1:2026-12-28T00:30:00.000Z"]);
	await scheduler.tick(new Date("2026-12-29T09:00:00+07:00"));
	assert.equal(keys.length, 1, "an hour late is too late");
	assert.equal((await schedules.get(1))!.next_at!.toISOString(), "2026-12-30T00:30:00.000Z");

	await schedules.runOnce(2);
	await scheduler.tick(at("10:00:00"));
	await scheduler.tick(at("10:00:15"));
	assert.equal(keys.filter((k) => k.startsWith("schedule:2:once:")).length, 1);
	assert.equal((await schedules.get(2))!.paused, true, "a trial run does not turn it on");

	const { id } = await schedules.add({ ...plan, once_at: at("11:00:00") }, at("10:00:00"));
	fail = true;
	await scheduler.tick(at("11:00:05"));
	assert.ok(await schedules.get(id), "tried again");
	fail = false;
	await scheduler.tick(at("15:00:00"));
	assert.equal(keys.at(-1), `schedule:${id}:2026-12-28T04:00:00.000Z`, "asked for once: late is better than never");
	assert.equal(await schedules.get(id), undefined);
});

test("a schedule may run every minute, but does not pile up while the model is busy", async () => {
	const thread = await store.threadAt("t1");
	const { id } = await schedules.add({ ...plan, cron: "* * * * *" }, at("10:00:00"));
	const scheduler = new Scheduler(
		schedules,
		async (key, s) => void (await store.enqueue(thread, key, s.text, "schedule")),
	);
	for (const time of ["10:01:05", "10:02:05", "10:03:05"]) await scheduler.tick(at(time));
	const [first, ...more] = await store.queued(thread);
	assert.equal(more.length, 0);
	assert.equal((await schedules.get(id))!.next_at!.toISOString(), at("10:04:00").toISOString());
	await store.append(thread, { role: "user", content: "x", timestamp: 1 }, { inboxId: first!.id }); // it has started
	await scheduler.tick(at("10:04:05"));
	assert.equal((await store.queued(thread)).length, 1);

	const tool = scheduleTool(schedules, { tool: () => undefined, look: async () => "" });
	const add = async (kind: string) =>
		JSON.stringify(
			await tool.execute("1", { action: "add", title: "Canh", text: "Xem PR", kind, cron: "*/5 * * * *" } as never),
		);
	assert.match(await add("do"), /calls the model about 288 times/);
	assert.doesNotMatch(await add("remind"), /calls the model/);
});

test("what Minh changes while a schedule runs stays", async () => {
	const { id } = await schedules.add({ ...plan, once_at: at("11:00:00") }, at("10:00:00"));
	const scheduler = new Scheduler(schedules, async () => {
		await schedules.change(id, { ...plan, once_at: at("16:00:00") }, at("11:00:01"));
	});
	await scheduler.tick(at("11:00:05"));
	assert.equal((await schedules.get(id))!.next_at!.toISOString(), at("16:00:00").toISOString());
});

test("Linh Chi adds, changes and removes schedules when Minh asks", async () => {
	const tool = scheduleTool(schedules, { tool: () => undefined, look: async () => "" });
	assert.deepEqual([mayUse("owner", tool), mayUse("schedule", tool), mayUse("bank", tool)], [true, false, false]);
	const run = async (args: object) => {
		const { content, isError } = await tool.execute("1", args as never);
		return `${isError ? "LỖI " : ""}${content.map((c) => ("text" in c ? c.text : "")).join("")}`;
	};
	const report = {
		action: "add",
		title: "Báo cáo tuần",
		text: "Viết báo cáo tuần",
		kind: "remind",
		cron: "0 16 * * 5",
	};
	assert.match(
		await run(report),
		/^Added: L5 \| Báo cáo tuần \| lặp lại, cron 0 16 \* \* 5 \| lần tới .*16:00.* \| nhắc nguyên văn/,
	);
	const year = new Date().getFullYear() + 1;
	assert.match(
		await run({ action: "change", id: 5, at: `${year}-03-01 09:00` }),
		/^Changed: L5 \| Báo cáo tuần \| một lần/,
	);
	const changed = (await schedules.get(5))!;
	assert.deepEqual([changed.cron, changed.text, changed.asks], [null, "Viết báo cáo tuần", false]);
	assert.match(await run({ action: "change", id: 1, cron: "0 8 * * *" }), /cron 0 8 \* \* \* \| đang tắt/);
	assert.match(await run({ action: "resume", id: 1 }), /^Turned on: L1 .*lần tới .*08:00/);
	assert.match(await run({ action: "pause", id: 1 }), /^Turned off: L1/);
	for (const bad of [
		{ ...report, cron: "*/30 * * * * *" },
		{ ...report, at: `${year}-03-01 09:00` },
		{ ...report, cron: undefined },
		{ ...report, cron: undefined, at: "2020-01-01 09:00" },
		{ ...report, text: " " },
		{ action: "remove" },
		{ action: "remove", id: 99 },
		{ action: "x", id: 1 },
	])
		assert.match(await run(bad), /^LỖI /, JSON.stringify(bad));
	assert.match(await run({ action: "remove", id: 5 }), /^Deleted: L5/);
	assert.equal((await run({ action: "list" })).split("\n").length, 4);
});

test("sources are followed only while they are on, each at its own pace", async () => {
	const seen: string[] = [];
	const watchers = new Watchers(store, {
		slack: { check: async () => void seen.push("slack"), off: async () => void seen.push("slack off") },
		google: {
			check: async () => {
				seen.push("google");
				throw new Error("Google is down");
			},
		},
	});
	const round = async (seconds: number) => {
		seen.length = 0;
		await watchers.tick(at("08:00:00").getTime() + seconds * 1000);
		await watchers.idle();
		return seen.toSorted();
	};
	assert.deepEqual(await round(0), ["slack off"]);
	await store.setWatching("slack", true);
	await store.setWatching("google", true);
	assert.deepEqual(await round(15), ["google", "slack"]);
	assert.deepEqual(await round(30), []);
	assert.deepEqual(await round(75), ["slack"]);
	assert.deepEqual(await round(315), ["google", "slack"], "a failure does not end it");
	await store.setWatching("slack", false);
	assert.deepEqual(await round(330), ["slack off"]);
});

test("the watcher reports changes once and survives an account failure", async () => {
	const now = at("08:00:00");
	const event = (id: string, start: string, end: string, more = {}) => ({
		id,
		etag: `v-${id}`,
		start: { dateTime: `2026-12-28T${start}:00+07:00` },
		end: { dateTime: `2026-12-28T${end}:00+07:00` },
		...more,
	});
	const data = {
		mail: [{ id: "m1" }] as { id: string }[],
		work: [event("a", "09:00", "10:00")] as object[],
		home: [event("b", "11:00", "12:00")] as object[],
	};
	let broken = false;
	const urls: URL[] = [];
	const account = (name: "work" | "home", mail: boolean): WatchedAccount => ({
		name,
		mail,
		calendar: true,
		fetch: async (address) => {
			const url = new URL(address);
			urls.push(url);
			if (broken && name === "work") return new Response(null, { status: 503 });
			if (url.host === "gmail.googleapis.com") return Response.json({ messages: data.mail });
			// Two pages, one event each.
			const page = Number(url.searchParams.get("pageToken") ?? 0);
			return Response.json({
				items: data[name].slice(page, page + 1),
				...(page + 1 < data[name].length ? { nextPageToken: String(page + 1) } : {}),
			});
		},
	});
	const watch = new Watch(store, [account("work", true), account("home", false)]);
	const check = async (time = now) => {
		const alerts = await watch.check(time);
		await watch.save();
		return alerts;
	};
	assert.deepEqual(await check(), [], "the first check is a silent baseline");
	assert.deepEqual(await check(), []);

	data.mail.push({ id: "m2" });
	data.home.push(event("c", "09:30", "10:30"), event("d", "09:00", "09:30", { transparency: "transparent" }));
	assert.deepEqual(await check(), [
		"work: có thư quan trọng mới.",
		"Lịch mới hoặc thay đổi: home 09:30 28/12",
		"Lịch mới hoặc thay đổi: home 09:00 28/12",
		"Trùng lịch: work 09:00 28/12 và home 09:30 28/12",
	]);
	assert.deepEqual(await check(), []);

	broken = true;
	assert.deepEqual(await check(), ["Không kiểm tra được tài khoản work: Error"]);
	assert.deepEqual(await check(), []);
	broken = false;
	assert.deepEqual(
		await check(),
		["Tài khoản work đã kiểm tra lại được."],
		"a failure does not look like cancelled events",
	);

	assert.deepEqual(await check(at("08:50:00")), ["Sắp họp: work 09:00 28/12", "Sắp họp: home 09:00 28/12"]);
	data.home = data.home.slice(0, 1);
	assert.deepEqual(await check(at("08:51:00")), ["Sự kiện đã huỷ hoặc đổi giờ trong lịch home"]);
	assert.ok(urls.every((u) => ["gmail.googleapis.com", "www.googleapis.com"].includes(u.host)));
	const saved = JSON.stringify(await store.setting("watch"));
	assert.doesNotMatch(saved, /summary|subject/i);
});
