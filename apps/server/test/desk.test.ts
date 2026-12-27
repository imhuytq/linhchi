import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { fauxAssistantMessage as say } from "@earendil-works/pi-ai/providers/faux";
import type { DeskInfo, TopicDetail } from "@linhchi/api";
import { AccountStore } from "../src/accounts/account-store.ts";
import { createHttp } from "../src/channels/http.ts";
import { Desk } from "../src/desk/desk.ts";
import { DeskStore } from "../src/desk/desk-store.ts";
import { SINCE, SKIPPED } from "../src/desk/intake.ts";
import { Search, searchTool } from "../src/memory/search.ts";
import {
	type Board,
	type BoardCard,
	type CodeHost,
	type Hit,
	HomeGone,
	type Inbox,
	type InboxMessage,
} from "../src/plugin.ts";
import type { Store } from "../src/store.ts";
import { database, setup, tool } from "./helpers.ts";

const ME = "U1";
const MINUTE = 60_000;
const START = new Date("2026-12-28T10:00:00+07:00"); // a Monday

class FakeBoard implements Board {
	hasBoard = true;
	posts: { home: string; ref: string; card: BoardCard; silent: boolean }[] = [];
	edits: { ref: string; card: BoardCard }[] = [];
	topics: string[] = [];
	gone = new Set<string>();
	offline = false;
	async createTopic(title: string) {
		this.topics.push(title);
		return `telegram:1:${this.topics.length}`;
	}
	async post(home: string, card: BoardCard, silent: boolean) {
		if (this.offline) throw new Error("offline");
		if (this.gone.has(home)) throw new HomeGone();
		const ref = String(this.posts.length + 1);
		this.posts.push({ home, ref, card, silent });
		return ref;
	}
	async edit(_home: string, ref: string, card: BoardCard) {
		this.edits.push({ ref, card });
	}
}

interface Said extends InboxMessage {
	channel: string;
	kind: Hit["kind"];
	thread: string | undefined;
	pictures: number;
}
const NAMES: Record<string, string> = { U1: "Minh", U2: "Bình", U3: "An" };

/** A service with everything said so far. */
class FakeInbox implements Inbox {
	service: string;
	all: Said[] = [];
	connected: Date | undefined;
	live = { start() {}, stop: async () => {}, since: () => this.connected };
	constructor(service: string) {
		this.service = service;
	}
	say(channel: string, at: Date, user: string, words: string, thread?: string, kind: Hit["kind"] = "dm"): string {
		const ts = `${Math.floor(at.getTime() / 1000)}.${String(this.all.length).padStart(6, "0")}`;
		this.all.push({
			...{ channel, kind, ts, thread, mine: user === ME, bot: false, author: NAMES[user]!, pictures: 0 },
			...{ text: words.replace("<@U1>", "@Minh"), mentionsOwner: words.includes("<@U1>") },
			...{ enclosed: [], links: [], reactions: [], answered: false },
		});
		return ts;
	}
	hit = ({ channel, kind, ts, thread, mine, bot }: Said): Hit => ({ channel, kind, ts, thread, mine, bot });
	searches = 0;
	reads = 0;
	async discover(since: Date, now: Date) {
		this.searches++;
		const within = (m: Said) => Number(m.ts) * 1000 >= since.getTime() && Number(m.ts) * 1000 <= now.getTime();
		return { hits: this.all.filter(within).map(this.hit), until: now };
	}
	async owner() {
		return "Minh";
	}
	async place(channel: string) {
		return channel.startsWith("D") ? "Chat riêng với Bình" : "#chung";
	}
	async link(channel: string, ts: string) {
		return `https://x.slack.com/${channel}/${ts}`;
	}
	async read(channel: string, thread: string | null, since: string) {
		this.reads++;
		const wanted = (m: Said) => (thread ? m.ts === thread || m.thread === thread : !m.thread && m.ts >= since);
		return this.all.filter((m) => m.channel === channel && wanted(m));
	}
	async message(channel: string, ts: string) {
		return this.all.find((m) => m.channel === channel && m.ts === ts);
	}
	opened = 0;
	async images(channel: string, ts: string) {
		const { pictures } = (await this.message(channel, ts))!;
		this.opened += pictures;
		return Array.from({ length: pictures }, () => ({ data: "aGk=", mimeType: "image/png" }));
	}
	async send(channel: string, thread: string, text: string) {
		acted.push({ to: `${this.service} ${channel} ${thread}`, text });
		return act();
	}
	destination(name: string, args: Record<string, unknown>) {
		return name.endsWith("send_message") ? String(args.channel_id) : undefined;
	}
}

let store: Store;
let desks: DeskStore;
let drop: () => Promise<void>;
let base: Awaited<ReturnType<typeof database>>["db"];
let pool: Awaited<ReturnType<typeof database>>["pool"];
let board: FakeBoard;
let slack: FakeInbox;
let inboxes: Record<string, FakeInbox>;
let accounts: AccountStore;
let desk: Desk;
let asked: string[];
let answers: (object[] | string | Error)[];
let merged: string | undefined;
let bots: Record<string, string>;
let askedByHand: { at: Date; comment: string } | undefined;
let acted: { to: string; text: string }[];
let act: () => boolean;
let images: number;
let now: Date;

