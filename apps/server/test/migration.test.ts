import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { connect, migrate } from "../src/db.ts";
import { DeskStore } from "../src/desk/desk-store.ts";
import { Store } from "../src/store.ts";

const folder = join(import.meta.dirname, "../migrations");
const steps = JSON.parse(readFileSync(join(folder, "meta/_journal.json"), "utf8")).entries as {
	tag: string;
	when: number;
}[];

/** A database as it was after `count` migrations. */
function before(t: { after(fn: () => void): void }, count: number) {
	const place = mkdtempSync(join(tmpdir(), "linhchi-"));
	const db = connect(join(place, "test.db"));
	t.after(() => {
		db.$client.close();
		rmSync(place, { recursive: true });
	});
	const run = (text: string, ...values: unknown[]) => db.$client.prepare(text).run(...values);
	run(
		"create table __drizzle_migrations (id integer primary key autoincrement, hash text not null, created_at numeric)",
	);
	for (const { tag, when } of steps.slice(0, count)) {
		for (const text of readFileSync(join(folder, `${tag}.sql`), "utf8").split("--> statement-breakpoint")) run(text);
		run("insert into __drizzle_migrations (hash, created_at) values (?, ?)", tag, when);
	}
	return { db, run, all: (text: string) => db.$client.prepare(text).all() as any[] };
}

const PROFILE = { owner: "Minh", language: "vi", reviewBots: "@claude @codex review" };

