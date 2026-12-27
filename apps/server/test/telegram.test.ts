import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fauxToolCall as call, fauxAssistantMessage as say } from "@earendil-works/pi-ai/providers/faux";
import { assistantFor, Channels } from "../src/accounts/channels.ts";
import type { Desk } from "../src/desk/desk.ts";
import { HomeGone } from "../src/plugin.ts";
import { split, Telegram } from "../src/plugins/telegram/telegram.ts";
import { database, setup, tool, until } from "./helpers.ts";

const OWNER = 1001;
/** A local stand-in for api.telegram.org. */
const sent: { method: string; body: any }[] = [];
const updates: object[] = [];
let respond: (method: string, body: any) => object | undefined = () => undefined;
let nextUpdate = 1;
let nextMessage = 500;
const server = createServer(async (request, response) => {
	let text = "";
	for await (const chunk of request) text += chunk;
	const method = request.url!.split("/").at(-1)!;
	const body = text ? JSON.parse(text) : {};
	let result: unknown = true;
	if (method === "getMe") result = { id: 1, is_bot: true, first_name: "B", username: "b_bot" };
	else if (method === "getUpdates") {
		if (updates.length === 0) await new Promise((r) => setTimeout(r, 15));
		result = updates.splice(0);
	} else {
		sent.push({ method, body });
		const special = respond(method, body);
		if (special)
			return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(special));
		if (/^send(Rich)?Message$/.test(method))
			result = { message_id: nextMessage++, date: 0, chat: { id: OWNER, type: "private" } };
	}
	response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, result }));
});
let apiRoot = "";
before(async () => {
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	apiRoot = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
	server.close();
	server.closeAllConnections();
});

const user = (id: number) => ({ id, is_bot: false, first_name: "x" });
const push = (update: object) => updates.push({ update_id: nextUpdate++, ...update });
const text = (value: string, options: { from?: number; topic?: number; chat?: object; id?: number } = {}) =>
	push({
		message: {
			message_id: options.id ?? nextMessage++,
			date: 0,
			chat: options.chat ?? { id: options.from ?? OWNER, type: "private", first_name: "x" },
			from: user(options.from ?? OWNER),
			text: value,
			...(options.topic ? { message_thread_id: options.topic, is_topic_message: true } : {}),
			...(value.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: value.length }] } : {}),
		},
	});
const click = (data: string, from = OWNER) =>
	push({
		callback_query: {
			id: "c",
			chat_instance: "i",
			from: user(from),
			data,
			message: { message_id: 1, date: 0, chat: { id: from, type: "private", first_name: "x" } },
		},
	});
const of = (method: string) => sent.filter((s) => s.method === method).map((s) => s.body);