const host = {
	settled: async () => merged,
	brief: async (ref: string) => `PR ${ref} “Đăng nhập”`,
	comment: async (ref: string, text: string) => {
		acted.push({ to: ref, text });
		return act();
	},
	askedBots: async (_ref: string, since: Date) => (askedByHand && askedByHand.at > since ? askedByHand : undefined),
	botResults: async () => bots,
} as unknown as CodeHost;
const make = () =>
	new Desk({
		store,
		desk: desks,
		search: new Search(base),
		board,
		accounts,
		inbox: (account) => inboxes[account],
		followed: async () => Object.keys(inboxes),
		notify: async () => {},
		code: { for: async () => host },
		classify: async (_system, request, pictures = []) => {
			images = pictures.length;
			asked.push(request);
			const answer = answers.shift();
			assert.ok(answer !== undefined, "the model was not expected to be asked");
			if (answer instanceof Error) throw answer;
			return typeof answer === "string" ? answer : JSON.stringify({ items: answer });
		},
	});
beforeEach(async () => {
	const db = await database();
	base = db.db;
	({ store, drop, pool } = db);
	desks = new DeskStore(db.db);
	board = new FakeBoard();
	slack = new FakeInbox("Slack");
	inboxes = { slack };
	accounts = new AccountStore(db.db);
	asked = [];
	answers = [];
	merged = undefined;
	bots = {};
	askedByHand = undefined;
	acted = [];
	act = () => true;
	now = START;
	desk = make();
	await desk.tick(now); // the first round only notes the time
});
afterEach(() => drop());

const later = async (minutes: number) => {
	now = new Date(now.getTime() + minutes * MINUTE);
	await desk.tick(now);
};
const matter = (over: object) => ({
	fit: "quick",
	kind: "question",
	waiting: true,
	title: "Việc A",
	about: "làm A",
	summary: "Bình hỏi việc A",
	ask: "Làm không?",
	messages: [1],
	...over,
});
const PR = "https://github.com/acme/page/pull/27";

test("nothing older than the start is read", async () => {
	slack.say("D1", new Date(START.getTime() - 60 * MINUTE), "U2", "chuyện cũ");
	await later(5);
	assert.equal(asked.length, 0);
});

test("one card per request: news updates it, reminders follow, Minh's answer closes it", async () => {
	slack.say("D1", now, "U2", `review giúp ${PR}`);
	await later(0.3);
	assert.equal(asked.length, 0, "waits for the sender to finish");
	answers.push([matter({ kind: "review", summary: "Bình nhờ review" })]);
	await later(2);
	assert.deepEqual(board.topics, ["Yêu cầu review"]);
	const [card] = board.posts;
	assert.equal(card!.silent, false);
	assert.match(card!.card.text, /^R1\. 🔎 Bình nhờ review\nBình · Chat riêng với Bình/);
	assert.deepEqual(card!.card.links!.map((l) => l.url).at(-1), PR);

	slack.say("C1", now, "U3", `<@U1> review ${PR} nhé`, undefined, "channel");
	answers.push([matter({ kind: "review", summary: "An cũng nhắc" })]);
	await later(2);
	assert.equal(board.posts.length, 1, "the same pull request from another place is the same request");
	assert.match(board.edits.at(-1)!.card.text, /An cũng nhắc/);

	await later(180);
	assert.match(board.posts.at(-1)!.card.text, /^⏰ 1 việc đang chờ anh\n\nR1\. .*\nBình, chờ 3 giờ$/);
	await later(20 * 60);
	assert.equal(board.posts.length, 3, "again the next morning");
	await later(24 * 60);
	assert.equal(board.posts.length, 3, "and then no more");
	assert.match(await desk.openList(now), /^- R1 An cũng nhắc/);

	const parent = slack.all[0]!.ts;
	slack.say("D1", now, ME, "xong rồi nhé", parent);
	answers.push([matter({ fit: "skip", request: "R1", settled: true })]);
	await later(2);
	assert.match(asked.at(-1)!, /R1: \[review\] Bình/);
	assert.match(board.edits.at(-1)!.card.text, /✅ Xong: đã xong theo Slack$/);
	assert.equal(await desk.openList(), "");
});

