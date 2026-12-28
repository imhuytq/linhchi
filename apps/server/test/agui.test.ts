import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { HttpAgent } from "@ag-ui/client";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { App } from "../src/app.ts";
import { createHttp, serveHttp } from "../src/channels/http.ts";
import type { HttpConfig } from "../src/config.ts";
import type { Store } from "../src/store.ts";
import { callContext } from "../src/tools.ts";
import { database, setup, tool, until } from "./helpers.ts";

let store: Store;
let drop: () => Promise<void>;
beforeEach(async () => ({ store, drop } = await database()));
afterEach(() => drop());

const TOKEN = "t".repeat(40);
const headers = { authorization: `Bearer ${TOKEN}` };
const UI = "http://localhost:3000";
const config: HttpConfig = { host: "127.0.0.1", port: 0, access: undefined, origins: [UI], apiToken: TOKEN };
const say = (text: string) => fauxAssistantMessage(text);
const use = (name: string, args = {}, text = "") =>
	fauxAssistantMessage([...(text ? [{ type: "text" as const, text }] : []), fauxToolCall(name, args)], {
		stopReason: "toolUse",
	});

/** The server, and the official client of the protocol, which checks the order and form of all events. */
async function start(t: { after(work: () => unknown): void }, options: Parameters<typeof setup>[1]) {
	const parts = setup(store, options);
	const app = { engine: parts.engine, store, mainThread: () => parts.engine.threadAt("notices") };
	const server = await serveHttp(config, app as unknown as App);
	t.after(async () => {
		await server.close();
		await parts.engine.idle();
	});
	const url = `http://127.0.0.1:${server.port}/api/agent`;
	const agent = (threadId: string) => new HttpAgent({ url, headers, threadId });
	/** Runs and returns the kinds of events, without repeats of the same kind. */
	const run = async (a: HttpAgent, input: Parameters<HttpAgent["runAgent"]>[0] = {}) => {
		const events: any[] = [];
		await a.runAgent(input, { onEvent: ({ event }) => void events.push(event) }).catch(() => {});
		return { events, kinds: events.map((e) => e.type).filter((k, i, all) => k !== all[i - 1]), last: events.at(-1) };
	};
	return { ...parts, url, agent, run };
}
const TEXT = ["TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END"];
const CALL = ["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"];

test("a ready-made client chats, sees the tools, and gets the conversation back", async (t) => {
	const { agent, run, requests } = await start(t, {
		coreTools: [tool("notes__search", "read", () => "3 kết quả")],
		responses: [use("notes__search", { text: "a" }, "Để em tìm"), say("Có 3 ghi chú"), say("Không có gì")],
	});
	const a = agent("chat-1");
	a.addMessage({ id: "u1", role: "user", content: "Tìm giúp" });
	const first = await run(a);
	assert.deepEqual(first.kinds, ["RUN_STARTED", ...TEXT, ...CALL, "TOOL_CALL_RESULT", ...TEXT, "RUN_FINISHED"]);
	assert.deepEqual(first.last.outcome, { type: "success" });
	assert.deepEqual(
		a.messages.map((m) => [m.role, m.content]),
		[
			["user", "Tìm giúp"],
			["assistant", "Để em tìm"],
			["tool", "3 kết quả"],
			["assistant", "Có 3 ghi chú"],
		],
	);
	a.addMessage({ id: "u2", role: "user", content: [{ type: "text", text: "Còn b?" }] });
	await run(a);
	assert.equal(requests.length, 3);
	assert.equal(requests[2]!.filter((m) => m.role === "user").length, 2, "only what is new was taken");

	const again = agent("chat-1");
	const opened = await run(again);
	assert.deepEqual(opened.kinds, ["RUN_STARTED", "MESSAGES_SNAPSHOT", "RUN_FINISHED"]);
	assert.deepEqual(
		again.messages.map((m) => m.content),
		["Tìm giúp", "Để em tìm", "3 kết quả", "Có 3 ghi chú", "Còn b?", "Không có gì"],
	);
	assert.deepEqual([again.messages[0]!.id, again.messages[4]!.id], ["u1", "u2"], "with the ids of the client");
	const [thread] = await store.listThreads(5);
	assert.deepEqual([thread!.id, thread!.title], ["chat-1", "Tìm giúp"], "it is in the list of the web page too");
	assert.deepEqual((await run(a)).kinds, opened.kinds, "a request sent again answers nothing twice");
	assert.equal(requests.length, 3);
});