test("the bot answers only its owner, per topic, with approval buttons and stop", async (t) => {
	const { store, drop } = await database();
	const channel = new Telegram({ token: "1:test", ownerId: OWNER, apiRoot, liveMs: 20 });
	let ran = 0;
	let aborted = false;
	const channels = new Channels(() => [["telegram", channel]]);
	const { engine, requests } = setup(store, {
		channel: channels as never,
		responses: [
			say("**Chào** anh"),
			say(call("notion__create", { text: "*nguyên văn* https://a.test" }), { stopReason: "toolUse" }),
			say("Đã tạo"),
			say(call("s__slow", {}), { stopReason: "toolUse" }),
		],
		coreTools: [
			tool("notion__create", "write", () => ran++),
			tool(
				"s__slow",
				"read",
				(_a, signal) =>
					new Promise((_r, reject) =>
						signal!.addEventListener("abort", () => {
							aborted = true;
							reject(new Error("x"));
						}),
					),
			),
		],
	});
	const entered: unknown[][] = [];
	const renamed: string[] = [];
	const desk = {
		entered: async (_id: string, isChannel: boolean, title: string) => void entered.push([isChannel, title]),
		rename: async (_id: string, title: string) => void renamed.push(title),
	} as unknown as Desk;
	const mainThread = () => engine.threadAt(`telegram:${OWNER}:0`);
	channel.connect(
		assistantFor("telegram", () => ({ engine, desk, channels, mainThread })),
		() => "T",
	);
	const polling = channel.run();
	t.after(async () => {
		await channel.bot.stop();
		await polling;
		await drop();
	});

	text("người lạ", { from: 2002 });
	text("trong nhóm", { chat: { id: -5, type: "group", title: "g" } });
	click("approve:00000000-0000-0000-0000-000000000000", 2002);
	text("chào", { topic: 77, id: 9 });
	text("chào", { topic: 77, id: 9 });
	await until(() => of("sendRichMessage").length === 1, "answer");
	await engine.idle();
	assert.equal(requests.length, 1);
	assert.deepEqual(of("sendRichMessage")[0], {
		chat_id: OWNER,
		rich_message: { markdown: "**Chào** anh" },
		message_thread_id: 77,
	});
	assert.deepEqual(
		[...new Set(sent.map((s) => `${s.method}:${s.body.chat_id}`))].sort(),
		["deleteWebhook:undefined", `sendMessageDraft:${OWNER}`, `sendRichMessage:${OWNER}`],
		"strangers get no reaction at all",
	);
	assert.deepEqual([of("sendMessageDraft")[0].can_stop, of("sendMessageDraft")[0].message_thread_id], [true, 77]);

	text("tạo trang", { topic: 88 });
	await until(() => of("sendMessage").length === 1, "card");
	const card = of("sendMessage")[0];
	assert.equal(card.message_thread_id, 88);
	assert.equal(card.parse_mode, undefined);
	assert.match(card.text, /- text: \*nguyên văn\* https:\/\/a\.test/);
	const [approve, deny] = card.reply_markup.inline_keyboard[0];
	assert.match(deny.callback_data, /^deny:/);
	await engine.idle();
	click(approve.callback_data, 2002);
	click(approve.callback_data);
	click(approve.callback_data);
	click(deny.callback_data);
	await until(() => of("answerCallbackQuery").length === 3, "clicks");
	await engine.idle();
	assert.equal(ran, 1);
	assert.match(of("editMessageText")[0].text, /✅ Đã thực hiện$/);
	assert.equal(of("sendRichMessage")[1].rich_message.markdown, "Đã tạo");

	text("việc lâu", { topic: 99 });
	await until(() => of("sendMessageDraft").some((d) => d.text === "⏳ s__slow"), "progress");
	push({
		stopped_message_generation: {
			chat: { id: 2002, type: "private", first_name: "x" },
			message_thread_id: 99,
			draft_id: 1,
		},
	});
	push({
		stopped_message_generation: {
			chat: { id: OWNER, type: "private", first_name: "x" },
			message_thread_id: 99,
			draft_id: 1,
		},
	});
	await until(() => aborted, "stop");
	await engine.idle();

	assert.deepEqual(entered[0], [true, "chào"], "a topic is a channel");
	const created = (topic: object) =>
		push({
			message: {
				message_id: nextMessage++,
				date: 0,
				chat: { id: OWNER, type: "private", first_name: "x" },
				from: user(OWNER),
				is_topic_message: true,
				message_thread_id: 78,
				forum_topic_created: { icon_color: 1, ...topic },
			},
		});
	created({ name: "New Chat", is_name_implicit: true });
	created({ name: "Đà Lạt" });
	await until(() => renamed.length > 0, "the new topic");
	assert.deepEqual(renamed, ["Đà Lạt"], "a made-up name is none");
});

test("a long card is shown whole, with the buttons on its last part", async () => {
	const channel = new Telegram({ token: "1:test", ownerId: OWNER, apiRoot });
	sent.length = 0;
	const preview = Array.from({ length: 700 }, (_, i) => `dòng ${i}`).join("\n");
	const approval = { id: "x", preview } as never;
	const ref = await channel.askApproval(`${OWNER}:0`, approval);
	const parts = of("sendMessage");
	assert.ok(parts.length > 1);
	assert.equal(parts.map((p) => p.text).join("\n"), `⚠️ Cần anh duyệt\n\n${preview}`);
	assert.deepEqual(
		parts.map((p) => !!p.reply_markup),
		parts.map((_, i) => i === parts.length - 1),
	);
	await channel.closeApproval(`${OWNER}:0`, { ...(approval as object), card_ref: ref } as never, "✅ Đã thực hiện");
	assert.equal(of("editMessageText")[0].text, `${parts.at(-1).text}\n\n✅ Đã thực hiện`);
});

