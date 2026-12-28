import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { Vault } from "../src/accounts/vault.ts";
import { Ai, BadChoice } from "../src/engine/ai.ts";
import { compactAt, fit } from "../src/engine/fit.ts";
import { Spending } from "../src/spending.ts";
import { database } from "./helpers.ts";

const KEY = "key-for-tests-only";
let base: Awaited<ReturnType<typeof database>>;
let secrets: string;
let server: Server;
let address: string;
/** How the stand-in behaves: like vLLM, unless told otherwise. */
let has: { models: object[]; key?: string; callsTools: boolean };
let calls: { path: string; auth: string | undefined; body: any }[];
beforeEach(async () => {
	base = await database();
	secrets = mkdtempSync(join(tmpdir(), "own-"));
	calls = [];
	has = { models: [{ id: "acme/writer", object: "model", max_model_len: 65_536 }], callsTools: true };
	server = createServer(async (request, response) => {
		let text = "";
		for await (const chunk of request) text += chunk;
		const body = text ? JSON.parse(text) : undefined;
		const auth = request.headers.authorization;
		calls.push({ path: request.url!, auth, body });
		const json = (status: number, value: object) =>
			response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
		if (has.key && auth !== `Bearer ${has.key}`) return json(401, { error: "Unauthorized" });
		if (request.url === "/v1/models") return json(200, { object: "list", data: has.models });
		if (request.url !== "/v1/chat/completions") return json(404, { detail: "Not Found" });
		const said =
			body.tools && has.callsTools
				? {
						tool_calls: [
							{ index: 0, id: "c1", type: "function", function: { name: "check", arguments: '{"word":"ok"}' } },
						],
					}
				: { content: "ok" };
		const usage = { prompt_tokens: 40, completion_tokens: 5, total_tokens: 45 };
		const chunk = (delta: object, finish: string | null) => ({
			...{ id: "x", object: "chat.completion.chunk", created: 1, model: body.model },
			choices: [{ index: 0, delta, finish_reason: finish }],
		});
		response.writeHead(200, { "content-type": "text/event-stream" });
		for (const part of [
			chunk({ role: "assistant", ...said }, null),
			chunk({}, "tool_calls" in said ? "tool_calls" : "stop"),
			{ ...chunk({}, null), choices: [], usage },
		])
			response.write(`data: ${JSON.stringify(part)}\n\n`);
		response.end("data: [DONE]\n\n");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterEach(async () => {
	server.closeAllConnections();
	server.close();
	rmSync(secrets, { recursive: true });
	await base.drop();
});

const open = () =>
	Ai.open({
		store: base.store,
		vault: new Vault(secrets),
		spending: new Spending(base.db),
		usual: { provider: "anthropic", model: "claude-sonnet-5-6" },
	});
const own = (details: object, more = {}) => ({
	part: "writer" as const,
	provider: "own",
	model: "",
	details,
	...more,
});
const wrong = async (ai: Ai, change: ReturnType<typeof own>) => {
	const error = await ai.change(change).then(
		() => assert.fail("accepted"),
		(e) => e,
	);
	assert.ok(error instanceof BadChoice, String(error));
	return error.message;
};

test("a server of one's own needs only its address: it says itself what it has", async () => {
	const ai = await open();
	assert.deepEqual(ai.info().providers.find((p) => p.own)!.writers, []);
	await ai.change(own({ address: `${address}/chat/completions` }));
	const again = await open();
	assert.equal(again.problem(), undefined, "no key is needed");
	assert.deepEqual(
		[again.writer.id, again.writer.contextWindow, again.writer.baseUrl],
		["acme/writer", 65_536, address],
	);
	assert.equal(await again.ask("requests")("Be brief", "chào"), "ok");
	const { body } = calls.at(-1)!;
	assert.deepEqual([body.model, body.messages[0].role, "store" in body], ["acme/writer", "system", false]);
	assert.ok(body.max_tokens > 0);
	assert.deepEqual(readdirSync(secrets), []);
	const { details, writers } = again.info().providers.find((p) => p.own)!;
	assert.deepEqual(
		[details.map((d) => d.value), writers.map((w) => [w.id, w.context])],
		[[address, ""], [["acme/writer", 65_536]]],
	);
});

test("what is wrong with a server is said in words that help", async () => {
	const gone = createServer();
	await new Promise<void>((resolve) => gone.listen(0, "127.0.0.1", resolve));
	const closed = (gone.address() as AddressInfo).port;
	await new Promise((resolve) => gone.close(resolve));
	const ai = await open();
	assert.match(await wrong(ai, own({ address: "ftp://x" })), /địa chỉ/);
	assert.match(await wrong(ai, own({ address: "http://user:pw@127.0.0.1/v1" })), /địa chỉ/);
	assert.match(await wrong(ai, own({ address: `http://127.0.0.1:${closed}/v1` })), /Không kết nối được.*ECONNREFUSED/);
	assert.match(await wrong(ai, own({ address: address.replace("/v1", "") })), /\/v1/);
	has.models = [{ id: "a" }, { id: "b" }];
	assert.match(await wrong(ai, own({ address })), /a, b/);
	assert.match(await wrong(ai, own({ address }, { model: "a" })), /không cho biết ngữ cảnh/);
	assert.match(await wrong(ai, own({ address, context: "8192" }, { model: "a" })), /nhỏ quá/);
	has.callsTools = false;
	assert.match(await wrong(ai, own({ address, context: "65536" }, { model: "a" })), /--enable-auto-tool-choice/);
	assert.equal(ai.writer.provider, "anthropic", "nothing was taken over");
	has.callsTools = true;
	await ai.change(own({ address, context: "65536" }, { model: "a" }));
	assert.deepEqual([ai.writer.id, ai.writer.contextWindow], ["a", 65_536]);
});

test("its key is kept in a file, and goes to no other address", async () => {
	has.key = KEY;
	const ai = await open();
	assert.match(await wrong(ai, own({ address })), /đòi khoá/);
	await ai.change(own({ address }, { key: KEY }));
	assert.deepEqual(readdirSync(secrets), ["own-api-key"]);
	await (await open()).change(own({}));
	assert.equal(calls.at(-1)!.auth, `Bearer ${KEY}`, "nothing has to be typed again");

	const elsewhere = address.replace("127.0.0.1", "localhost");
	const before = calls.length;
	assert.match(await wrong(ai, own({ address: elsewhere })), /đòi khoá/);
	assert.ok(calls.slice(before).every((c) => !c.auth));
	assert.equal(ai.writer.baseUrl, address);
	has.key = undefined as never;
	await ai.change(own({ address: elsewhere }));
	assert.deepEqual(readdirSync(secrets), [], "the key of the old address is gone");
});

const result = (text: string) =>
	({ role: "toolResult", toolCallId: "c", toolName: "t", content: [{ type: "text", text }] }) as ToolResultMessage;
const asked = { role: "user", content: "hỏi", timestamp: 0 } as Message;
const answer = { role: "assistant", content: [{ type: "text", text: "đáp" }] } as AssistantMessage;

test("a long conversation fits a small model: old results make room first", () => {
	const all = [asked, result("a".repeat(40_000)), answer, result("b".repeat(50_000)), asked];
	assert.equal(fit(all, { contextWindow: 1_000_000 }), all, "left as it is, so that the cache holds");
	const some = fit(all, { contextWindow: 32_000 });
	assert.ok(JSON.stringify(some[1]).length < 1000);
	assert.equal(some[3], all[3], "the latest stays whole while it can");
	const long = fit([asked, result("a".repeat(40_000)), result("b".repeat(90_000))], { contextWindow: 32_000 });
	const length = JSON.stringify(long).length;
	assert.ok(length < 60_100 && length > 55_000, String(length));
	assert.equal((all[1] as ToolResultMessage).content[0]!.type === "text", true);

	assert.deepEqual(
		[1_000_000, 200_000, 128_000, 64_000, 32_000, 0].map((contextWindow) => compactAt({ contextWindow }, 100_000)),
		[100_000, 100_000, 95_000, 32_000, 16_000, 100_000],
	);
});

test("a server is set up first, and its model is chosen afterwards", async () => {
	const ai = await open();
	const of = () => ai.info().providers.find((p) => p.own)!;
	assert.equal(of().ready, false);
	await assert.rejects(ai.setAccess("own", { details: { address: "http://127.0.0.1:1/v1" } }), BadChoice);
	await ai.setAccess("own", { details: { address } });
	assert.deepEqual([of().ready, of().writers, ai.writer.provider], [true, [], "anthropic"]);
	assert.deepEqual(await ai.test("own"), ["acme/writer"], "what it has");
	await ai.change({ part: "writer", provider: "own", model: "" });
	assert.deepEqual([ai.writer.id, of().usedBy], ["acme/writer", ["writer"]]);
	assert.deepEqual(await ai.test("own"), ["acme/writer"]);

	// It moved, and has another model there.
	has.models = [{ id: "acme/next", max_model_len: 40_000 }];
	const elsewhere = address.replace("127.0.0.1", "localhost");
	await ai.setAccess("own", { key: KEY, details: { address: elsewhere } });
	assert.deepEqual([ai.writer.id, ai.writer.baseUrl, readdirSync(secrets)], ["acme/next", elsewhere, ["own-api-key"]]);
	await assert.rejects(ai.drop("own"), BadChoice);
});
