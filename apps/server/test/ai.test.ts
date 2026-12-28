import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import { Vault } from "../src/accounts/vault.ts";
import { Ai, BadChoice } from "../src/engine/ai.ts";
import { Spending } from "../src/spending.ts";
import { database } from "./helpers.ts";

const ACCOUNT = "0123456789abcdef".repeat(2);
const KEY = "key-for-tests-only";
const QUESTIONS = {
	asks: { type: "bool" as const, instructions: "Asks?", criteria: { true: "yes", false: "no" } },
	where: { type: "choice" as const, instructions: "Where?", criteria: { T1: "Work", none: "None" } },
};

/** What Anthropic answers with after some thinking, which it seals. */
const thought = () => {
	const events = [
		{
			type: "message_start",
			message: {
				id: "m1",
				type: "message",
				role: "assistant",
				content: [],
				usage: { input_tokens: 5, output_tokens: 1 },
			},
		},
		{ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
		{ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Hm." } },
		{ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "c2VhbGVk" } },
		{ type: "content_block_stop", index: 0 },
		{ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
		{ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "ok" } },
		{ type: "content_block_stop", index: 1 },
		{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } },
		{ type: "message_stop" },
	];
	const text = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
	return new Response(text, { headers: { "content-type": "text/event-stream" } });
};

let base: Awaited<ReturnType<typeof database>>;
let secrets: string;
let calls: { url: string; auth: string | null; headers: Headers; body: any }[];
let refuse: boolean;
beforeEach(async () => {
	base = await database();
	secrets = mkdtempSync(join(tmpdir(), "ai-"));
	calls = [];
	refuse = false;
	// The services as their documentation describes them.
	mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(input, init);
		const body = JSON.parse(await request.text());
		calls.push({ url: request.url, auth: request.headers.get("authorization"), headers: request.headers, body });
		if (refuse) return Response.json({ success: false, errors: [{ message: `No such key ${KEY}` }] }, { status: 401 });
		if (request.url.includes("api.anthropic.com")) return thought();
		if (request.url.endsWith("/v1/decisions")) {
			const answers = body.questions.map((q: any) =>
				q.type === "choice"
					? {
							type: "choice",
							name: q.name,
							choice: q.choices[0].value,
							confidence: 0.9,
							probabilities: q.choices.map((c: any, i: number) => ({ value: c.value, probability: i ? 0 : 1 })),
						}
					: { type: "predicate", name: q.name, probability: 0.97 },
			);
			return Response.json({
				model: body.model,
				answers,
				usage: { input_tokens: 1000, output_tokens: 0, total_tokens: 1000 },
			});
		}
		const { questions } = body.input ?? body;
		const answers = Object.fromEntries(
			Object.entries<any>(questions).map(([id, q]) => [
				id,
				q.type === "choice"
					? {
							type: "choice",
							choice: Object.keys(q.criteria)[0],
							confidence: 1,
							probabilities: Object.fromEntries(Object.keys(q.criteria).map((c, i) => [c, i ? 0 : 1])),
						}
					: { type: "noul", noul: 0.97 },
			]),
		);
		const result = { model: "x", answers, usage: { input_tokens: 1000, output_tokens: 0 } };
		return Response.json(body.input ? { success: true, result } : result);
	});
});
afterEach(async () => {
	mock.restoreAll();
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

test("without a choice Anthropic writes and nothing decides", async () => {
	const ai = await open();
	assert.equal(ai.mode, "off");
	assert.equal(ai.writer.provider, "anthropic");
	assert.match(ai.problem()!, /anthropic-api-key/);
	await new Vault(secrets).setKey("anthropic-api-key", KEY);
	assert.equal((await open()).problem(), undefined);
	await assert.rejects(ai.decide("requests", {}, QUESTIONS));
	assert.equal(calls.length, 0);
});

test("every service that decides is reached at its own address, with the key and what it costs", async () => {
	for (const [provider, model, url] of [
		["cloudflare-workers-ai", "@cf/cloudflare/clef-2", `/accounts/${ACCOUNT}/ai/run`],
		["openai", "gpt-6-luna", "https://api.openai.com/v1/decisions"],
		["typesafe", "jev-latest", "https://api.typesafe.ai/v1/systemone"],
		["openrouter", "google/gemini-decision-2", "openrouter.ai/api/v1/systemone"],
	] as const) {
		const ai = await open();
		const details = provider === "cloudflare-workers-ai" ? { account: ACCOUNT } : {};
		await ai.change({ part: "decider", provider, model, key: KEY, mode: "on", details });
		assert.equal(ai.mode, "on", provider);
		const answers = await ai.decide("requests", { text: "chào" }, QUESTIONS);
		assert.deepEqual(
			[answers.asks, answers.where?.type === "choice" && answers.where.choice],
			[{ type: "bool", probability: 0.97 }, "T1"],
		);
		const { url: called, auth } = calls.at(-1)!;
		assert.ok(called.includes(url), `${provider}: ${called}`);
		assert.equal(auth, `Bearer ${KEY}`);
	}
	const spent = base.sql(
		"select model, input, round(usd, 8) as usd from spending where purpose = 'requests' order by id",
	);
	assert.deepEqual(spent[0], { model: "@cf/cloudflare/clef-2", input: 1000, usd: 0.00024 });
	assert.equal(spent.length, 4);
});

test("a choice counts only once it was tried, survives a restart, and never shows its key", async () => {
	const ai = await open();
	const clef = {
		part: "decider" as const,
		provider: "cloudflare-workers-ai",
		model: "@cf/cloudflare/clef-2",
		mode: "on" as const,
	};
	const wrong = (change: object) =>
		ai.change({ ...clef, ...change }).then(
			() => assert.fail("accepted"),
			(error) => {
				assert.ok(error instanceof BadChoice, String(error));
				return error.message;
			},
		);
	assert.match(await wrong({}), /khoá/);
	assert.match(await wrong({ key: KEY, details: { account: "../x" } }), /Account ID/);
	assert.match(await wrong({ key: KEY, details: { account: ACCOUNT }, model: "clef-9" }), /clef-9/);
	assert.equal(calls.length, 0);
	refuse = true;
	const why = await wrong({ key: KEY, details: { account: ACCOUNT } });
	assert.match(why, /từ chối/);
	assert.ok(!why.includes(KEY), "services may repeat the key");
	assert.deepEqual([readdirSync(secrets), ai.mode], [[], "off"]);

	refuse = false;
	await ai.change({ ...clef, key: KEY, details: { account: ACCOUNT } });
	const file = join(secrets, "cloudflare-api-token");
	assert.deepEqual([readFileSync(file, "utf8"), statSync(file).mode & 0o777], [`${KEY}\n`, 0o600]);
	const again = await open();
	assert.equal(again.mode, "on");
	const info = await again.info();
	assert.ok(!JSON.stringify(info).includes(KEY));
	assert.deepEqual(info.decider, { provider: clef.provider, model: clef.model });
	const from = info.providers.find((p) => p.id === clef.provider)!;
	assert.deepEqual([from.hasKey, from.details], [true, [{ id: "account", value: ACCOUNT, optional: false }]]);
	const before = calls.length;
	await again.change({ ...clef, mode: "off" });
	assert.deepEqual([again.mode, calls.length], ["off", before], "turning it off needs no call");
});

test("every service of Pi that takes a key can be chosen, with what else it needs", async () => {
	const ai = await open();
	const { providers } = await ai.info();
	assert.ok(providers.length > 35);
	assert.ok(providers.every((p) => p.own || p.writers.length + p.deciders.length > 0));
	// These have only a sign-in, which there is no screen for.
	for (const id of ["openai-codex", "github-copilot"]) assert.ok(!providers.some((p) => p.id === id), id);

	refuse = true;
	const why = (provider: string, details = {}) => {
		const model = providers.find((p) => p.id === provider)!.writers[0]!.id;
		return ai.change({ part: "writer", provider, model, key: KEY, details }).then(
			() => assert.fail("accepted"),
			(error) => {
				assert.ok(error instanceof BadChoice, String(error));
				return error.message;
			},
		);
	};
	for (const [provider, details, url, header, sent] of [
		["groq", {}, "https://api.groq.com/", "authorization", `Bearer ${KEY}`],
		["google-vertex", {}, "https://aiplatform.googleapis.com/", "x-goog-api-key", KEY],
		["azure", { resource: "mine" }, "https://mine.openai.azure.com/", "api-key", KEY],
		[
			"cloudflare-ai-gateway",
			{ account: ACCOUNT, gateway: "home" },
			`https://gateway.ai.cloudflare.com/v1/${ACCOUNT}/home/`,
			"cf-aig-authorization",
			`Bearer ${KEY}`,
		],
	] as const) {
		assert.match(await why(provider, details), /từ chối/);
		const { url: called, headers } = calls.at(-1)!;
		assert.ok(called.startsWith(url), called);
		assert.equal(headers.get(header), sent, provider);
	}

	// They become part of the address that the key is sent to.
	const before = calls.length;
	assert.match(await why("azure"), /resource/);
	assert.match(await why("azure", { resource: "evil.example/x" }), /resource/);
	assert.match(await why("cloudflare-ai-gateway", { account: ACCOUNT, gateway: "../x" }), /Gateway ID/);
	assert.match(await why("amazon-bedrock", { region: "evil.example#" }), /vùng/);
	assert.equal(calls.length, before);
	assert.deepEqual(readdirSync(secrets), []);
});

test("the account id of the first version is still known", async () => {
	await base.store.setSetting("models", { mode: "on", accounts: { "cloudflare-workers-ai": ACCOUNT } });
	const from = (await (await open()).info()).providers.find((p) => p.id === "cloudflare-workers-ai")!;
	assert.deepEqual(from.details, [{ id: "account", value: ACCOUNT, optional: false }]);
});

test("what is too long for the model is not sent, as it might be cut off without a word", async () => {
	const ai = await open();
	const jev = { part: "decider" as const, provider: "typesafe", model: "jev-latest", key: KEY, mode: "on" as const };
	await ai.change(jev);
	const before = calls.length;
	await assert.rejects(ai.decide("requests", { text: "a ".repeat(200_000) }, QUESTIONS), /Too long/);
	assert.equal(calls.length, before);
});

test("who only tried a decision model out has it off now, and keeps the choice", async () => {
	await new Vault(secrets).setKey("typesafe-api-key", KEY);
	const decider = { provider: "typesafe", model: "jev-latest" };
	await base.store.setSetting("models", { decider, mode: "try" });
	const ai = await open();
	assert.deepEqual([ai.mode, ai.info().decider], ["off", decider]);
	await ai.change({ part: "decider", ...decider });
	assert.equal(ai.mode, "off", "only the owner turns it on");
	await ai.change({ part: "decider", ...decider, mode: "on" });
	assert.equal(ai.mode, "on");
});

test("a key is replaced only by one that works for what uses it, and deleted only when nothing does", async () => {
	const vault = new Vault(secrets);
	const ai = await open();
	const said = (work: Promise<unknown>) =>
		work.then(
			() => assert.fail("accepted"),
			(error) => {
				assert.ok(error instanceof BadChoice, String(error));
				return error.message;
			},
		);
	const of = (id: string) => ai.info().providers.find((p) => p.id === id)!;
	assert.match(await said(ai.setAccess("nobody", { key: KEY })), /Không có/);
	assert.match(await said(ai.setAccess("typesafe", {})), /khoá/);
	assert.deepEqual([of("typesafe").ready, of("typesafe").usedBy], [false, []]);

	// Nothing works with it yet, so there is nothing that has to be tried.
	await ai.setAccess("typesafe", { key: "first" });
	assert.deepEqual([calls.length, of("typesafe").ready, await vault.key("typesafe-api-key")], [0, true, "first"]);
	await ai.change({ part: "decider", provider: "typesafe", model: "jev-latest", mode: "on" });
	assert.equal(calls.at(-1)!.auth, "Bearer first", "both forms use the key of the provider");
	assert.deepEqual(of("typesafe").usedBy, ["decider"]);

	refuse = true;
	assert.match(await said(ai.setAccess("typesafe", { key: KEY })), /từ chối/);
	assert.equal(await vault.key("typesafe-api-key"), "first");
	const failed = await said(ai.test("typesafe"));
	assert.match(failed, /không được/);
	refuse = false;
	await ai.setAccess("typesafe", { key: KEY });
	assert.equal((await ai.test("typesafe")).length, 1);
	assert.equal(calls.at(-1)!.auth, `Bearer ${KEY}`);

	assert.match(await said(ai.drop("typesafe")), /đang được dùng/);
	await ai.change({ part: "decider", provider: "typesafe", model: "", mode: "off" });
	await ai.setAccess("cloudflare-workers-ai", { key: KEY, details: { account: ACCOUNT } });
	await ai.drop("typesafe");
	await ai.drop("cloudflare-workers-ai");
	assert.deepEqual(readdirSync(secrets), []);
	const again = (await open()).info();
	assert.equal(again.decider, null);
	assert.equal(again.providers.find((p) => p.id === "cloudflare-workers-ai")!.details[0]!.value, "");
	// Its key is missing, but it is what writes.
	assert.match(await said(ai.drop("anthropic")), /viết chữ/);
});

test("a key that was put there by hand still needs the rest", async () => {
	await new Vault(secrets).setKey("cloudflare-api-token", KEY);
	const ai = await open();
	const of = () => ai.info().providers.find((p) => p.id === "cloudflare-workers-ai")!;
	assert.deepEqual([of().hasKey, of().ready], [true, false]);
	await ai.setAccess("cloudflare-workers-ai", { details: { account: ACCOUNT } });
	assert.equal(of().ready, true);
});

const refusal = (work: Promise<unknown>): Promise<string> =>
	work.then(
		() => assert.fail("accepted"),
		(error) => {
			assert.ok(error instanceof BadChoice, String(error));
			return error.message;
		},
	);

test("one service can have several accounts, and each part works with its own", async () => {
	const ai = await open();
	const at = (service: string) => ai.info().providers.filter((p) => p.service.id === service);
	await ai.add("openai", { key: "key-one" });
	assert.deepEqual(
		at("openai").map((p) => [p.id, p.title]),
		[["openai", "OpenAI"]],
		"the first needs no name",
	);
	assert.match(await refusal(ai.add("openai", { key: "key-two" })), /Đặt tên/);
	assert.match(await refusal(ai.add("openai", { key: "key-two", name: "a".repeat(41) })), /40/);
	assert.match(await refusal(ai.add("openai", { name: "công ty" })), /khoá/);
	assert.match(await refusal(ai.add("nobody", { key: "key-two", name: "công ty" })), /Không có/);
	await ai.add("openai", { key: "key-two", name: "công ty" });
	assert.match(await refusal(ai.add("openai", { key: "key-three", name: "Công ty" })), /đã có tài khoản tên/);
	const second = at("openai")[1]!;
	assert.deepEqual([second.title, second.ready, second.usedBy], ["OpenAI (công ty)", true, []]);
	assert.match(second.id, /^openai_[0-9a-f]{8}$/);
	assert.deepEqual(second.deciders, at("openai")[0]!.deciders);

	const luna = { part: "decider" as const, model: "gpt-6-luna", mode: "on" as const };
	const used = async () => {
		await ai.decide("requests", { text: "chào" }, QUESTIONS);
		return calls.at(-1)!.auth;
	};
	await ai.change({ ...luna, provider: second.id });
	assert.equal(await used(), "Bearer key-two");
	await ai.change({ ...luna, provider: "openai" });
	assert.equal(await used(), "Bearer key-one");
	await ai.change({ ...luna, provider: second.id });
	assert.deepEqual(
		at("openai").map((p) => p.usedBy),
		[[], ["decider"]],
	);

	// A new name costs no call; a new key is tried out with the model that works with it.
	const before = calls.length;
	await ai.setAccess(second.id, { name: "nhà" });
	assert.equal(calls.length, before);
	assert.match(await refusal(ai.setAccess(second.id, { name: "" })), /Đặt tên/);
	refuse = true;
	assert.match(await refusal(ai.setAccess(second.id, { key: KEY })), /OpenAI \(nhà\)/);
	refuse = false;
	assert.match(await refusal(ai.drop(second.id)), /OpenAI \(nhà\) đang được dùng/);

	const again = await open();
	assert.equal(again.mode, "on");
	assert.deepEqual(again.info().decider, { provider: second.id, model: luna.model });
	await again.decide("requests", { text: "chào" }, QUESTIONS);
	assert.equal(calls.at(-1)!.auth, "Bearer key-two");
	await again.change({ ...luna, provider: "openai" });
	await again.drop(second.id);
	assert.deepEqual(readdirSync(secrets), ["openai-api-key"]);
	assert.ok(!again.info().providers.some((p) => p.id === second.id));
});

test("what else a service needs is kept for each account, not taken from another", async () => {
	const ai = await open();
	const workers = "cloudflare-workers-ai";
	await ai.add(workers, { key: "key-one", details: { account: ACCOUNT } });
	assert.match(await refusal(ai.add(workers, { key: "key-two", name: "nhà" })), /Account ID/);
	const other = "f".repeat(32);
	await ai.add(workers, { key: "key-two", name: "nhà", details: { account: other } });
	const [first, second] = ai.info().providers.filter((p) => p.service.id === workers);
	assert.deepEqual([first!.details[0]!.value, second!.details[0]!.value], [ACCOUNT, other]);
	await ai.change({ part: "decider", provider: second!.id, model: "@cf/cloudflare/clef-2", mode: "on" });
	const { url, auth } = calls.at(-1)!;
	assert.ok(url.includes(`/accounts/${other}/`), url);
	assert.equal(auth, "Bearer key-two");
});

test("sealed thinking goes back only to the account that thought it", async () => {
	const ai = await open();
	const model = "claude-sonnet-5-6";
	await ai.add("anthropic", { key: "key-one" });
	await ai.add("anthropic", { key: "key-two", name: "công ty" });
	const second = ai.info().providers.find((p) => p.name)!.id;
	const history: any[] = [];
	/** Asks once more in the same conversation, and tells whose key was used and how much thinking was sent. */
	const ask = async () => {
		history.push({ role: "user", content: "chào", timestamp: 1 });
		const answer = await (await ai.stream(ai.writer, { messages: [...history] } as never, {})).result();
		assert.equal(answer.stopReason, "stop", answer.errorMessage);
		history.push(JSON.parse(JSON.stringify(answer)));
		const { headers, body } = calls.at(-1)!;
		const sent = body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : []));
		return [headers.get("x-api-key"), sent.filter((b: any) => b.type === "thinking").length];
	};
	assert.deepEqual(await ask(), ["key-one", 0]);
	assert.deepEqual(await ask(), ["key-one", 1]);
	await ai.change({ part: "writer", provider: second, model });
	assert.deepEqual(await ask(), ["key-two", 0], "what the first one thought is left out");
	assert.deepEqual(await ask(), ["key-two", 1]);
	await ai.change({ part: "writer", provider: "anthropic", model });
	assert.deepEqual(await ask(), ["key-one", 2]);
});