test("falls back to plain text, waits out rate limits, and never loses a deleted topic's answer", async () => {
	const channel = new Telegram({ token: "1:test", ownerId: OWNER, apiRoot });
	sent.length = 0;
	let limited = false;
	respond = (method, body) => {
		if (method === "sendRichMessage") return { ok: false, error_code: 400, description: "Bad Request: can't parse" };
		if (method === "sendMessage" && !limited) {
			limited = true;
			return { ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 0.01 } };
		}
		if (method === "sendMessage" && body.message_thread_id)
			return { ok: false, error_code: 400, description: "Bad Request: message thread not found" };
		return undefined;
	};
	await channel.deliver(`${OWNER}:5`, "xin *chào");
	assert.deepEqual(of("sendMessage").at(-1), { chat_id: OWNER, text: "xin *chào" });
	respond = () => ({ ok: false, error_code: 502, description: "Bad Gateway" });
	await assert.rejects(channel.deliver(`${OWNER}:5`, "x"));
	respond = () => undefined;
});

test("long text is cut at natural places without losing anything", () => {
	const body = Array.from({ length: 900 }, (_, i) => `Đoạn ${i} 🎉`).join("\n");
	const parts = split(body);
	assert.ok(parts.length > 1 && parts.every((p) => p.length <= 4096));
	assert.equal(parts.join("\n"), body);
	assert.equal(split("🎉".repeat(3000)).join(""), "🎉".repeat(3000));
	assert.ok(split("🎉".repeat(3000)).every((p) => p.isWellFormed()));
	assert.deepEqual(split("  "), []);
});

test("request cards: topics, buttons, replies to a card, and a deleted topic", async () => {
	const { store, drop } = await database();
	const channel = new Telegram({ token: "1:x", ownerId: OWNER, apiRoot });
	const pressed: unknown[] = [];
	const closed: number[] = [];
	const desk = {
		button: async (...args: unknown[]) => {
			pressed.push(args);
			return "Đã xong";
		},
		requestAt: async (_home: string, ref: string) => (ref === "77" ? 12 : undefined),
		topicOf: () => ({ id: 4 }),
		closeTopic: async (id: number) => void closed.push(id),
		entered: async () => {},
	} as unknown as Desk;
	const channels = new Channels(() => [["telegram", channel]]);
	const { engine, requests } = setup(store, { channel: channels as never, responses: [say("dạ")] });
	const mainThread = () => engine.threadAt(`telegram:${OWNER}:0`);
	respond = (method, body) => {
		if (method === "createForumTopic") return { ok: true, result: { message_thread_id: 9, name: body.name } };
		if (body.message_thread_id === 8)
			return { ok: false, error_code: 400, description: "Bad Request: message thread not found" };
		return undefined;
	};
	sent.length = 0;
	try {
		assert.equal(await channel.createTopic("Tính năng A"), `${OWNER}:9`);
		const card = {
			text: "<b>chữ của người khác</b>",
			links: [{ label: "Mở Slack", url: "https://x.slack.com/a" }],
			buttons: [[{ label: "Xong", data: "item:done:12" }]],
		};
		await channel.post(`${OWNER}:9`, card, true);
		const [message] = of("sendMessage");
		assert.deepEqual(
			[message.text, message.parse_mode, message.message_thread_id, message.disable_notification],
			[card.text, undefined, 9, true],
		);
		assert.equal(message.reply_markup.inline_keyboard.length, 2);
		await assert.rejects(channel.post(`${OWNER}:8`, card, true), HomeGone);

		channel.connect(
			assistantFor("telegram", () => ({ engine, desk, channels, mainThread })),
			() => "T",
		);
		void channel.run();
		click("item:done:12", 666);
		click("item:to:12:new");
		await until(() => pressed.length === 1, "the press");
		assert.deepEqual(pressed[0], ["item:to:12:new"], "only Minh's presses count");
		text("/dong", { topic: 9 });
		await until(() => of("sendMessage").some((m) => m.text.startsWith("Em đã đóng kênh này")), "the channel to close");
		assert.deepEqual(closed, [4]);
		push({
			message: {
				message_id: nextMessage++,
				date: 0,
				chat: { id: OWNER, type: "private", first_name: "x" },
				from: user(OWNER),
				text: "ừ, 3h nhé",
				message_thread_id: 9,
				is_topic_message: true,
				reply_to_message: { message_id: 77, date: 0, chat: { id: OWNER, type: "private", first_name: "x" } },
			},
		});
		await until(() => requests.length === 1, "the reply");
		assert.match(JSON.stringify(requests[0]), /\[↩ R12\] ừ, 3h nhé/);
	} finally {
		respond = () => undefined;
		await channel.bot.stop();
		await engine.close(1000);
		await drop();
	}
});
