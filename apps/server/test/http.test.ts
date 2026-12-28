import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import type { App } from "../src/app.ts";
import { createHttp, serveHttp } from "../src/channels/http.ts";
import { validSession } from "../src/channels/session.ts";
import { webPage } from "../src/channels/web.ts";
import type { HttpConfig } from "../src/config.ts";
import type { Store } from "../src/store.ts";
import { database, setup, tool, until } from "./helpers.ts";

let store: Store;
let drop: () => Promise<void>;
beforeEach(async () => ({ store, drop } = await database()));
afterEach(() => drop());

const SECRET = "b".repeat(40);
const TOKEN = "t".repeat(40);
const local: HttpConfig = { host: "127.0.0.1", port: 0, access: undefined, origins: [], apiToken: TOKEN };
const bearer = { headers: { authorization: `Bearer ${TOKEN}` } };
/** An account that takes bank notifications. */
const accounts = {
	open: () => [
		{
			id: "ledger",
			row: { title: "Sổ" },
			parts: {
				webhooks: {
					"bank-sms": {
						secret: SECRET,
						read: ({ original_notification: text }: Record<string, unknown>) =>
							typeof text === "string" ? { key: text, text } : undefined,
					},
					short: { secret: "123", read: () => ({ key: "1", text: "x" }) },
				},
			},
		},
	],
} as unknown as App["accounts"];
const app = (options: Parameters<typeof setup>[1]) => {
	const parts = setup(store, options);
	return {
		...parts,
		app: { engine: parts.engine, store, accounts, mainThread: () => parts.engine.threadAt("notices") },
	};
};
const say = (text: string) => fauxAssistantMessage(text);
const json = (value: unknown, headers: Record<string, string> = {}) => ({
	method: "POST",
	headers: { "content-type": "application/json", ...headers },
	body: JSON.stringify(value),
});
const sms = { original_notification: "TK 1234 -50,000VND", extracted_info: { amount: 50000 }, app: "VCB" };

test("webhooks: one conversation, the right secret, no repeats", async () => {
	const { app: a, engine, channel, requests } = app({ responses: [say("Đã ghi 1"), say("Đã ghi 2")] });
	const http = createHttp(local, a);
	const post = (body: unknown, secret?: string) =>
		http.request("/webhooks/ledger/bank-sms", json(body, secret ? { "x-gitlab-token": secret } : {}));
	assert.equal((await post(sms)).status, 404);
	assert.equal((await post(sms, "wrong")).status, 404);
	for (const path of ["ledger/short", "ledger/constructor", "ledger/none", "other/bank-sms"])
		for (const key of ["123", SECRET])
			assert.equal((await http.request(`/webhooks/${path}`, json(sms, { "x-gitlab-token": key }))).status, 404, path);
	assert.equal((await post({ app: "VCB" }, SECRET)).status, 400);
	assert.equal((await post({ original_notification: "x".repeat(70_000) }, SECRET)).status, 413);
	for (const body of [sms, sms, { ...sms, original_notification: "TK 1234 +1,000VND" }])
		assert.equal((await post(body, SECRET)).status, 202);
	await engine.idle();
	assert.deepEqual(channel.said, [
		{ thread: "notices", text: "Đã ghi 1" },
		{ thread: "notices", text: "Đã ghi 2" },
	]);
	assert.match(JSON.stringify(requests[0]!.at(-1)), /<event from=\\"ledger\\">.*TK 1234 -50,000VND/);
	let last = 0;
	for (let i = 0; i < 25; i++) last = (await post({}, SECRET)).status;
	assert.equal(last, 429);
});