test("a write waits for the answer to its interrupt", async (t) => {
	const done: string[] = [];
	const { agent, run } = await start(t, {
		coreTools: [tool("notion__create", "write", ({ text }) => void done.push(text))],
		responses: [use("notion__create", { text: "A" }), say("Đã tạo"), use("notion__create", { text: "B" }), say("Thôi")],
	});
	const a = agent("chat-1");
	a.addMessage({ id: "u1", role: "user", content: "Tạo A" });
	const asked = await run(a);
	assert.deepEqual(asked.kinds, ["RUN_STARTED", ...CALL, "RUN_FINISHED"]);
	const [question] = asked.last.outcome.interrupts;
	assert.equal(question.reason, "tool_approval");
	assert.match(question.message, /A/);
	assert.equal(question.toolCallId, asked.events.find((e) => e.type === "TOOL_CALL_START").toolCallId);
	assert.ok(Date.parse(question.expiresAt) > Date.now());
	assert.deepEqual((await run(agent("chat-1"))).last.outcome.interrupts, [question], "also after opening it again");

	const post = async (body: object) => {
		const answer = await fetch(a.url, {
			method: "POST",
			headers: { ...headers, "content-type": "application/json" },
			body: JSON.stringify({ threadId: "chat-1", runId: "r", messages: [], ...body }),
		});
		const lines = (await answer.text()).split("\n").filter((l) => l.startsWith("data: "));
		return { status: answer.status, last: lines.length > 0 ? JSON.parse(lines.at(-1)!.slice(6)) : undefined };
	};
	const yes = { interruptId: question.id, status: "resolved", payload: { approved: true } };
	const refused = async (body: object) => (await post(body)).last.code;
	assert.equal(await refused({ messages: [{ id: "u9", role: "user", content: "x" }] }), "interrupt_open");
	assert.equal(await refused({ resume: [{ ...yes, payload: {} }] }), "interrupt_payload");
	assert.equal(await refused({ resume: [yes, { ...yes, interruptId: "none" }] }), "interrupt_unknown");
	assert.equal(await refused({ threadId: "chat-2", resume: [yes] }), "interrupt_unknown");
	assert.deepEqual(done, [], "none of these did anything");

	const resumed = await run(a, { resume: [yes as any] });
	assert.deepEqual(resumed.kinds, ["RUN_STARTED", "TOOL_CALL_RESULT", ...TEXT, "RUN_FINISHED"]);
	assert.deepEqual(done, ["A"]);
	assert.deepEqual((await post({ resume: [yes] })).last.outcome, { type: "success" }, "the same answer again");
	assert.equal(await refused({ resume: [{ ...yes, status: "cancelled" }] }), "interrupt_closed");
	assert.deepEqual(done, ["A"]);

	a.addMessage({ id: "u2", role: "user", content: "Tạo B" });
	const [second] = (await run(a)).last.outcome.interrupts;
	const no = { interruptId: second.id, status: "resolved" as const, payload: { approved: false } };
	assert.deepEqual((await run(a, { resume: [no] })).last.outcome, { type: "success" });
	assert.deepEqual(done, ["A"]);

	for (const body of [{ threadId: "" }, { threadId: "a b" }, { messages: "x" }, { runId: 1 }])
		assert.equal((await post(body)).status, 400);
	const picture = { type: "image", source: { type: "url", value: "https://a.b/c.png" } };
	assert.equal((await post({ messages: [{ id: "u3", role: "user", content: [picture] }] })).status, 400);
});

