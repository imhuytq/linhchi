import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { fauxAssistantMessage as say } from "@earendil-works/pi-ai/providers/faux";
import type { ClosedRequest, DeskInfo, TopicList } from "@linhchi/api";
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
import { database, FakeDecider, setup, tool } from "./helpers.ts";

const ME = "U1";
const MINUTE = 60_000;
/** Where the main conversation is shown. */
const HOME = "telegram:1:0";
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
	/** Sent to the chat too, although it is in a thread. */
	alsoOutside?: boolean;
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
		const wanted = (m: Said) =>
			thread ? m.ts === thread || m.thread === thread : (!m.thread || m.alsoOutside) && m.ts >= since;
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
let sql: Awaited<ReturnType<typeof database>>["sql"];
let board: FakeBoard;
let slack: FakeInbox;
let inboxes: Record<string, FakeInbox>;
let accounts: AccountStore;
let desk: Desk;
let decider: FakeDecider;
let asked: string[];
let answers: (object[] | string | Error)[];
let merged: string | undefined;
let bots: Record<string, string>;
let askedByHand: { at: Date; comment: string } | undefined;
let acted: { to: string; text: string }[];
let act: () => boolean;
let images: number;
let told: string[];
let now: Date;

const host = {
	askReview: "@claude @codex review",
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
		mainThread: () => store.threadAt(HOME),
		notify: async (_thread, text) => void told.push(text),
		code: { any: true, for: async () => host },
		decider,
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
	now = START;
	// The database has to live at the same time as the test.
	base.$client.function("unixepoch", { varargs: true }, () => now.getTime() / 1000);
	({ store, drop, sql } = db);
	desks = new DeskStore(db.db);
	board = new FakeBoard();
	slack = new FakeInbox("Slack");
	inboxes = { slack };
	accounts = new AccountStore(db.db);
	decider = new FakeDecider();
	asked = [];
	answers = [];
	merged = undefined;
	bots = {};
	askedByHand = undefined;
	acted = [];
	told = [];
	act = () => true;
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
	kind: "request",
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
	assert.deepEqual(board.topics, [], "nothing makes a channel by itself");
	const [card] = board.posts;
	assert.equal(card!.home, HOME);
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

test("an answer next to the thread finds its request, and what Minh promises stays as that", async () => {
	const root = slack.say("G1", now, ME, "chuyện hôm qua", undefined, "group");
	await later(2);
	slack.say("G1", now, "U2", "anh chạy giúp em nhé", root, "group");
	answers.push([matter({ summary: "Bình nhờ chạy" })]);
	await later(2);
	slack.say("G1", now, ME, "done em", undefined, "group");
	answers.push([matter({ fit: "skip", request: "R1", settled: true })]);
	await later(2);
	assert.match(asked.at(-1)!, /R1: \[request\] Bình, .*\d\d:\d\d.*, in a thread of this chat: Bình nhờ chạy/);
	assert.equal(desks.openRequests().length, 0);

	// Written in the thread, and sent to the chat as well: there the answer is right below it.
	const both = slack.say("G1", now, "U2", "anh approve giúp em nhé", root, "group");
	slack.all.at(-1)!.alsoOutside = true;
	answers.push([matter({ summary: "Bình nhờ approve" })]);
	await later(2);
	assert.doesNotMatch(asked.at(-1)!, /this is R/);
	slack.say("G1", now, ME, "done em", undefined, "group");
	answers.push([matter({ fit: "skip", request: "R2", settled: true })]);
	await later(2);
	assert.equal(desks.item(2)!.message_ts, both);
	assert.match(asked.at(-1)!, /R2: \[request\] Bình, .*, in this chat, and in a thread of it: Bình nhờ approve/);
	assert.match(
		asked.at(-1)!,
		/, this is R2\] Bình: anh approve giúp em nhé\n(--- NEW MESSAGES ---\n)?\d+\. .* Minh: done em/,
	);
	assert.equal(desks.openRequests().length, 0);

	slack.say("D1", now, "U2", "sao cái này còn làm tay thế anh");
	answers.push([matter({ summary: "Bình hỏi sao còn làm tay" })]);
	await later(2);
	slack.say("D1", now, ME, "xong rồi, để anh xem nốt mấy cái còn thiếu");
	answers.push([matter({ request: "R3", promised: true, summary: "Minh sẽ xem nốt mấy cái còn thiếu" })]);
	await later(2);
	assert.match(board.edits.at(-1)!.card.text, /sẽ xem nốt[\s\S]*🤝 Anh đã trả lời và hứa làm nốt/);
	const posts = board.posts.length;
	await later(3 * 60);
	assert.equal(board.posts.length, posts, "who has just answered is not reminded within the hour");
	await later(21 * 60);
	assert.match(board.posts.at(-1)!.card.text, /R3\. /, "but the next morning");

	slack.say("D1", now, "U2", "vâng anh");
	answers.push([matter({ request: "R3", promised: false, summary: "Bình đồng ý" })]);
	await later(2);
	assert.match(asked.at(-1)!, /R3: \[request\]\[promised by the owner\] Bình, .*, in this chat: /);
	assert.equal(desks.openRequests()[0]!.promised, true, "what others say does not take it back");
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

test("a message goes to its channel: by thread and pull request first, then by the model's opinion", async () => {
	const work = desks.createTopic("Tính năng A", "Mọi thứ về tính năng A");
	const thread = slack.say("C1", now, "U2", `<@U1> tính năng A, ${PR}`, undefined, "channel");
	answers.push([matter({ fit: "old", topic: "T1", kind: "note", waiting: false, about: "chuyện khác" })]);
	await later(2);
	assert.match(asked[0]!, /<channels>\nT1: Tính năng A\. Mọi thứ về tính năng A\n<\/channels>\n<ideas>\n\(none\)/);
	assert.equal(desks.topic(1)!.about, "Mọi thứ về tính năng A", "what belongs there is for Minh to say");
	assert.deepEqual(board.topics, ["Tính năng A"]);
	assert.equal(board.posts.length, 1, "a note is not repeated in the main conversation");
	assert.equal(board.posts[0]!.silent, true);
	assert.equal(board.posts[0]!.card.buttons, undefined);

	slack.say("C1", now, "U3", "tiếp theo thì sao?", thread, "channel");
	answers.push([matter({ fit: "quick" })]);
	await later(2);
	const [, card, copy] = board.posts;
	assert.deepEqual([card!.home, card!.silent], ["telegram:1:1", false], "same thread");
	assert.deepEqual([copy!.home, copy!.silent], [HOME, true], "and once more where everything comes together");
	assert.equal(copy!.card.text, `📁 Tính năng A\n${card!.card.text}`);
	assert.equal(await desk.requestAt(HOME, copy!.ref), 2, "it can be answered there too");
	await press(copy!.card, /✅ Xong$/);
	assert.deepEqual(
		board.edits.slice(-2).map((e) => [e.ref, /✅ Xong: anh báo xong/.test(e.card.text)]),
		[card!.ref, copy!.ref].map((ref) => [ref, true]),
		"settled in one place is settled in both",
	);

	slack.say("D1", now, "U2", `xem ${PR} nhé`);
	answers.push([matter({ fit: "quick", kind: "review" })]);
	await later(2);
	assert.equal(board.posts[3]!.home, "telegram:1:1", "same pull request");
	slack.say("D2", now, "U3", "A chạy chưa?");
	answers.push([matter({ fit: "old", topic: "T1" }), matter({ fit: "old", topic: "T99", summary: "bịa" })]);
	await later(2);
	assert.equal(board.posts[5]!.home, "telegram:1:1");
	assert.equal(board.posts[7]!.home, HOME, "a channel that does not exist is not believed");
	assert.deepEqual(board.topics, ["Tính năng A"]);

	const { engine, requests } = setup(store, {
		responses: [say("ok"), say("ok"), say("ok")],
		brief: (id, text) => desk.brief(id, text, now),
	});
	const id = work.thread_id!;
	assert.equal(await engine.threadAt("telegram:1:1"), id);
	await engine.receive(id, "k", "ừ, 3h nhé");
	await engine.idle();
	const heard = JSON.stringify(requests[0]);
	assert.match(heard, /<requests>\\nChannel: Tính năng A/);
	assert.match(heard, new RegExp(`channel_id=C1 thread_ts=${thread}`));
	const send = (channel_id: string) => desk.warning(id, tool("slack__slack_send_message", "write"), { channel_id });
	assert.equal(await send("C1"), "");
	assert.match(await send("C9"), /chưa từng xuất hiện/);
	await engine.close(0);

	const main = await desk.brief(await store.threadAt(HOME), "[↩ R4] ok", now);
	assert.match(main, /R4 \(for \d+ phút, channel “Tính năng A”\)/, "what is named is told wherever it is");
	assert.match(main, /R5 .*\n?.*bịa/);
	assert.ok(!main.includes("R3 "));
});

test("a matter without a channel stays in the main conversation, and one that keeps coming back is proposed", async () => {
	const again = async (n: number, over: object) => {
		slack.say(`D${n}`, now, "U2", `chuyển văn phòng ${n}`);
		answers.push([matter({ title: "Chuyển văn phòng", summary: `hỏi ${n}`, about: "chuyển chỗ làm", ...over })]);
		await later(2);
	};
	await again(1, { fit: "new" });
	await again(2, { fit: "old", topic: "T1" });
	assert.match(asked[1]!, /<channels>\n\(none\)\n<\/channels>\n<ideas>\nT1: Chuyển văn phòng/);
	assert.ok(board.posts.every((p) => p.home === HOME));
	assert.equal(board.posts.length, 2);
	assert.equal((await desk.topics()).proposals.length, 0);
	await again(3, { fit: "old", topic: "T1" });
	const card = lastPost();
	assert.match(
		card.text,
		/^💡 Chuyện này đã có 3 lần mà chưa có kênh\. Tạo kênh “Chuyển văn phòng” nhé\?\nchuyển chỗ làm$/,
	);
	assert.deepEqual((await desk.topics()).proposals, [
		{ id: 1, title: "Chuyển văn phòng", about: "chuyển chỗ làm", mentions: 3 },
	]);
	assert.deepEqual((await desk.topics()).topics, [], "only Minh makes channels");
	await later(1);
	assert.equal(board.posts.length, 4, "asked once");

	assert.equal(await press(card, /Tạo kênh/), "Đã tạo kênh “Chuyển văn phòng”");
	const [made] = (await desk.topics()).topics;
	assert.deepEqual([made!.title, made!.open], ["Chuyển văn phòng", 3], "what waits goes with it");
	assert.equal(await press(card, /Không cần/), "Điều này đã được trả lời");
	const before = board.posts.length;
	await later(1);
	assert.equal(
		board.posts.slice(before).filter((p) => p.home === HOME).length,
		0,
		"nothing is shown twice in one place",
	);
});

test("a proposal is taken back when nothing waits and nobody mentions it for a week, and comes back with the matter", async () => {
	const again = async (n: number, waiting: boolean) => {
		slack.say(`D${n}`, now, "U2", `chuyển văn phòng ${n}`);
		answers.push([matter({ title: "Chuyển văn phòng", fit: n === 1 ? "new" : "old", topic: "T1", waiting })]);
		await later(2);
	};
	const proposals = async () => (await desk.topics()).proposals.length;
	const DAY = 24 * 60;
	await again(1, true);
	await again(2, false);
	await again(3, false);
	assert.equal(await proposals(), 1);
	await later(8 * DAY);
	assert.equal(await proposals(), 1, "a request still waits");
	await desk.press("done", 1, undefined, now);
	await again(4, false);
	await later(6 * DAY);
	assert.equal(await proposals(), 1, "mentioned lately");
	const reads = asked.length;
	await later(2 * DAY);
	assert.equal(await proposals(), 0);
	assert.match(board.edits.at(-1)!.card.text, /Đã gỡ gợi ý vì 7 ngày không ai nhắc tới/);
	assert.equal(board.edits.at(-1)!.card.buttons, undefined);
	assert.equal(asked.length, reads, "no model is asked");
	await again(5, false);
	assert.equal(await proposals(), 1);
	assert.match(lastPost().text, /^💡 Chuyện này đã có 5 lần/);
	assert.ok(lastPost().buttons);
});

/** A matter that came up in a thread about a pull request and twice elsewhere, and got no channel. */
async function refusedMatter(): Promise<string> {
	const thread = slack.say("C1", now, "U2", `<@U1> chuyển văn phòng ${PR}`, undefined, "channel");
	slack.say("C1", now, "U3", "<@U1> xem nhé", thread, "channel");
	answers.push([matter({ title: "Chuyển văn phòng", fit: "new" })]);
	await later(2);
	for (const n of [2, 3]) {
		slack.say(`D${n}`, now, "U2", `chuyển văn phòng ${n}`);
		answers.push([matter({ title: "Chuyển văn phòng", fit: "old", topic: "T1" })]);
		await later(2);
	}
	const idea = desks.topic(1)!;
	assert.deepEqual([idea.state, answers.length], ["proposed", 0]);
	assert.equal(await desk.button("topic:no:1", now), "Em sẽ không gợi ý kênh này nữa");
	return thread;
}
const topicOfLast = () => desks.item(Number(base.$client.prepare("select max(id) from items").pluck().get()))!.topic_id;

test("a channel that Minh makes goes before a matter without one, also for its pull request and its thread", async () => {
	const thread = await refusedMatter();
	for (const { id } of desks.openRequests()) await desk.press("done", id, undefined, now);
	const made = (await desk.createTopic("Văn phòng mới", "chuyển chỗ làm", now))!;
	assert.notEqual(made.id, 1);
	slack.say("D8", now, "U3", `lại ${PR}`);
	answers.push([matter({ title: "Hỏi PR", fit: "old", topic: `T${made.id}` })]);
	await later(2);
	assert.equal(topicOfLast(), made.id, "the pull request follows");
	for (const { id } of desks.openRequests()) await desk.press("done", id, undefined, now); // or it would be news of that
	slack.say("C1", now, "U3", "<@U1> còn việc này", thread, "channel");
	answers.push([matter({ title: "Hỏi thêm", fit: "old", topic: `T${made.id}` })]);
	await later(2);
	assert.equal(topicOfLast(), made.id, "the thread follows");
	assert.equal(desks.places([`slack:C1:${thread}`]).get(`slack:C1:${thread}`)?.topic_id, made.id);
	for (const { id } of desks.openRequests()) await desk.press("done", id, undefined, now);
	slack.say("D9", now, "U2", `vẫn ${PR}`);
	answers.push([matter({ title: "Hỏi nữa", fit: "old", topic: "T1" })]);
	await later(2);
	assert.equal(topicOfLast(), made.id, "from then on whatever the model says");
});

test("news of a request takes it from a matter without a channel to the channel that fits, but not from the main one", async () => {
	await refusedMatter();
	const [first] = desks.openRequests(1);
	const made = (await desk.createTopic("Văn phòng mới", "chuyển chỗ làm", now))!;
	slack.say("D8", now, "U3", "việc đó gấp nhé");
	answers.push([matter({ request: `R${first!.id}`, fit: "old", topic: `T${made.id}` })]);
	await later(2);
	assert.equal(desks.item(first!.id)!.topic_id, made.id);
	await desk.press("to", first!.id, "0", now);
	slack.say("D8", now, "U3", "sao rồi");
	answers.push([matter({ request: `R${first!.id}`, fit: "old", topic: `T${made.id}` })]);
	await later(2);
	assert.equal(desks.item(first!.id)!.topic_id, null, "Minh put it there");
});

test("a channel named like a matter that was refused takes over all of it, wherever it is made", async () => {
	await refusedMatter();
	const open = desks.openRequests(1).length;
	assert.ok(open > 0);
	const made = (await desk.createTopic("chuyển Văn phòng", "", now))!;
	assert.deepEqual([made.id, made.title, made.about], [1, "chuyển Văn phòng", "làm A"]);
	const [shown] = (await desk.topics()).topics;
	assert.deepEqual([shown!.title, shown!.open], ["chuyển Văn phòng", open]);
	assert.equal(await desk.createTopic("Chuyển văn phòng", "", now), undefined, "there is one now");
});

test("“new channel” on a card of such a matter brings the others along, and each card is there once", async () => {
	await refusedMatter();
	const [first, ...rest] = desks.openRequests(1);
	const before = board.posts.length;
	assert.match(await desk.press("to", first!.id, "new", now), /Chuyển văn phòng/);
	assert.equal((await desk.topics()).topics.length, 1);
	assert.equal((await desk.topics()).topics[0]!.open, rest.length + 1);
	await later(1);
	assert.equal(board.posts.length - before, rest.length + 1, "one card each in the channel");
});

test("a topic made in the chat app takes over the matter of its name too", async () => {
	await refusedMatter();
	const open = desks.openRequests(1).length;
	const thread = await store.threadAt("tg:chat:77");
	await desk.entered(thread, true, "Chuyển văn phòng");
	const [made] = (await desk.topics()).topics;
	assert.deepEqual([made!.id, made!.thread, made!.open], [1, thread, open]);
});

test("a proposal that was refused is never made again, also not by the assistant itself", async () => {
	assert.equal(await desk.proposeTopic("Mua xe", "xem và mua xe", now), true);
	assert.equal(await desk.proposeTopic("mua xe", "", now), false);
	assert.equal(await press(lastPost(), /Không cần/), "Em sẽ không gợi ý kênh này nữa");
	assert.match(board.edits.at(-1)!.card.text, /Không tạo kênh/);
	assert.equal(await desk.proposeTopic("Mua xe", "", now), false);
	for (const n of [1, 2, 3, 4]) {
		slack.say(`D${n}`, now, "U2", "xe sao rồi");
		answers.push([matter({ fit: "old", topic: "T1" })]);
		await later(2);
	}
	assert.equal((await desk.topics()).proposals.length, 0);
	assert.ok(board.posts.every((p) => p.home === HOME));
});

test("the model can look into channels and post there; what it makes, Minh asked for", async () => {
	const tools = desk.tools().always;
	const run = async (name: string, args: object) => {
		const { content } = await tools.find((t) => t.name === name)!.execute("1", args as never);
		return content.map((c) => ("text" in c ? c.text : "")).join("");
	};
	assert.match(await run("channels", { action: "list" }), /no channels yet/);
	assert.match(await run("channels", { action: "create", channel: "Nhà", about: "sửa nhà" }), /Made the channel “Nhà”/);
	assert.match(await run("channels", { action: "create", channel: "nhà" }), /already/);
	const thread = desks.topicNamed("Nhà")!.thread_id!;
	await store.enqueue(thread, "k", "thợ hẹn thứ sáu", "owner");
	slack.say("D1", now, "U2", "thợ hỏi màu sơn");
	answers.push([matter({ fit: "old", topic: "T1", summary: "thợ hỏi màu sơn" })]);
	await later(2);
	assert.match(
		await run("channels", { action: "read", channel: "NHÀ" }),
		/Channel: Nhà\. sửa nhà\n[\s\S]*thợ hỏi màu sơn/,
	);
	assert.match(await run("channels", { action: "list" }), /- Nhà: sửa nhà \| 1 waiting/);
	assert.match(await run("post_in_channel", { channel: "Nhà", text: "Mai mưa" }), /sees it there/);
	assert.deepEqual(told, ["Mai mưa"]);
	assert.match(await run("post_in_channel", { channel: "Xe", text: "?" }), /no such channel.*Nhà/);
	assert.match(await run("channels", { action: "change", channel: "Nhà", new_name: "Sửa nhà" }), /Sửa nhà: sửa nhà/);
	assert.match(await run("channels", { action: "close", channel: "Sửa nhà" }), /Closed/);
	assert.match(await run("post_in_channel", { channel: "Sửa nhà", text: "x" }), /no such channel/);
	assert.equal(desks.item(1)!.topic_id, null, "what waited is in the main conversation again");
	assert.deepEqual(
		tools.map((t) => [t.name, t.ownerOnly === true, t.anytime === true]),
		[
			["channels", true, false],
			["post_in_channel", false, true],
		],
	);
});

test("writing in a topic of a chat app makes it a channel, and in a closed one opens it again", async () => {
	const own = await store.threadAt("telegram:1:7");
	await desk.entered(own, true, "Kế hoạch đi Đà Lạt\nxem vé giúp anh");
	assert.equal(desks.topicOf(own)!.title, "Kế hoạch đi Đà Lạt");
	await desk.rename(own, "Đà Lạt");
	await desk.closeTopic(1, now);
	assert.equal(desks.topicOf(own)!.state, "closed");
	await desk.entered(own, true, "à còn nữa");
	assert.deepEqual([desks.topicOf(own)!.title, desks.topicOf(own)!.state], ["Đà Lạt", "open"]);
	const chat = await store.threadAt("telegram:2:0");
	await desk.entered(chat, false, "xin chào");
	assert.equal(desks.topicOf(chat), undefined, "a chat that is no topic stays a conversation");
});

test("asks when unsure, remembers the choice, and a closed channel takes nothing more", async () => {
	desks.createTopic("Tính năng A", "");
	desks.createTopic("Tính năng B", "");
	desks.createTopic("Tính năng C", "");
	const thread = slack.say("C1", now, "U2", "<@U1> cái đó sao rồi?", undefined, "channel");
	answers.push([matter({ fit: "unsure", candidates: ["T1", "T2", "T9"] })]);
	await later(2);
	const card = board.posts[0]!;
	assert.equal(card.home, HOME);
	assert.match(card.card.text, /Việc này thuộc kênh nào\?$/);
	assert.deepEqual(labels(card.card), [
		"Tính năng A",
		"Tính năng B",
		"✅ Xong",
		"⏰ Nhắc sau",
		"🗑 Bỏ qua",
		"📁 Đổi kênh",
	]);
	await press(card.card, /Đổi kênh/);
	assert.deepEqual(labels(board.edits.at(-1)!.card), [
		...["Tính năng A", "Tính năng B", "Tính năng C", "➕ Kênh mới", "↩️ Quay lại"],
	]);
	assert.match(await desk.press("to", 1, "2", now), /Tính năng B/);
	assert.match(
		board.edits.at(-1)!.card.text,
		/^📁 Tính năng B\n/,
		"the card in the main conversation says where it is",
	);
	const { home, ref } = board.posts[1]!;
	assert.equal(home, "telegram:1:1");
	assert.equal(board.posts.length, 2);
	assert.equal(await desk.requestAt(home, ref), 1);
	assert.equal(await desk.requestAt(HOME, card.ref), 1);

	slack.say("C1", now, "U2", "nhắc lại nhé", thread, "channel");
	answers.push([matter({ fit: "quick", summary: "Bình nhắc" })]);
	await later(2);
	assert.equal(board.posts[2]!.home, home);

	const copies = board.posts.filter((p) => p.home === HOME).length;
	await desk.closeTopic(2, now);
	assert.match(board.edits.map((e) => e.card.text).join("\n"), /Đã chuyển sang “Mọi thứ”/);
	assert.equal((await desk.openList(now)).split("\n").length, 2, "what waits is not lost");
	assert.equal(board.posts.filter((p) => p.home === HOME).length, copies, "it was there already");
	slack.say("C1", now, "U2", "còn việc này", thread, "channel");
	answers.push([matter({ fit: "quick" })]);
	await later(2);
	assert.equal(board.posts.at(-1)!.home, HOME);
	assert.equal(await desk.press("done", 1), "Đã xong");
	assert.equal(await desk.press("done", 1), "Việc này đã được xử lý");
	assert.match(await desk.press("later", 3, undefined, now), /Em nhắc lại lúc/);
	assert.equal(await desk.press("drop", 3), "Đã bỏ qua");
});

test("a request can leave its channel again", async () => {
	desks.createTopic("Tính năng A", "");
	slack.say("D1", now, "U2", "A chạy chưa?");
	answers.push([matter({ fit: "old", topic: "T1" })]);
	await later(2);
	assert.equal(board.posts.length, 2);
	await desk.press("move", 1, undefined, now);
	assert.deepEqual(labels(board.edits.at(-1)!.card), ["Mọi thứ", "➕ Kênh mới", "↩️ Quay lại"]);
	assert.match(await desk.press("to", 1, "0", now), /Mọi thứ/);
	assert.equal(desks.item(1)!.topic_id, null);
	assert.equal(board.posts.length, 2, "its card is in the main conversation already");
	assert.match(await desk.press("to", 1, "new", now), /Việc A/);
	assert.equal(desks.topicNamed("Việc A")!.state, "open");
	assert.equal(board.posts.at(-1)!.home, "telegram:1:2");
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
	const work = desks.createTopic("Việc nhà", "");
	desks.setTopicHome(work.id, "telegram:1:50");
	board.gone.add("telegram:1:50");
	await desk.press("to", 1, String(work.id), now);
	assert.deepEqual([board.topics, board.posts.at(-1)!.home], [["Việc nhà"], "telegram:1:1"], "the topic is made again");
	answers.push("vẫn không", "chịu");
	await later(2);
	await later(3);
	assert.match(board.posts.at(-1)!.card.text, /chưa phân loại được/);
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

test("something to do: Minh does it there, and the answer is ready", async () => {
	slack.say("C1", now, "U3", "<@U1> approve deploy giúp em", undefined, "channel");
	slack.say("D1", now, "U2", "approve giúp anh");
	answers.push(
		[matter({ summary: "An nhờ", reply: "approved" })],
		[matter({ summary: "Bình nhờ", reply: "approved" })],
	);
	await later(2);
	const [first, second] = [board.posts[0]!.card, board.posts[1]!.card];
	await press(first, /✅ Xong, trả lời/);
	assert.match(lastPost().text, /“approved”$/);
	await press(lastPost(), /📨/);
	assert.equal(acted.length, 1);
	await press(second, /✅ Xong, trả lời/);
	await press(lastPost(), /Không gửi/);
	assert.equal(acted.length, 1);
	assert.equal(await desk.openList(now), "", "both are settled");
});

test("a message that may have been sent is never sent again", async () => {
	slack.say("D1", now, "U2", "approve giúp");
	answers.push([matter({ reply: "approved" })]);
	await later(2);
	await press(lastPost(), /✅ Xong, trả lời/);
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

	await press(board.posts[0]!.card, /✅ Xong, trả lời/);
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
	answers.push([matter({ clear: false, reply: "Cái nào em nhỉ?" })]);
	await later(2);
	assert.match(asked.at(-1)!, /<corrections>\n.*Bình.*không phải cái này/);
	await press(lastPost(), /Hỏi lại/);
	await press(lastPost(), /📨/);
	assert.equal(acted[0]!.text, "Cái nào em nhỉ?");
	slack.say("D2", now, "U3", PR);
	answers.push([matter({ request: "R2", kind: "request", summary: "An hỏi PR 27", messages: [2] })]);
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
	assert.deepEqual(board.topics, ["Tính năng A"]);
	assert.match(board.edits.at(-1)!.card.text, /^📁 Tính năng A\n/);
	assert.equal(lastPost().text.startsWith("R1."), true);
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
	const habits = desk.tools().reads.find((t) => t.name === "habits")!;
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
	answers.push([matter({ kind: "request", summary: "An nhờ deploy đăng ký" })]);
	await later(2);
	const tool = searchTool(new Search(base), async (i) => `https://slack/${i.message_ts}`);
	const find = async (args: object) => {
		const { content } = await tool.execute("1", args as never);
		return content.map((c) => ("text" in c ? c.text : "")).join("");
	};
	const ids = async (args: object) => [...(await find(args)).matchAll(/^R(\d+) /gm)].map((m) => Number(m[1]));
	for (const query of ["dang nhap", "NHẬP đăng", "đăng nhập".normalize("NFD"), "PR 27", "login", "xoá cookie"])
		assert.equal((await ids({ query }))[0], 1, query);
	assert.match(
		await find({ query: "login" }),
		/xong: theo Slack, anh bảo xoá cookie .*thread_ts=.* https:\/\/slack\/[\d.]+$/,
	);
	assert.match(await find({ query: "login zzz" }), /only some of the words match/);
	assert.deepEqual(await ids({ person: "binh" }), [1]);
	assert.deepEqual(await ids({ open: true }), [2]);
	assert.deepEqual(await ids({ kind: "request", person: "An" }), [2]);
	assert.deepEqual(await ids({ query: "khong co gi" }), []);
	const rows = sql("select date(max(created_at) / 1000, 'unixepoch', '+7 hours') d from items");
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

test("the web page shows the same requests, presses the same buttons and sends the message as Minh changed it", async () => {
	slack.say("D1", now, "U2", `review giúp ${PR}`);
	answers = [[matter({ kind: "review", title: "Đăng nhập", ref: [PR], summary: "Bình nhờ review PR 27" })]];
	await later(5);
	const { engine } = setup(store);
	const token = "t".repeat(40);
	const http = createHttp(
		{ host: "127.0.0.1", port: 0, access: undefined, origins: [], apiToken: token },
		{ engine, store, desk, mainThread: () => store.threadAt(HOME) },
	);
	const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
	const get = async (path: string) => (await http.request(`/api${path}`, { headers })).json();
	const post = async (path: string, body: object) =>
		http.request(`/api${path}`, { method: "POST", headers, body: JSON.stringify(body) });

	const { on, requests } = (await get("/desk")) as DeskInfo;
	assert.ok(on);
	const [request] = requests;
	assert.equal(requests.length, 1);
	assert.equal(request!.summary, "Bình nhờ review PR 27");
	assert.deepEqual(
		request!.buttons.map((b) => b.data),
		["item:bots:1:0", "item:done:1", "item:later:1", "item:drop:1"],
	);
	assert.equal(request!.topic, null);
	const list = async () => (await get("/topics")) as TopicList;
	assert.deepEqual(await list(), {
		main: { thread: await store.threadAt(HOME), news: 0 },
		topics: [],
		proposals: [],
	});
	assert.equal((await post("/topics", { title: "  " })).status, 400);
	assert.equal((await post("/topics", { title: "Đăng nhập", about: "Lỗi đăng nhập" })).status, 201);
	assert.equal((await post("/topics", { title: "đăng nhập" })).status, 409);
	await post("/desk/press", { data: "item:to:1:1" });
	assert.equal(((await get("/desk")) as DeskInfo).requests[0]!.topic, 1);
	const [topic] = (await list()).topics;
	assert.deepEqual([topic!.title, topic!.open, topic!.closed], ["Đăng nhập", 1, false]);
	assert.equal((await post("/topics/1", { title: "Sign-in" })).status, 200);
	assert.equal((await post("/topics/1", { title: "" })).status, 400);
	assert.equal((await post("/topics/999", { about: "x" })).status, 409);
	assert.deepEqual([(await list()).topics[0]!.title, (await list()).topics[0]!.about], ["Sign-in", "Lỗi đăng nhập"]);
	now = new Date(now.getTime() + 1000);
	await store.addNotice(topic!.thread, "có tin");
	assert.equal((await list()).topics[0]!.news, 1);
	now = new Date(now.getTime() + 1000);
	assert.equal((await post(`/threads/${topic!.thread}/seen`, {})).status, 200);
	assert.equal((await list()).topics[0]!.news, 0);
	assert.ok(((await get("/requests/1/choices")) as any).choices.some((c: any) => c.data === "item:to:1:new"));

	let changes = 0;
	const stop = desk.subscribe(() => changes++);
	assert.deepEqual(await (await post("/desk/press", { data: "item:rm -rf:1" })).json(), {
		said: "Em không hiểu nút này",
	});
	assert.equal(changes, 0);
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
	assert.equal(changes, 2);
	stop();
	await post("/desk/press", { data: "item:done:1" });
	assert.equal(((await get("/desk")) as DeskInfo).requests.length, 0);
	const recent = async (id: number) => ((await get(`/topics/${id}/recent`)) as { recent: ClosedRequest[] }).recent;
	const [closed] = await recent(1);
	assert.equal(closed!.outcome, "anh báo xong");
	// All that the card showed is still there to look up.
	assert.ok(closed!.excerpt && closed!.place && closed!.closedAt && closed!.links.length > 0, JSON.stringify(closed));
	assert.deepEqual(await recent(0), []);
	await post("/topics/1", { closed: true });
	assert.equal((await list()).topics[0]!.closed, true);
});

test("two accounts share the topics, and each answer goes back to where the question came from", async () => {
	const work = new FakeInbox("Chat công ty");
	inboxes = { slack, "slack-work": work };
	await desk.tick(now);
	slack.say("D1", now, "U2", `xem ${PR}`);
	desks.createTopic("Tính năng A", "");
	answers.push([matter({ fit: "old", topic: "T1" })]);
	await later(2);
	work.say("D1", now, "U3", `duyệt ${PR}`);
	answers.push([matter({ summary: "An nhờ duyệt", request: "", reply: "đã duyệt" })]);
	await later(2);
	assert.deepEqual(board.topics, ["Tính năng A"], "the same work, although the conversations have the same id");
	const rows = sql("select account, channel from items order by id");
	assert.deepEqual(rows[0], { account: "slack", channel: "D1" });
	const last = await desks.item(sql("select max(id) as id from items")[0].id);
	if (last!.account === "slack-work") {
		await press(lastPost(), /✅ Xong, trả lời/);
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

const DAY = 24 * 60;

test("a thread remembers what was settled in it, however long ago, also when it began outside", async () => {
	// The request is read before it has a thread, and Minh answers it elsewhere.
	const root = slack.say("D1", now, "U2", "thêm An vào nhóm giúp anh nhé");
	answers.push([matter({ summary: "Bình nhờ thêm An vào nhóm, còn thiếu tên người bên FE" })]);
	await later(2);
	slack.say("C2", now, "U3", "<@U1> xem giúp em bản thiết kế", undefined, "channel");
	answers.push([matter({ summary: "An nhờ xem bản thiết kế" })]);
	await later(2);
	for (const id of ["1", "2"]) await desk.button(`item:done:${id}`);

	await later(5 * DAY);
	slack.say("D1", now, "U2", "thêm cả Lan nữa nhé", root);
	answers.push([matter({ summary: "Bình nhờ thêm Lan vào nhóm" })]);
	await later(5);
	const block = (name: string) => new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(asked.at(-1)!)?.[1] ?? "";
	assert.match(
		block("done_in_thread"),
		/^.*28\/12.*, Bình: Bình nhờ thêm An vào nhóm, còn thiếu tên người bên FE → .+$/,
	);
	assert.ok(!block("done_in_thread").includes("thiết kế"), "nothing of another thread");
	assert.ok(!block("past_requests").includes("thêm An"), "and it is shown once only");
	assert.equal(desks.openRequests().length, 1, "what is asked for anew is a new request");

	// Now one that was settled in the thread itself.
	await desk.button("item:done:3");
	await later(1);
	slack.say("D1", now, "U2", "cảm ơn anh", root);
	answers.push([]);
	await later(5);
	assert.equal(block("done_in_thread").split("\n").length, 2);
	assert.ok(!block("just_closed").includes("Lan"));
});

test("what others settle is recorded with who said it and where, and found again as their word", async () => {
	const fact = (over: object) => ({
		fact: "Nhóm chuyển sang pnpm vì cài nhanh hơn",
		messages: [2],
		aliases: ["npm"],
		...over,
	});
	const root = slack.say("C1", now, "U2", "<@U1> mình dùng npm hay pnpm?", undefined, "channel");
	slack.say("C1", now, "U3", "chốt pnpm nhé, cài nhanh hơn", root, "channel");
	slack.say("C1", now, "U3", "bot báo: dùng yarn", root, "channel");
	slack.all.at(-1)!.bot = true;
	const second = slack.all[1]!.ts;
	answers.push(
		JSON.stringify({
			items: [],
			facts: [
				fact({}),
				fact({ fact: "Dùng yarn", messages: [3] }),
				fact({ fact: "Dùng bun", messages: [] }),
				fact({ fact: "Mật khẩu là hoa hồng" }),
			],
		}),
	);
	await later(20);
	const rows = sql("select content, said_by, place_label, message_ts from heard");
	assert.deepEqual(rows, [
		{ content: "Nhóm chuyển sang pnpm vì cài nhanh hơn", said_by: "An", place_label: "#chung", message_ts: second },
	]);

	// Somebody who calls themselves like the owner is not the owner.
	slack.say("C1", now, "U2", "à chỉ dùng cho web thôi", root, "channel");
	slack.all.at(-1)!.author = "minh";
	const last = slack.all.length;
	answers.push(
		JSON.stringify({
			items: [],
			facts: [fact({ messages: [last] }), fact({ fact: "pnpm chỉ dùng cho web", messages: [last] })],
		}),
	);
	await later(20);
	assert.match(asked.at(-1)!, /<known_facts>\nNhóm chuyển sang pnpm/);
	const heard = sql("select said_by from heard order by id");
	assert.deepEqual(
		heard.map((h) => h.said_by),
		["An", "minh (không phải anh)"],
		"and what is known already is not recorded again",
	);

	const tool = searchTool(new Search(base), (source) => desk.link(source));
	const { content } = await tool.execute("1", { query: "npm" } as never);
	const found = content.map((c) => ("text" in c ? c.text : "")).join("");
	assert.match(found, /Said by others, not by the owner/);
	assert.match(
		found,
		/H1 \| .* \| An, #chung \| Nhóm chuyển sang pnpm vì cài nhanh hơn \| https:\/\/x\.slack\.com\/C1\//,
	);
});

const QUIET_TALK = { waiting: 0.02, urgent: 0.01, worth: 0.03, goes_on: 0.02, lasting: 0.01, review: 0.01 };

test("a decision model spares the model that writes what is sure to need nobody, and nothing else", async () => {
	decider.mode = "on";
	decider.says = QUIET_TALK;
	slack.say("D1", now, "U2", "haha chuẩn luôn");
	await later(2);
	assert.deepEqual([decider.asked.length, asked.length, board.posts.length], [1, 0, 0]);
	await later(2);
	assert.equal(decider.asked.length, 1, "it is done with");

	// In doubt, about an open request, with a file, or when Minh is called by name, it is read as before.
	const read = async (says: FakeDecider["says"], change: Partial<Said> = {}) => {
		const before = asked.length;
		decider.says = says;
		slack.say("D1", now, "U2", "tin mới");
		Object.assign(slack.all.at(-1)!, change);
		answers.push([matter({ fit: "skip" })]);
		await later(2);
		assert.equal(asked.length, before + 1);
		return asked.at(-1)!;
	};
	assert.doesNotMatch(await read({ ...QUIET_TALK, waiting: 0.3 }), /sorted already/);
	await read({ ...QUIET_TALK, worth: 0.5, lasting: 0.4 });
	await read(QUIET_TALK, { enclosed: ["ảnh.png"] });
	await read(QUIET_TALK, { mentionsOwner: true });
	assert.doesNotMatch(await read(new Error("down")), /sorted already/);
});

test("what the decision model is sure of holds for a single matter, and the writer is told", async () => {
	desks.createTopic("Tính năng A", "Mọi thứ về tính năng A");
	decider.mode = "on";
	decider.says = { waiting: 0.97, urgent: 0.95, channel: "T1", worth: 0.99 };
	slack.say("D1", now, "U2", "anh xem giúp em");
	answers.push([matter({ urgent: false, fit: "quick" })]);
	await later(2);
	assert.match(asked[0]!, /sorted already: someone waits for the owner: yes; urgent: yes; belongs to T1\./);
	const [item] = desks.openRequests();
	assert.deepEqual([item!.topic_id, item!.urgent], [1, true]);

	decider.says = { waiting: 0.01, request: "R1", settled: 0.98 };
	slack.say("D1", now, ME, "xong rồi nhé");
	answers.push([matter({ waiting: false, kind: "note" })]);
	await later(2);
	assert.equal(desks.openRequests().length, 0);

	decider.says = { waiting: 0.03, channel: "T1", worth: 0.9 };
	slack.say("D2", now, "U3", "việc một, việc hai");
	answers.push([matter({ summary: "một" }), matter({ summary: "hai" })]);
	await later(2);
	assert.deepEqual(
		desks.openRequests().map((i) => i.topic_id),
		[null, null],
		"with two matters nobody knows which was meant, and a request is never dropped",
	);
});

test("what a schedule says goes to its channel, which gets a place in the chat app, or else to the main one", async () => {
	const main = await store.threadAt(HOME);
	assert.equal(await desk.conversation(null), main);
	const { id, thread_id } = desks.createTopic("Trang thanh toán", "");
	assert.deepEqual([await desk.conversation(id), await desk.conversation(id)], [thread_id, thread_id]);
	assert.deepEqual(board.topics, ["Trang thanh toán"], "made once");
	assert.equal(desks.homeOf(id), "telegram:1:1");
	desks.closeTopic(id);
	assert.equal(await desk.conversation(id), main);
});