test("the API needs Minh's Access identity, and nothing else will do", async () => {
	const { publicKey, privateKey } = await generateKeyPair("RS256");
	const other = await generateKeyPair("RS256");
	const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k", alg: "RS256" }] });
	const access = { team: "team", audience: "web", webhookAudience: "hook", email: "Owner@example.com" };
	const { app: a } = app({ responses: [say("ok")] });
	const http = createHttp({ ...local, access }, a, keys);
	const jwt = (claims: { aud?: string; iss?: string; email?: string; exp?: string }, key = privateKey) =>
		new SignJWT(claims.email ? { email: claims.email } : { common_name: "service" })
			.setProtectedHeader({ alg: "RS256", kid: "k" })
			.setIssuer(claims.iss ?? "https://team.cloudflareaccess.com")
			.setAudience(claims.aud ?? "web")
			.setExpirationTime(claims.exp ?? "1h")
			.sign(key);
	const get = async (headers: Record<string, string>) => (await http.request("/api/threads", { headers })).status;
	const as = async (token: Promise<string>) => get({ "cf-access-jwt-assertion": await token });
	const email = "owner@example.com";
	assert.equal(await as(jwt({ email })), 200);
	assert.equal(await get({}), 403);
	assert.equal(
		await get({ authorization: `Bearer ${TOKEN}` }),
		403,
		"the local token does not count where Access is used",
	);
	assert.equal(await as(jwt({ email: "someone@example.com" })), 403);
	assert.equal(await as(jwt({})), 403, "a service token is not Minh");
	assert.equal(await as(jwt({ email, aud: "hook" })), 403);
	assert.equal(await as(jwt({ email, iss: "https://evil.cloudflareaccess.com" })), 403);
	assert.equal(await as(jwt({ email, exp: "-1h" })), 403);
	assert.equal(await as(jwt({ email }, other.privateKey)), 403);

	const hook = async (token?: string) =>
		(
			await http.request(
				"/webhooks/ledger/bank-sms",
				json(sms, { "x-gitlab-token": SECRET, ...(token ? { "cf-access-jwt-assertion": token } : {}) }),
			)
		).status;
	assert.equal(await hook(), 404);
	assert.equal(await hook(await jwt({ email })), 404);
	assert.equal(await hook(await jwt({ aud: "hook" })), 202);
	await a.engine.idle();
});

test("the web page signs in with the key once and gets a cookie that only it can use", async () => {
	const { app: a } = app({});
	const http = createHttp(local, a);
	const host = "127.0.0.1:8787";
	const origin = `http://${host}`;
	const signIn = (token: string, from = origin) =>
		http.request("/api/session", json({ token }, { host, origin: from }));
	assert.deepEqual(await (await http.request("/api/session")).json(), {
		signedIn: false,
		by: "token",
		language: "vi",
		profile: null,
	});
	assert.equal((await signIn("wrong")).status, 403);
	assert.equal((await signIn(TOKEN, "http://127.0.0.1:3000")).status, 403, "another page on this machine");
	const answer = await signIn(TOKEN);
	assert.equal(answer.status, 200);
	const set = answer.headers.get("set-cookie")!;
	assert.match(set, /HttpOnly/);
	assert.match(set, /SameSite=Strict/);
	assert.ok(!set.includes(TOKEN));
	const cookie = set.split(";")[0]!;
	assert.equal((await http.request("/api/threads", { headers: { cookie } })).status, 200);
	const make = (from: string) => http.request("/api/threads", json({ title: "x" }, { host, origin: from, cookie }));
	assert.equal((await make("http://127.0.0.1:3000")).status, 403);
	assert.equal((await make("null")).status, 403);
	assert.equal((await make(origin)).status, 201);

	const [name, session] = cookie.split("=") as [string, string];
	const [until, seal] = session.split(".") as [string, string];
	const later = `${name}=${Number(until) + 1}.${seal}`;
	assert.equal((await http.request("/api/threads", { headers: { cookie: later } })).status, 403, "its end is sealed");
	assert.ok(validSession(TOKEN, session));
	assert.ok(!validSession(TOKEN, session, Date.now() + 31 * 24 * 3600_000));
	assert.ok(!validSession("n".repeat(40), session), "a new key ends old sessions");
	for (let i = 0; i < 10; i++) await signIn("wrong");
	assert.equal((await signIn(TOKEN)).status, 429);
});

test("the page is served with a strict policy, and only next to the API", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "web-"));
	t.after(() => rm(root, { recursive: true }));
	await mkdir(join(root, "assets"));
	await writeFile(join(root, "index.html"), "<p>trang</p>");
	await writeFile(join(root, "assets", "a-1.js"), "1");
	await writeFile(join(tmpdir(), "outside.txt"), "x");
	const page = webPage(root);
	for (const path of ["/", "/cong-viec/3"]) {
		const response = await page.request(path);
		assert.equal(await response.text(), "<p>trang</p>");
		assert.match(response.headers.get("content-security-policy")!, /default-src 'none'; script-src 'self';/);
	}
	assert.equal(await (await page.request("/assets/a-1.js")).text(), "1");
	assert.equal((await page.request("/assets/none.js")).status, 404);
	assert.equal((await page.request("/assets/..%2f..%2foutside.txt")).status, 404);
	const { app: a } = app({});
	assert.equal((await createHttp({ ...local, apiToken: undefined }, a).request("/")).status, 404);
	assert.equal((await createHttp(local, a).request("/api/none", bearer)).status, 404);
	assert.deepEqual(await (await createHttp(local, a).request("/api/desk", bearer)).json(), {
		on: false,
		requests: [],
	});
});

