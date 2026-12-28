import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { DeskStore } from "../src/desk/desk-store.ts";
import { badCron, moment, nextRun, Scheduler, Schedules, scheduleTool } from "../src/schedules/schedules.ts";
import type { Store } from "../src/store.ts";
import { mayUse } from "../src/tools.ts";
import { database } from "./helpers.ts";

let store: Store;
let drop: () => Promise<void>;
let schedules: Schedules;
let desk: DeskStore;
beforeEach(async () => {
	const db = await database();
	({ store, drop } = db);
	schedules = new Schedules(db.db);
	desk = new DeskStore(db.db);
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
	assert.deepEqual([mayUse("owner", tool), mayUse("schedule", tool), mayUse("event:x", tool)], [true, false, false]);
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

test("while everything is paused, repeated runs are left out and what was asked for once waits", async () => {
	const keys: string[] = [];
	let paused = true;
	const scheduler = new Scheduler(
		schedules,
		async (key) => void keys.push(key),
		() => paused,
	);
	const daily = await schedules.add({ ...plan, cron: "0 10 * * *" }, at("09:00:00"));
	const once = await schedules.add({ ...plan, once_at: at("10:00:00") }, at("09:00:00"));
	await schedules.runOnce(1);
	await scheduler.tick(at("10:00:05"));
	assert.equal(keys.length, 0);
	assert.equal((await schedules.get(daily.id))!.next_at!.toISOString(), "2026-12-29T03:00:00.000Z");
	const tool = scheduleTool(schedules, { tool: () => undefined, look: async () => "" }, { paused: () => paused });
	assert.match(JSON.stringify(await tool.execute("1", { action: "list" } as never)), /paused everything/);
	assert.match(JSON.stringify(await tool.execute("1", { action: "run", id: 2 } as never)), /Đang tạm dừng tất cả/);

	paused = false;
	await scheduler.tick(at("12:00:00"));
	assert.deepEqual(
		keys.map((k) => k.split(":")[1]),
		["1", String(once.id)],
	);
});

test("a schedule can send its results to a channel", async () => {
	const { id: page } = desk.createTopic("Trang thanh toán", "");
	const { id: old } = desk.createTopic("Cũ", "");
	desk.closeTopic(old);
	const tool = scheduleTool(schedules, { tool: () => undefined, look: async () => "" }, { channels: desk });
	const run = async (args: object) => JSON.stringify(await tool.execute("1", args as never));
	const add = { action: "add", title: "Nhắc", text: "Xem lại", kind: "remind", cron: "0 9 * * *" };
	assert.match(await run({ ...add, channel: "trang thanh toán" }), /kết quả vào kênh Trang thanh toán/);
	for (const channel of ["Cũ", "Không có"]) assert.match(await run({ ...add, channel }), /no open channel/);
	assert.equal((await schedules.get(5))!.topic_id, page);
	await run({ action: "change", id: 5, title: "Nhắc lại" });
	assert.equal((await schedules.get(5))!.topic_id, page, "stays unless it is named");
	desk.closeTopic(page);
	assert.doesNotMatch(await run({ action: "list" }), /kết quả vào kênh/);
	await run({ action: "change", id: 5, channel: "" });
	assert.equal((await schedules.get(5))!.topic_id, null);
});