test("topics become channels: the standing ones that were used go on, and nothing is lost", async (t) => {
	const { db, run, all } = before(t, 1);
	const thread = (id: string, home: string | null, title: string | null = null) =>
		run(
			"insert into threads (id, home, title, created_at) values (?, ?, ?, ?)",
			id,
			home,
			title,
			all("select * from threads").length,
		);
	thread("t-main", "telegram:1:0");
	thread("t-review", "telegram:1:5");
	thread("t-work", "telegram:1:6");
	thread("t-notices", "telegram:1:9");
	thread("t-web", null, "chuyện trên web");
	const topic = (id: number, fixed: string | null, title: string, home: string | null, closed = 0, about = "") =>
		run(
			"insert into topics (id, fixed, title, home, closed, about) values (?, ?, ?, ?, ?, ?)",
			id,
			fixed,
			title,
			home,
			closed,
			about,
		);
	topic(1, "review", "Yêu cầu review", "telegram:1:5");
	topic(2, "question", "Cần trả lời", "telegram:1:7");
	topic(3, "habits", "Thói quen", null);
	topic(4, null, "Tính năng A", "telegram:1:6", 0, "làm A");
	topic(5, null, "Việc cũ", null, 1);
	topic(6, "ops", "Deploy & vận hành", null);
	run(
		"insert into places (key, account, channel, kind, topic_id, handled_ts, latest_ts) values ('p', 'slack', 'D1', 'dm', 1, '1', '1')",
	);
	run("insert into topic_refs (ref, topic_id) values ('pr:a/b#1', 1), ('pr:a/b#2', 4)");
	const item = (id: number, topicId: number | null, kind: string, state = "open", related: number | null = null) =>
		run(
			`insert into items (id, topic_id, kind, title, summary, excerpt, asked_by, place_key, place_label, account, channel, message_ts, state, related, card_home, card_ref)
			values (?, ?, ?, 'x', 'tóm tắt', 'nguyên văn', 'Bình', 'p', 'Chat', 'slack', 'D1', '1', ?, ?, 'telegram:1:5', '40')`,
			...[id, topicId, kind, state, related],
		);
	item(1, 1, "review");
	item(2, 2, "question");
	item(3, 6, "ops", "done");
	item(4, 4, "note", "done");
	item(5, null, "question");
	item(6, 4, "ops", "open", 1);
	run("insert into messages (thread_id, epoch, payload, created_at) values ('t-main', 0, '{}', 1)");
	run("insert into settings values ('notice_thread_web', '\"t-notices\"'), ('profile', ?)", JSON.stringify(PROFILE));
	run(
		"insert into accounts (id, plugin, title, settings) values ('github', 'github', 'G', '{}'), ('slack', 'slack', 'S', '{\"a\":1}')",
	);

	migrate(db);
	const desk = new DeskStore(db);
	const store = new Store(db);
	const topics = desk.allTopics().sort((a, b) => a.id - b.id);
	assert.deepEqual(
		topics.map((x) => [x.id, x.title, x.state, x.open]),
		[
			[1, "Yêu cầu review", "open", 1],
			[2, "Cần trả lời", "closed", 0],
			[4, "Tính năng A", "open", 1],
			[5, "Việc cũ", "closed", 0],
			[6, "Deploy & vận hành", "open", 0],
		],
	);
	assert.match(topics[0]!.about, /review/);
	assert.equal(topics[2]!.about, "làm A");
	assert.deepEqual([topics[0]!.thread_id, topics[2]!.thread_id], ["t-review", "t-work"], "with their conversations");
	assert.equal((await store.thread(topics[1]!.thread_id!))!.home, "telegram:1:7");
	assert.match(topics[3]!.thread_id!, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
	assert.equal(new Set(topics.map((x) => x.thread_id)).size, 5);
	assert.deepEqual(
		all("select id, topic_id, kind, state, related, card_ref from items order by id").map((r) => Object.values(r)),
		[
			[1, 1, "review", "open", null, "40"],
			[2, null, "request", "open", null, "40"],
			[3, 6, "request", "done", null, "40"],
			[4, 4, "note", "done", null, "40"],
			[5, null, "request", "open", null, "40"],
			[6, 4, "request", "open", 1, "40"],
		],
	);
	assert.equal(await store.setting("main_thread"), "t-main");
	assert.equal(await store.setting("notice_thread_web"), undefined);
	assert.deepEqual(await store.setting("profile"), { owner: "Minh", language: "vi" });
	assert.deepEqual(
		all("select settings from accounts order by id").map((r) => JSON.parse(r.settings)),
		[{ ask_review: "@claude @codex review" }, { a: 1 }],
	);
	assert.equal(desk.topicOfRefs(["pr:a/b#1"]), undefined, "a kind of request is not a matter of its own");
	assert.equal(desk.topicOfRefs(["pr:a/b#2"]), 4);
	assert.ok(topics.every((x) => x.news === 0) && desk.newsOfMain("t-main") === 0, "old messages are no news");
	assert.equal(all("select count(*) as n from messages")[0].n, 1);
	// What the tables allow is still checked after they were made anew.
	assert.throws(() => run("update items set kind = 'ops' where id = 1"), /CHECK/);
	assert.throws(() => run("update topics set thread_id = null where id = 1"), /CHECK/);
	assert.throws(() => run("update items set topic_id = 99 where id = 1"), /FOREIGN KEY/);
	assert.equal(desk.createTopic("Mới", "").id, 7);
});

test("a database without any channel or profile is moved too", async (t) => {
	const { db } = before(t, 1);
	migrate(db);
	assert.deepEqual(new DeskStore(db).allTopics(), []);
	assert.equal(await new Store(db).setting("main_thread"), undefined);
});

test("notes from before keep their words, and can get a longer part", async (t) => {
	const { db, run, all } = before(t, 2);
	run("insert into notes (content, aliases) values ('Sở thích: Anh thích trà', 'tea')");
	run("insert into notes (content, replaced_by, replaced_at) values ('Sở thích: Anh thích sữa', 1, 5)");
	migrate(db);
	assert.deepEqual(
		all("select content, aliases, detail, thread_id, replaced_by from notes order by id").map((n) => Object.values(n)),
		[
			["Sở thích: Anh thích trà", "tea", "", null, null],
			["Sở thích: Anh thích sữa", "", "", null, 1],
		],
	);
	assert.deepEqual(all("select * from heard"), []);
});