test("without any credential there is no API", async () => {
	const { app: a } = app({});
	const http = createHttp({ ...local, apiToken: undefined }, a);
	assert.equal((await http.request("/api/threads")).status, 404);
	assert.equal((await http.request("/health")).status, 200);
});

test("chat over HTTP: send, follow live, approve, read back", async (t) => {
	let written = 0;
	const write = tool("notion__create", "write", () => ++written);
	const { app: a, engine } = app({
		coreTools: [write],
		responses: [
			fauxAssistantMessage([fauxToolCall(write.name, { text: "Trang A" })], { stopReason: "toolUse" }),
			say("Đã tạo trang"),
		],
	});
	const server = await serveHttp(local, a as unknown as App);
	t.after(() => server.close());
	const call = async (path: string, init: RequestInit = {}) => {
		const response = await fetch(`http://127.0.0.1:${server.port}/api${path}`, {
			...init,
			headers: { ...init.headers, authorization: `Bearer ${TOKEN}` },
		});
		return { status: response.status, body: (await response.json()) as any };
	};
	const events: any[] = [];
	const stream = await fetch(`http://127.0.0.1:${server.port}/api/events`, {
		headers: { authorization: `Bearer ${TOKEN}` },
	});
	void (async () => {
		for await (const chunk of stream.body!.pipeThrough(new TextDecoderStream()))
			for (const line of chunk.split("\n")) if (line.startsWith('data: {"type')) events.push(JSON.parse(line.slice(6)));
	})().catch(() => {});

	const { id } = (await call("/threads", json({ title: "Việc nhà" }))).body;
	assert.equal(
		(await call(`/threads/${id}/messages`, { method: "POST", body: "{}" })).status,
		415,
		"a plain cross-site form is refused",
	);
	assert.equal((await call(`/threads/${randomUUID()}/messages`, json({ text: "x", key: randomUUID() }))).status, 404);
	const message = json({ text: "Tạo trang A", key: randomUUID() });
	assert.equal((await call(`/threads/${id}/messages`, message)).status, 202);
	assert.equal((await call(`/threads/${id}/messages`, message)).status, 202); // sent again after a lost reply
	await until(async () => (await store.pendingApprovals()).length === 1);
	const { approvals } = (await call("/approvals")).body;
	assert.equal(approvals[0].thread, id);
	assert.match(approvals[0].preview, /Trang A/);
	assert.deepEqual((await call("/threads")).body.threads.find((x: any) => x.id === id).pending, 1);
	assert.deepEqual([approvals[0].state, approvals[0].answeredAt], ["pending", null]);
	assert.deepEqual((await call("/approvals/answered")).body.approvals, []);
	assert.equal((await call(`/approvals/${approvals[0].id}`, json({ approve: "yes" }))).status, 400);
	assert.equal((await call(`/approvals/${approvals[0].id}`, json({ approve: true }))).status, 200);
	assert.equal((await call(`/approvals/${approvals[0].id}`, json({ approve: true }))).status, 409);
	await engine.idle();
	assert.equal(written, 1);
	const [answered] = (await call(`/approvals/answered?thread=${id}`)).body.approvals;
	assert.deepEqual([answered.id, answered.state, answered.preview], [approvals[0].id, "done", approvals[0].preview]);
	assert.ok(answered.answeredAt >= answered.at);
	assert.deepEqual((await call(`/approvals/answered?thread=${randomUUID()}`)).body.approvals, []);
	const { messages } = (await call(`/threads/${id}/messages`)).body;
	assert.deepEqual(
		messages.map((m: any) => [m.role, m.text, m.tools]),
		[
			["user", "Tạo trang A", []],
			["assistant", "", ["notion__create"]],
			["assistant", "Đã tạo trang", []],
		],
	);
	assert.equal(
		(await call(`/threads/${id}/messages?before=${messages[2].id}&limit=1`)).body.messages[0].id,
		messages[1].id,
	);
	await until(
		() =>
			events.some((e) => e.type === "live" && e.text === "Đã tạo trang") &&
			events.filter((e) => e.type === "live").at(-1)?.text === null &&
			events.at(-1)?.running === false,
		"live text",
	);
	assert.equal((await call(`/threads/${id}/messages`)).body.running, false);
	assert.ok(events.every((e) => e.thread === id));
	assert.equal(events.filter((e) => e.type === "approval").length, 2);
});