test("a question in the middle of a call ends the run for the client, and the answer goes on with it", async (t) => {
	const asks = tool("shop__order", "read", async () =>
		(await callContext.getStore()!.confirm("shop__order", "Đặt nhé?")) ? "đã đặt" : "không đặt",
	);
	const { agent, run } = await start(t, { coreTools: [asks], responses: [use("shop__order"), say("Xong rồi")] });
	const a = agent("chat-1");
	a.addMessage({ id: "u1", role: "user", content: "Đặt đi" });
	const asked = await run(a);
	assert.deepEqual(asked.kinds, ["RUN_STARTED", ...CALL, "RUN_FINISHED"]);
	const [question] = asked.last.outcome.interrupts;
	assert.deepEqual([question.message, question.toolCallId], ["Đặt nhé?", undefined]);
	const answer = { interruptId: question.id, status: "resolved" as const, payload: { approved: true } };
	const rest = await run(a, { resume: [answer] });
	assert.deepEqual(rest.kinds, ["RUN_STARTED", "TOOL_CALL_RESULT", ...TEXT, "RUN_FINISHED"]);
	assert.equal(rest.events.find((e) => e.type === "TOOL_CALL_RESULT").content, "đã đặt");
});

test("failures are told, a stop ends the run, and work goes on when the reader leaves", async (t) => {
	let go = () => {};
	const slow = tool("web__read", "read", (_args, signal) =>
		Promise.race([
			new Promise<string>((resolve) => (go = () => resolve("trang"))),
			new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")))),
		]),
	);
	const { agent, run, engine } = await start(t, {
		coreTools: [slow],
		responses: [
			fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded" }),
			use("web__read"),
			use("web__read"),
			say("Đọc xong"),
		],
	});
	const a = agent("chat-1");
	a.addMessage({ id: "u1", role: "user", content: "x" });
	const wrong = await run(a);
	assert.deepEqual([wrong.last.type, wrong.last.code], ["RUN_ERROR", "model"]);
	assert.ok(!JSON.stringify(wrong.events).includes("overloaded"));
	assert.equal(JSON.stringify(wrong.events).split("chưa gọi được model").length, 2, "told once");

	const b = agent("chat-2");
	b.addMessage({ id: "u1", role: "user", content: "đọc" });
	const stopped = run(b);
	await until(() => engine.running("chat-2"));
	await until(async () => (await store.transcript("chat-2", 9)).some((m) => m.payload.role === "assistant"));
	await engine.stop("chat-2");
	assert.deepEqual((await stopped).last.outcome, { type: "cancelled" });

	const c = agent("chat-3");
	c.addMessage({ id: "u1", role: "user", content: "đọc" });
	const left = run(c);
	await until(async () => (await store.transcript("chat-3", 9)).some((m) => m.payload.role === "assistant"));
	c.abortRun();
	await left;
	const back = agent("chat-3");
	const rest = run(back);
	await new Promise((r) => setTimeout(r, 50));
	go();
	assert.deepEqual((await rest).kinds, [
		...["RUN_STARTED", "MESSAGES_SNAPSHOT", "TOOL_CALL_RESULT"],
		...TEXT,
		"RUN_FINISHED",
	]);
	assert.equal(back.messages.at(-1)!.content, "Đọc xong");
});

test("a page elsewhere may use the API only when it is listed and has the key", async () => {
	const { engine } = setup(store, {});
	const app = { engine, store, mainThread: () => engine.threadAt("notices") } as unknown as App;
	const http = createHttp(config, app);
	const from = (origin: string, more = {}) =>
		http.request("/api/threads", {
			method: "POST",
			headers: { host: "127.0.0.1:8787", origin, "content-type": "application/json", ...more },
			body: "{}",
		});
	const allowed = await from(UI, headers);
	assert.deepEqual([allowed.status, allowed.headers.get("access-control-allow-origin")], [201, UI]);
	assert.equal(allowed.headers.get("access-control-allow-credentials"), null);
	assert.equal((await from(UI)).status, 403);
	const other = await from("http://localhost:4000", headers);
	assert.deepEqual([other.status, other.headers.get("access-control-allow-origin")], [403, null]);
	const ask = await http.request("/api/agent", {
		method: "OPTIONS",
		headers: { origin: UI, "access-control-request-method": "POST", "access-control-request-headers": "authorization" },
	});
	assert.equal(ask.headers.get("access-control-allow-origin"), UI);
	assert.match(ask.headers.get("access-control-allow-headers")!, /authorization/);
});