test("before reminding, checks reactions and the pull request", async () => {
	slack.say("D1", now, "U2", "ok không?");
	slack.say("D2", now, "U3", `duyệt ${PR}`);
	answers.push([matter({})], [matter({ kind: "review", summary: "An nhờ duyệt" })]);
	await later(2);
	assert.equal(board.posts.length, 2);
	slack.all[0]!.reactions = ["eyes"];
	merged = "PR #27 đã merge";
	await later(181);
	assert.match(board.edits.at(-1)!.card.text, /PR #27 đã merge/);
	assert.match(board.posts.at(-1)!.card.text, /^⏰ 1 việc đang chờ anh\n\nR1\. /, "seen is not answered");
	slack.all[0]!.reactions.push("white_check_mark");
	slack.all[0]!.answered = true;
	await later(61);
	assert.match(board.edits.at(-1)!.card.text, /bằng biểu tượng/);
	assert.equal(board.posts.length, 3, "nothing left to remind of");
});

test("work goes to its topic: by thread and pull request first, then by the model's opinion", async () => {
	const thread = slack.say("C1", now, "U2", `<@U1> tính năng A, ${PR}`, undefined, "channel");
	answers.push([matter({ fit: "new", title: "Tính năng A", kind: "note", waiting: false })]);
	await later(2);
	assert.deepEqual(board.topics, ["Tính năng A"]);
	assert.equal(board.posts[0]!.silent, true);
	assert.equal(board.posts[0]!.card.buttons, undefined);

	slack.say("C1", now, "U3", "tiếp theo thì sao?", thread, "channel");
	answers.push([matter({ fit: "quick" })]);
	await later(2);
	assert.equal(board.posts[1]!.home, "telegram:1:1", "same thread");
	slack.say("D1", now, "U2", `xem ${PR} nhé`);
	answers.push([matter({ fit: "quick", kind: "review" })]);
	await later(2);
	assert.equal(board.posts[2]!.home, "telegram:1:1", "same pull request");
	slack.say("D2", now, "U3", "A chạy chưa?");
	answers.push([matter({ fit: "old", topic: "T1" }), matter({ fit: "old", topic: "T99", summary: "bịa" })]);
	await later(2);
	assert.equal(board.posts[3]!.home, "telegram:1:1");
	assert.equal(board.topics[1], "Cần trả lời", "a topic that does not exist is not believed");

	const { engine, requests } = setup(store, { responses: [say("ok")], brief: (id) => desk.brief(id, now) });
	const id = await engine.threadAt("telegram:1:1");
	await engine.receive(id, "k", "ừ, 3h nhé");
	await engine.idle();
	const heard = JSON.stringify(requests[0]);
	assert.match(heard, /<requests>\\nTopic: Tính năng A/);
	assert.match(heard, new RegExp(`channel_id=C1 thread_ts=${thread}`));
	const send = (channel_id: string) => desk.warning(id, tool("slack__slack_send_message", "write"), { channel_id });
	assert.equal(await send("C1"), "");
	assert.match(await send("C9"), /chưa từng xuất hiện/);
	await engine.close(0);
});

test("asks when unsure, remembers the choice, and a closed topic takes nothing more", async () => {
	await desks.createTopic("Tính năng A", "");
	await desks.createTopic("Tính năng B", "");
	const thread = slack.say("C1", now, "U2", "<@U1> cái đó sao rồi?", undefined, "channel");
	answers.push([matter({ fit: "unsure", candidates: ["T1", "T2", "T9"] })]);
	await later(2);
	const buttons = board.posts[0]!.card.buttons!.flat();
	assert.deepEqual(
		buttons.map((b) => b.label),
		["Tính năng B", "Tính năng A", "Cần trả lời", "➕ Việc mới", "🗑 Bỏ qua"],
	);
	assert.match(await desk.press("to", 1, "2", now), /Tính năng B/);
	assert.match(board.edits.at(-1)!.card.text, /Đã chuyển sang “Tính năng B”/);
	const home = board.posts[1]!.home;
	assert.equal(await desk.requestAt(home, "2"), 1);

	slack.say("C1", now, "U2", "nhắc lại nhé", thread, "channel");
	answers.push([matter({ fit: "quick", summary: "Bình nhắc" })]);
	await later(2);
	assert.equal(board.posts[2]!.home, home);

	assert.match(await desk.closeTopic(home), /đã đóng/);
	assert.equal(await desk.openList(), "");
	slack.say("C1", now, "U2", "còn việc này", thread, "channel");
	answers.push([matter({ fit: "quick" })]);
	await later(2);
	assert.notEqual(board.posts[3]!.home, home);
	assert.equal(await desk.press("done", 1), "Việc này đã được xử lý");
	assert.match(await desk.press("later", 3, undefined, now), /Em nhắc lại lúc/);
	assert.equal(await desk.press("drop", 3), "Đã bỏ qua");
});

test("what is not for Minh costs nothing", async () => {
	await accounts.setState("slack", SKIPPED, ["bình"]);
	slack.say("D1", now, "U2", "trong danh sách không đọc");
	slack.say("C1", now, "U3", "nói với người khác", undefined, "channel");
	slack.say("G1", now, ME, "Minh tự nói", undefined, "group");
	await later(3);
	assert.equal(asked.length, 0);
	assert.equal(board.posts.length, 0);
});

test("failures lose nothing: the model, one bad conversation, Telegram, a deleted topic, a restart", async () => {
	slack.say("D1", now, "U2", "việc 1");
	slack.say("D2", now, "U3", "việc 2");
	answers.push(new Error("overloaded"), [matter({ summary: "việc 2" })]);
	board.offline = true;
	await later(2);
	assert.equal(asked.length, 2, "the second conversation does not wait for the first");
	board.offline = false;
	desk = make();
	answers.push("không phải JSON");
	await later(2);
	assert.equal(board.posts.length, 1);
	board.gone.add(board.posts[0]!.home);
	answers.push("vẫn không", "chịu");
	await later(2);
	await later(3);
	assert.match(board.posts.at(-1)!.card.text, /chưa phân loại được/);
	assert.equal(board.topics.length, 2, "the topic is made again");
	await later(5);
	assert.equal(asked.length, 5);
});

test("after a long pause many requests make one sound", async () => {
	for (const [i, channel] of ["D1", "D2", "D3", "D4"].entries()) {
		slack.say(channel, new Date(now.getTime() + i * MINUTE), "U2", `hỏi ${i}`);
		answers.push([matter({ summary: `hỏi ${i}`, title: `hỏi ${i}` })]);
	}
	await later(60);
	assert.equal(board.posts.length, 5);
	assert.deepEqual(
		board.posts.map((p) => p.silent),
		[true, true, true, true, false],
	);
	assert.match(board.posts[4]!.card.text, /^⏰ 4 việc đang chờ anh/);
	assert.ok((await accounts.state<string>("slack", SINCE))!.startsWith("2026-12-28T04"));
});

test("a long exchange is read in parts, none of it skipped", async () => {
	for (let i = 0; i < 100; i++) slack.say("D1", now, "U2", `câu ${i}.`);
	answers.push([], [matter({ messages: [96] })]);
	await later(2);
	await later(1);
	assert.equal(asked.length, 2);
	assert.ok(asked[0]!.includes("câu 79.") && !asked[0]!.includes("câu 80."));
	assert.match(asked[1]!, /câu 79\.\n--- NEW MESSAGES ---\n16\. .*câu 80\./);
	assert.match(asked[1]!, /câu 99\./);
});

const labels = (card: BoardCard) => (card.buttons ?? []).flat().map((b) => b.label);
const press = (card: BoardCard, label: RegExp) => {
	const button = card.buttons!.flat().find((b) => label.test(b.label));
	assert.ok(button, `no button ${label}`);
	return desk.button(button.data, now);
};
const lastPost = () => board.posts.at(-1)!.card;

test("a review: bots are asked, their findings go back to the one who asked, then again until it is clean", async () => {
	const asked = slack.say("D1", now, "U2", `review giúp ${PR}`);
	answers.push([matter({ kind: "review", summary: "Bình nhờ review" })]);
	await later(2);
	assert.match(lastPost().text, /PR acme\/page#27 “Đăng nhập”/);
	await press(lastPost(), /^🤖 @claude @codex review$/);
	assert.deepEqual(acted, [{ to: "acme/page#27", text: "@claude @codex review" }]);
	const waiting = board.edits.at(-1)!.card;
	assert.match(waiting.text, /Đang chờ bot review PR #27/);
	assert.ok(!labels(waiting).some((l) => l.startsWith("🤖")));
	assert.equal(await desk.button("item:bots:1:0", now), "Bot đang review PR này rồi");

	bots = { claude: "lỗi A" };
	await later(5);
	assert.equal(board.posts.length, 1, "waits for the other bot");
	bots = { claude: "lỗi A", codex: "lỗi B" };
	answers.push(
		'{"problems":[{"level":"nặng","what":"lỗi A"},{"level":"vừa","what":"lỗi B"}],"message":"Em sửa A với B nhé"}',
	);
	await later(1);
	const draft = lastPost();
	assert.match(draft.text, /2 lỗi\n1\. \[nặng\] lỗi A[\s\S]*Trả lời Bình[\s\S]*“Em sửa A với B nhé”$/);
	assert.equal(acted.length, 1, "nothing is sent before Minh presses");
	assert.equal(await press(draft, /Gửi/), "Đã gửi");
	assert.equal(await press(draft, /Gửi/), "Tin này đã được xử lý");
	assert.equal(acted.length, 2);
	assert.deepEqual(acted[1], { to: `Slack D1 ${asked}`, text: "Em sửa A với B nhé" });
	assert.match(board.edits.at(-1)!.card.text, /Đang chờ Bình/);
	await later(24 * 60);
	assert.equal(board.posts.length, 2, "no reminder while it is up to them");
	assert.equal(await desk.openList(now), "");

	slack.say("D1", now, "U2", "em sửa rồi ạ", asked);
	answers.push([matter({ request: "R1", kind: "review", summary: "Bình đã sửa" })]);
	await later(2);
	assert.match(asked && lastPost().text, /Bình đã sửa/);
	await press(lastPost(), /^🤖 @claude @codex review changed$/);
	bots = { claude: "ổn", codex: "ổn" };
	answers.push('{"problems":[],"message":""}');
	await later(3);
	assert.match(lastPost().text, /không thấy lỗi\. Anh vào approve nhé/);
	merged = "anh đã review PR #27";
	await later(6);
	assert.match(board.edits.at(-1)!.card.text, /✅ Xong: anh đã review/);
});

test("a review that Minh asked for on GitHub is followed too, one bot may stay silent, and none is told", async () => {
	slack.say("D1", now, "U2", `review giúp ${PR}`);
	answers.push([matter({ kind: "review" })]);
	await later(2);
	askedByHand = { at: new Date(now.getTime() + 3 * MINUTE), comment: "@claude @codex review" };
	await later(6);
	assert.match(board.edits.at(-1)!.card.text, /Đang chờ bot review/);
	bots = { codex: "ổn" };
	answers.push('{"problems":[],"message":""}');
	await later(8);
	assert.match(lastPost().text, /\(claude chưa trả lời\), không thấy lỗi/);
	askedByHand = { at: new Date(now.getTime() + MINUTE), comment: "@claude review" };
	bots = {};
	await later(6);
	await later(46);
	assert.match(board.posts.map((p) => p.card.text).join("\n"), /chưa thấy bot nào trả lời/);
});

test("a deployment: Minh approves it there, and the answer is ready", async () => {
	slack.say("C1", now, "U3", "<@U1> approve deploy giúp em", undefined, "channel");
	slack.say("D1", now, "U2", "approve giúp anh");
	answers.push([matter({ kind: "ops", summary: "An nhờ" })], [matter({ kind: "ops", summary: "Bình nhờ" })]);
	await later(2);
	const [first, second] = [board.posts[0]!.card, board.posts[1]!.card];
	await press(first, /Anh đã duyệt/);
	assert.match(lastPost().text, /“approved”$/);
	await press(lastPost(), /📨/);
	assert.equal(acted.length, 1);
	await press(second, /Anh đã duyệt/);
	await press(lastPost(), /Không gửi/);
	assert.equal(acted.length, 1);
	assert.equal(await desk.openList(now), "", "both are settled");
});

test("a message that may have been sent is never sent again", async () => {
	slack.say("D1", now, "U2", "approve giúp");
	answers.push([matter({ kind: "ops" })]);
	await later(2);
	await press(lastPost(), /Anh đã duyệt/);
	act = () => {
		throw new Error("connection lost");
	};
	const draft = lastPost();
	assert.equal(await press(draft, /📨/), "Chưa chắc đã gửi được");
	assert.match(board.edits.at(-1)!.card.text, /Không chắc đã gửi được/);
	assert.equal(await press(draft, /📨/), "Tin này đã được xử lý");
	await later(5);
	assert.equal(acted.length, 1);
	assert.match(await desk.openList(now), /R1/, "the request stays open");

	await press(board.posts[0]!.card, /Anh đã duyệt/);
	await desks.moveDraft(2, "shown", "sending"); // and then the process died
	desk = make();
	await later(30 * 24 * 60);
	assert.equal((await desks.draft(2))!.state, "failed");
	assert.equal(acted.length, 1);
});

test("this one: looks around for what is meant, says why, and asks when it cannot be known", async () => {
	slack.say("D1", new Date(START.getTime() - 24 * 60 * MINUTE), "U2", `em mở ${PR}`);
	const picture = slack.say("D1", now, "U2", "đây ạ");
	slack.all.at(-1)!.enclosed = ["[ảnh: loi.png]"];
	slack.all.at(-1)!.pictures = 1;
	slack.say("D1", now, "U2", "anh xem giúp em cái này ok chưa");
	answers.push('{"look":{"older":true,"images":[1]}}', [
		matter({ kind: "review", messages: [3], object: [1], basis: "Bình gửi link này hôm qua" }),
	]);
	await later(2);
	assert.ok(!asked[0]!.includes("em mở") && asked[0]!.includes("[ảnh: loi.png]"));
	assert.ok(asked[1]!.includes("em mở"));
	assert.match(asked[1]!, /The pictures belong to messages 2\./);
	assert.deepEqual([images, slack.opened], [1, 1]);
	assert.match(
		lastPost().text,
		/xem giúp em cái này ok chưa\n↳ em mở https[\s\S]*Em đoán vậy vì: Bình gửi link này hôm qua/,
	);
	assert.ok(lastPost().links!.some((l) => l.url === PR));
	assert.ok(picture);

	await press(lastPost(), /Không phải cái này/);
	const card = board.edits.at(-1)!.card;
	assert.match(card.text, /Em chưa rõ Bình nói về cái gì/);
	assert.ok(!card.links!.some((l) => l.url === PR));

	slack.say("D2", now, "U3", "cái kia sao rồi anh");
	answers.push([matter({ clear: false, ask_back: "Cái nào em nhỉ?" })]);
	await later(2);
	assert.match(asked.at(-1)!, /<corrections>\n.*Bình.*không phải cái này/);
	await press(lastPost(), /Hỏi lại/);
	await press(lastPost(), /📨/);
	assert.equal(acted[0]!.text, "Cái nào em nhỉ?");
	slack.say("D2", now, "U3", PR);
	answers.push([matter({ request: "R2", kind: "question", summary: "An hỏi PR 27", messages: [2] })]);
	await later(2);
	assert.match(lastPost().text, /An hỏi PR 27/);
	assert.ok(!lastPost().text.includes("chưa rõ") && lastPost().links!.some((l) => l.url === PR));
});

/** Says it and has Slack tell about it at once. */
const tell = async (channel: string, user: string, text: string, kind: Hit["kind"] = "dm", thread?: string) => {
	const ts = slack.say(channel, now, user, text, thread, kind);
	const { mentionsOwner, ...said } = slack.all.at(-1)!;
	await desk.hear("slack", { ...slack.hit(slack.all.at(-1)!), text: said.text, mentionsOwner }, now);
	return ts;
};
const seconds = (n: number) => later(n / 60);

test("what Slack tells is read once it is quiet: soon when pressing, later in a thread", async () => {
	slack.connected = now;
	await seconds(1); // the search that covers the time before the connection
	const { searches } = slack;
	await tell("D1", "U2", "anh ơi");
	await seconds(20);
	await tell("D1", "U2", "lỗi đăng nhập");
	await seconds(20);
	assert.equal(asked.length, 0, "still writing");
	answers.push([matter({ summary: "Bình hỏi" })]);
	await seconds(6);
	assert.equal(asked.length, 1);
	assert.match(asked[0]!, /anh ơi[\s\S]*lỗi đăng nhập/);

	await tell("D2", "U2", "duyệt giúp em bản này");
	answers.push([matter({ summary: "Bình nhờ duyệt" })]);
	await seconds(11);
	assert.equal(asked.length, 2);
	const ts = await tell("C1", "U2", "<@U1> xem giúp em", "channel");
	answers.push([matter({ summary: "Bình nhờ xem" })]);
	await seconds(11);
	assert.equal(asked.length, 3);
	await tell("C1", "U2", "em gửi thêm", "channel", ts);
	await seconds(50);
	assert.equal(asked.length, 3);
	answers.push([matter({ summary: "Bình gửi thêm" })]);
	await seconds(11);
	assert.equal(asked.length, 4);
	assert.equal(slack.searches, searches, "no search while Slack tells");
});

test("a channel message that is not for Minh costs nothing", async () => {
	slack.connected = now;
	await seconds(1);
	const { reads } = slack;
	await tell("C1", "U2", "deploy xong rồi nhé", "channel");
	await seconds(120);
	assert.equal(slack.reads, reads);
});

test("the search finds what Slack did not tell: every ten minutes, and after each new connection", async () => {
	slack.connected = now;
	await seconds(1);
	slack.say("D1", now, "U2", "tin bị lỡ");
	await later(5);
	assert.equal(asked.length, 0);
	answers.push([matter({ summary: "tin bị lỡ" })]);
	await later(5);
	assert.equal(asked.length, 1);
	slack.say("D1", now, "U2", "lỡ lúc mất mạng");
	slack.connected = new Date(now.getTime() + MINUTE);
	answers.push([matter({ summary: "lỡ lúc mất mạng" })]);
	await later(2);
	assert.equal(asked.length, 2);
	slack.connected = undefined;
	const { searches } = slack;
	await later(1);
	await later(1);
	assert.equal(slack.searches, searches + 2, "every round without a connection");
});

test("a timer reads by itself, and stop() ends it", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	now = new Date(Date.now() - 30_000);
	await accounts.setState("slack", SINCE, now.toISOString());
	answers.push([matter({ summary: "Bình hỏi gấp" })]);
	await tell("D1", "U2", "gấp anh ơi");
	t.mock.timers.tick(11_000);
	await desk.idle();
	assert.equal(asked.length, 1);
	await tell("D2", "U2", "gấp anh ơi");
	desk.stop();
	t.mock.timers.tick(60_000);
	await desk.idle();
	assert.equal(asked.length, 1);
});

test("other names for a request add up without repeating", async () => {
	slack.say("D1", now, "U2", "lỗi rồi");
	answers.push([matter({ aliases: ["login", "bug"] })]);
	await later(2);
	slack.say("D1", now, "U2", "vẫn lỗi");
	answers.push([matter({ request: "R1", aliases: ["bug", "auth"] })]);
	await later(2);
	assert.equal((await desks.item(1))!.aliases, "auth, bug, login");
});

test("a link that comes later moves the request to its work", async () => {
	const work = await desks.createTopic("Tính năng A", "");
	await desks.bind(["pr:acme/page#27"], null, work.id);
	slack.say("D1", now, "U2", "review giúp em");
	answers.push([matter({ kind: "review", clear: false })]);
	await later(2);
	slack.say("D1", now, "U2", PR);
	answers.push([matter({ request: "R1", kind: "review", messages: [2] })]);
	await later(2);
	assert.deepEqual(board.topics, ["Yêu cầu review", "Tính năng A"]);
	assert.match(board.edits.at(-1)!.card.text, /Em gửi lại thẻ mới/);
	assert.ok(labels(lastPost()).includes("🤖 @claude @codex review"));
});

test("habits are learned from corrections, count once Minh agrees, and can be told in chat", async () => {
	for (const i of [1, 2, 3]) {
		slack.say("D1", now, "U2", `rủ ăn trưa ${i}`);
		answers.push([matter({ summary: `Bình rủ ăn trưa ${i}` })]);
		await later(2);
		await press(lastPost(), /Bỏ qua/);
	}
	answers.push('{"new":[{"subject":"Bình","rule":"rủ ăn trưa thì bỏ qua"}]}');
	await later(24 * 60);
	assert.match(asked.at(-1)!, /<corrections>\n.*Bình rủ ăn trưa 1 → anh bỏ qua/);
	assert.match(lastPost().text, /^💡 Bình: rủ ăn trưa thì bỏ qua/);
	const next = async () => {
		slack.say("D1", now, "U2", "tin mới");
		answers.push([]);
		await later(2);
		return /<habits>\n([\s\S]*?)\n<\/habits>/.exec(asked.at(-1)!)![1];
	};
	assert.equal(await next(), "(none)");
	assert.equal(await press(lastPost(), /Đúng/), "Em sẽ làm theo");
	assert.equal(await next(), "Bình: rủ ăn trưa thì bỏ qua");
	const habits = desk.tools().find((t) => t.name === "habits")!;
	await habits.execute("1", { action: "add", subject: "An", rule: "gọi là chị" });
	await habits.execute("2", { action: "remove", id: 1 });
	assert.equal(await next(), "An: gọi là chị");
});

test("old work is found again, however it is typed or called, and helps with the next one like it", async () => {
	slack.say("D1", now, "U2", `anh xem lỗi đăng nhập ${PR}`);
	answers.push([matter({ summary: "Bình hỏi lỗi Đăng nhập", aliases: ["login", "sign in", 5] })]);
	await later(2);
	slack.say("D1", now, "U1", "xoá cookie là được");
	answers.push([matter({ request: "R1", settled: true, result: "anh bảo xoá cookie" })]);
	await later(2);
	slack.say("C1", now, "U3", "<@U1> deploy giúp em", undefined, "channel");
	answers.push([matter({ kind: "ops", summary: "An nhờ deploy đăng ký" })]);
	await later(2);
	const tool = searchTool(new Search(base), async (i) => `https://slack/${i.id}`);
	const find = async (args: object) => {
		const { content } = await tool.execute("1", args as never);
		return content.map((c) => ("text" in c ? c.text : "")).join("");
	};
	const ids = async (args: object) => [...(await find(args)).matchAll(/^R(\d+) /gm)].map((m) => Number(m[1]));
	for (const query of ["dang nhap", "NHẬP đăng", "đăng nhập".normalize("NFD"), "PR 27", "login", "xoá cookie"])
		assert.equal((await ids({ query }))[0], 1, query);
	assert.match(
		await find({ query: "login" }),
		/xong: theo Slack, anh bảo xoá cookie .*thread_ts=.* https:\/\/slack\/1$/,
	);
	assert.match(await find({ query: "login zzz" }), /only some of the words match/);
	assert.deepEqual(await ids({ person: "binh" }), [1]);
	assert.deepEqual(await ids({ open: true }), [2]);
	assert.deepEqual(await ids({ kind: "ops", person: "An" }), [2]);
	assert.deepEqual(await ids({ query: "khong co gi" }), []);
	const { rows } = await pool.query(
		"select to_char(max(created_at) at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') d from items",
	);
	assert.deepEqual(await ids({ from: rows[0].d, to: rows[0].d }), [2, 1]);
	assert.deepEqual(await ids({ from: "2030-01-01" }), []);
	assert.match(await find({ from: "tháng trước" }), /YYYY-MM-DD/);
	assert.match(await find({}), /At least one condition/);
	assert.match(await find({ query: "日本" }), /Latin letters/);
	assert.equal(tool.ownerOnly, true);

	slack.say("D2", now, "U3", "em không login được anh ơi");
	answers.push([matter({ summary: "An không vào được", like: "R1" })]);
	await later(2);
	assert.match(
		asked.at(-1)!,
		/<past_requests>\nR1: .*Bình hỏi lỗi Đăng nhập \(theo Slack, anh bảo xoá cookie\)\n<\/past_requests>/,
	);
	assert.match(lastPost().text, /🕘 Giống R1 .*Bình hỏi lỗi Đăng nhập\n→ xong: theo Slack, anh bảo xoá cookie/);
	assert.ok(lastPost().links!.some((l) => l.label === "Việc lần trước"));
	slack.say("D2", now, "U3", "vụ login hôm nọ");
	answers.push([matter({ summary: "An hỏi", like: "R2" })]);
	await later(2);
	assert.ok(!lastPost().text.includes("🕘"), "only one that was offered counts");
});

test("work left alone for months is offered again when its name comes up", async () => {
	const old = await desks.createTopic("Đăng nhập bằng Google", "");
	const closed = await desks.createTopic("Đăng nhập bằng Apple", "");
	await pool.query("update topics set active_at = now() - interval '90 days', closed = id = $1", [closed.id]);
	slack.say("D1", now, "U2", "hôm nay ăn gì bằng xe");
	answers.push([]);
	await later(2);
	assert.ok(!asked.at(-1)!.includes("Google"), "one common word is not enough");
	slack.say("D1", now, "U2", "dang nhap google lại lỗi rồi");
	answers.push([matter({ fit: "old", topic: `T${old.id}` })]);
	await later(2);
	assert.match(asked.at(-1)!, /Đăng nhập bằng Google/);
	assert.ok(!asked.at(-1)!.includes("Apple"));
	assert.deepEqual(board.topics, ["Đăng nhập bằng Google"]);
});

test("the search column can be filled while a backup is restored", async () => {
	const db = await pool.connect();
	try {
		await db.query("set search_path = ''"); // as pg_dump does
		const { rows } = await db.query("select public.item_words('Đã xong', array['pr:a/b#1']) as w");
		assert.deepEqual(rows[0].w.toSorted(), ["1", "a", "b", "da", "pr", "xong"]);
	} finally {
		db.release(true);
	}
});

test("the web page shows the same requests, presses the same buttons and sends the message as Minh changed it", async () => {
	slack.say("D1", now, "U2", `review giúp ${PR}`);
	answers = [[matter({ kind: "review", title: "Đăng nhập", ref: [PR], summary: "Bình nhờ review PR 27" })]];
	await later(5);
	const { engine } = setup(store);
	const token = "t".repeat(40);
	const http = createHttp(
		{ host: "127.0.0.1", port: 0, access: undefined, origins: [], apiToken: token },
		{ engine, store, desk, noticeThread: () => engine.threadAt("notices") },
	);
	const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
	const get = async (path: string) => (await http.request(`/api${path}`, { headers })).json();
	const post = async (path: string, body: object) =>
		http.request(`/api${path}`, { method: "POST", headers, body: JSON.stringify(body) });

	const { on, topics, requests } = (await get("/desk")) as DeskInfo;
	assert.ok(on);
	const [request] = requests;
	assert.equal(requests.length, 1);
	assert.equal(request!.summary, "Bình nhờ review PR 27");
	assert.deepEqual(
		request!.buttons.map((b) => b.data),
		["item:bots:1:0", "item:done:1", "item:later:1", "item:drop:1"],
	);
	assert.equal(topics.find((t) => t.id === request!.topic)?.open, 1);
	const detail = (await get(`/topics/${request!.topic}`)) as TopicDetail;
	assert.equal(detail.thread, await store.threadAt(board.posts[0]!.home));
	assert.equal((await http.request("/api/topics/999", { headers })).status, 404);
	assert.equal((await http.request("/api/topics/x", { headers })).status, 404);
	assert.ok(((await get("/requests/1/choices")) as any).choices.some((c: any) => c.data === "item:to:1:new"));

	let told = 0;
	const stop = desk.subscribe(() => told++);
	assert.deepEqual(await (await post("/desk/press", { data: "item:rm -rf:1" })).json(), {
		said: "Em không hiểu nút này",
	});
	assert.equal(told, 0);
	await desks.addDraft(1, "Bot thấy 1 lỗi", "Em sửa lỗi A nhé", "them");
	assert.deepEqual(((await get("/desk")) as DeskInfo).requests[0]!.drafts, [
		{ id: 1, intro: "Bot thấy 1 lỗi", text: "Em sửa lỗi A nhé" },
	]);
	assert.equal((await post("/drafts/1/send", { text: " " })).status, 400);
	assert.equal(acted.length, 0);
	assert.deepEqual(await (await post("/drafts/1/send", { text: "Em xem lại lỗi A giúp anh" })).json(), {
		said: "Đã gửi",
	});
	assert.equal(acted[0]!.text, "Em xem lại lỗi A giúp anh");
	assert.deepEqual(await (await post("/drafts/1/send", { text: "lần nữa" })).json(), { said: "Tin này đã được xử lý" });
	assert.equal(acted.length, 1);
	assert.equal(told, 2);
	stop();
	await post("/desk/press", { data: "item:done:1" });
	assert.equal(((await get("/desk")) as DeskInfo).requests.length, 0);
	assert.equal(((await get(`/topics/${request!.topic}`)) as TopicDetail).recent[0]!.outcome, "anh báo xong");
});

test("two accounts share the topics, and each answer goes back to where the question came from", async () => {
	const work = new FakeInbox("Chat công ty");
	inboxes = { slack, "slack-work": work };
	await desk.tick(now);
	slack.say("D1", now, "U2", `xem ${PR}`);
	answers.push([matter({ fit: "new", title: "Tính năng A", kind: "ops" })]);
	await later(2);
	work.say("D1", now, "U3", `duyệt ${PR}`);
	answers.push([matter({ kind: "ops", summary: "An nhờ duyệt", request: "" })]);
	await later(2);
	assert.deepEqual(board.topics, ["Tính năng A"], "the same work, although the conversations have the same id");
	const { rows } = await pool.query("select account, channel from items order by id");
	assert.deepEqual(rows[0], { account: "slack", channel: "D1" });
	const last = await desks.item((await pool.query("select max(id)::int as id from items")).rows[0].id);
	if (last!.account === "slack-work") {
		await press(lastPost(), /Anh đã duyệt/);
		await press(lastPost(), /📨/);
		assert.match(acted.at(-1)!.to, /^Chat công ty D1 /);
	}
	assert.equal((await accounts.state("slack-work", SINCE)) !== undefined, true);
	delete inboxes["slack-work"];
	work.say("D2", now, "U3", "còn đó không");
	await later(5);
	assert.equal(answers.length, 0, "an account that is not followed is not read");
});

test("without a channel that has topics, everything is on the web only", async () => {
	board.hasBoard = false;
	board.offline = true;
	slack.say("D1", now, "U2", "làm giúp việc này");
	answers.push([matter({})]);
	await later(2);
	const { requests } = await desk.overview();
	assert.equal(requests.length, 1);
	await later(180);
	assert.deepEqual([board.topics, board.posts], [[], []]);
	assert.equal(await desk.press("done", 1), (await import("../src/i18n/say.ts")).say().desk.done);
});
