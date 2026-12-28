import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { accessOf, consent, McpService } from "../src/accounts/mcp.ts";
import { GrantFile, signIn, TokenSource } from "../src/accounts/oauth.ts";
import { bearerFetch, type Service, SignInRequired } from "../src/plugin.ts";
import { vmToken } from "../src/plugins/gcp/index.ts";
import { callContext } from "../src/tools.ts";

/** An MCP service with its own sign-in: PKCE, one-hour tokens and refresh tokens that work once. */
class FakeService {
	server!: Server;
	origin = "";
	access = new Set<string>();
	refresh = new Set<string>();
	codes = new Map<string, string>();
	refreshes = 0;
	refreshStatus = 200;
	calls: { name: string; args: unknown }[] = [];
	dropCall = false;
	/** Form to send before answering a call. */
	form: object | undefined;
	answers = new Map<string, (result: any) => void>();

	async start() {
		this.server = createServer((q, s) => void this.handle(q, s).catch(() => s.destroy()));
		await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
		this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
	}

	grant() {
		const tokens = { access_token: randomBytes(8).toString("hex"), refresh_token: randomBytes(8).toString("hex") };
		this.access.add(tokens.access_token);
		this.refresh.add(tokens.refresh_token);
		return { ...tokens, token_type: "Bearer", expires_in: 3600 };
	}

	async handle(request: IncomingMessage, response: ServerResponse) {
		const url = new URL(request.url!, this.origin);
		let body = "";
		for await (const chunk of request) body += chunk;
		const json = (status: number, value: unknown) =>
			response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
		if (url.pathname.startsWith("/.well-known/oauth-protected-resource"))
			return json(200, { resource: `${this.origin}/mcp`, authorization_servers: [this.origin] });
		if (url.pathname === "/.well-known/oauth-authorization-server")
			return json(200, {
				issuer: this.origin,
				authorization_endpoint: `${this.origin}/authorize`,
				token_endpoint: `${this.origin}/token`,
				registration_endpoint: `${this.origin}/register`,
				response_types_supported: ["code"],
				code_challenge_methods_supported: ["S256"],
				token_endpoint_auth_methods_supported: ["none"],
			});
		if (url.pathname === "/register") return json(201, { ...JSON.parse(body), client_id: "app-1" });
		if (url.pathname === "/token") {
			const form = new URLSearchParams(body);
			if (form.get("grant_type") === "authorization_code") {
				const challenge = createHash("sha256").update(form.get("code_verifier")!).digest("base64url");
				if (this.codes.get(form.get("code")!) !== challenge) return json(400, { error: "invalid_grant" });
				return json(200, this.grant());
			}
			this.refreshes++;
			if (this.refreshStatus !== 200) return json(this.refreshStatus, { error: "server_error" });
			if (!this.refresh.delete(form.get("refresh_token")!)) return json(400, { error: "invalid_grant" });
			return json(200, this.grant());
		}
		if (url.pathname !== "/mcp") return response.writeHead(404).end();
		if (!this.access.has(request.headers.authorization?.replace("Bearer ", "") ?? ""))
			return response.writeHead(401).end();
		if (request.method !== "POST") return response.writeHead(405).end();
		const message = JSON.parse(body);
		if (!message.method) this.answers.get(message.id)?.(message.result);
		const reply = (result: unknown) => json(200, { jsonrpc: "2.0", id: message.id, result });
		if (message.method === "initialize")
			return reply({
				protocolVersion: message.params.protocolVersion,
				capabilities: { tools: {} },
				serverInfo: { name: "fake", version: "1" },
			});
		if (message.method === "tools/list") {
			const tool = (name: string) => ({
				name,
				inputSchema: { type: "object", properties: { text: { type: "string" } } },
			});
			return message.params?.cursor
				? reply({ tools: [tool("create"), tool("delete_all"), tool("add")] })
				: reply({ tools: [tool("fetch")], nextCursor: "2" });
		}
		if (message.method === "tools/call") {
			this.calls.push({ name: message.params.name, args: message.params.arguments });
			if (this.dropCall) return response.destroy();
			if (this.form) {
				const id = `q-${message.params.arguments.text}`;
				response.writeHead(200, { "content-type": "text/event-stream" });
				const send = (value: object) => response.write(`data: ${JSON.stringify({ jsonrpc: "2.0", ...value })}\n\n`);
				const answer = new Promise<any>((r) => this.answers.set(id, r));
				send({
					id,
					method: "elicitation/create",
					params: { message: `Đọc ${message.params.arguments.text}?`, requestedSchema: this.form },
				});
				send({
					id: message.id,
					result: {
						content: [{ type: "text", text: `${message.params.arguments.text}:${JSON.stringify(await answer)}` }],
					},
				});
				return response.end();
			}
			return reply({ content: [{ type: "text", text: `ok ${message.params.name}` }] });
		}
		response.writeHead(202).end();
	}
}

let directory: string;
const fake = new FakeService();
before(async () => {
	directory = await mkdtemp(join(tmpdir(), "linhchi-"));
	await fake.start();
});
after(async () => {
	fake.server.close();
	fake.server.closeAllConnections();
	await rm(directory, { recursive: true });
});

/** Plays the browser: approves, then calls back. */
const browser =
	(extra: Record<string, string> = {}) =>
	(address: string) => {
		const url = new URL(address);
		assert.equal(url.searchParams.get("code_challenge_method"), "S256");
		assert.equal(url.searchParams.get("resource"), `${fake.origin}/mcp`);
		const code = randomBytes(8).toString("hex");
		fake.codes.set(code, url.searchParams.get("code_challenge")!);
		const back = new URL(url.searchParams.get("redirect_uri")!);
		for (const [k, v] of Object.entries({ code, state: url.searchParams.get("state")!, ...extra }))
			back.searchParams.set(k, v);
		void fetch(back);
	};
let port = 27900;
const connect = async (account: string) => {
	const file = new GrantFile(directory, account);
	const waiting = await signIn({ serverUrl: `${fake.origin}/mcp`, port: port++ });
	browser()(waiting.url);
	await file.write(await waiting.grant);
	return file;
};
const url = () => `${fake.origin}/mcp`;
const service = (fetchFn: typeof fetch = fetch): Service => ({
	name: "fake",
	title: "Fake",
	connect: { url: url(), fetch: fetchFn },
	read: ["fetch"],
	direct: ["add"],
	write: ["create"],
	ownerOnly: ["add"],
});
const open = async (account: string) => {
	const source = new TokenSource(account, await connect(account));
	return new McpService(service(source.fetchFor(url())));
};

test("signs in with PKCE and stores the grant for this user only", async () => {
	const file = await connect("signin");
	const grant = (await file.read())!;
	assert.equal(grant.client.client_id, "app-1");
	assert.ok(fake.access.has(grant.accessToken));
	assert.equal((await stat(file.path)).mode & 0o777, 0o600);
	assert.equal((await stat(directory)).mode & 0o777, 0o700);
});

test("a callback with the wrong state or issuer is not accepted", async () => {
	for (const extra of [{ state: "x" }, { iss: "https://evil.test" }] as Record<string, string>[]) {
		const waiting = await signIn({ serverUrl: url(), port: port++, timeoutMs: 300 });
		browser(extra)(waiting.url);
		await assert.rejects(waiting.grant, /Hết thời gian/);
	}
});

test("a browser on another machine: the address it ended up at is enough", async () => {
	const waiting = await signIn({ serverUrl: url(), port: port++ });
	const sent = new URL(waiting.url).searchParams;
	fake.codes.set("c0de", sent.get("code_challenge")!);
	const back = `${sent.get("redirect_uri")}?code=c0de&state=`;
	assert.equal(waiting.answer("không phải địa chỉ"), false);
	assert.equal(waiting.answer(`${back}wrong`), false);
	assert.equal(waiting.answer(` ${back}${sent.get("state")} `), true);
	assert.ok(fake.access.has((await waiting.grant).accessToken));
	const given = await signIn({ serverUrl: url(), port: port++ });
	given.cancel();
	await assert.rejects(given.grant);
});

test("the owner can be stricter than the plugin, and freer only about tools it does not know", () => {
	const known = service();
	const open = { ...known, others: "write" as const };
	assert.deepEqual(
		[accessOf(known, "fetch", "ask"), accessOf(known, "fetch", "off"), accessOf(known, "create", "read")],
		["write", undefined, "write"],
	);
	assert.deepEqual([accessOf(known, "new"), accessOf(known, "new", "read")], [undefined, undefined]);
	assert.deepEqual([accessOf(open, "new"), accessOf(open, "new", "read")], ["write", "read"]);
});

test("exposes only listed tools and marks writes", async () => {
	const mcp = await open("list");
	await mcp.connect();
	assert.deepEqual(
		mcp.tools.map((t) => [t.name, t.access]),
		[
			["fake__fetch", "read"],
			["fake__create", "write"],
			["fake__add", "direct"],
		],
	);
	const result = await mcp.tools[0]!.execute("1", { text: "a" });
	assert.deepEqual(result.content, [{ type: "text", text: "ok fetch" }]);
	assert.deepEqual(
		mcp.tools.map((t) => t.ownerOnly),
		[undefined, undefined, true],
	);
	await mcp.close();
});

test("services sharing an account refresh once, and the new refresh token is saved", async () => {
	const file = await connect("shared");
	const old = (await file.read())!;
	await file.write({ ...old, expiresAt: 0 });
	const source = new TokenSource("shared", file);
	const before = fake.refreshes;
	const tokens = await Promise.all(Array.from({ length: 10 }, () => source.token()));
	assert.equal(new Set(tokens).size, 1);
	assert.equal(fake.refreshes, before + 1);
	assert.notEqual((await file.read())!.refreshToken, old.refreshToken);
	assert.equal(await new TokenSource("shared", file).token(), tokens[0], "a restart uses the saved token");
});

test("a token revoked early is replaced during the call", async () => {
	const file = await connect("early");
	const mcp = new McpService(service(new TokenSource("early", file).fetchFor(url())));
	await mcp.connect();
	fake.access.delete((await file.read())!.accessToken);
	const result = await mcp.tools[0]!.execute("1", {});
	assert.notEqual(result.isError, true);
	await mcp.close();
});

test("a revoked sign-in asks to sign in again; a temporary failure does not", async () => {
	const file = await connect("revoked");
	const grant = (await file.read())!;
	await file.write({ ...grant, expiresAt: 0 });
	const source = new TokenSource("revoked", file);
	fake.refreshStatus = 503;
	await assert.rejects(source.token(), (e) => !(e instanceof SignInRequired));
	fake.refreshStatus = 200;
	fake.refresh.delete(grant.refreshToken!);
	await assert.rejects(source.token(), SignInRequired);
});

test("a write whose connection drops is reported as unknown and not repeated", async () => {
	const mcp = await open("drop");
	await mcp.connect();
	const before = fake.calls.length;
	fake.dropCall = true;
	const result = await mcp.tools[1]!.execute("1", { text: "a" });
	fake.dropCall = false;
	assert.match(JSON.stringify(result.content), /not clear whether it was done/);
	assert.equal(result.isError, true);
	assert.equal(fake.calls.length, before + 1);
	assert.notEqual((await mcp.tools[0]!.execute("2", {})).isError, true, "it reconnects for the next call");
	await mcp.close();
});

test("a token is never sent to another address", async () => {
	const source = new TokenSource("origin", await connect("origin"));
	await assert.rejects(source.fetchFor(url())("https://evil.test/mcp"), /may not go to another address/);
});

test("a question in the middle of a call reaches the conversation that made the call", async () => {
	const mcp = await open("ask");
	await mcp.connect();
	fake.form = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };
	const asked: string[] = [];
	const ask = (thread: string, yes: boolean, ms: number) =>
		callContext.run(
			{
				thread,
				confirm: async (tool, question) => {
					asked.push(`${thread}|${tool}|${question.split("\n")[1]}`);
					await new Promise((r) => setTimeout(r, ms));
					return yes;
				},
			},
			async () => JSON.stringify((await mcp.tools[0]!.execute("1", { text: thread })).content),
		);
	const [a, b] = await Promise.all([ask("A", true, 60), ask("B", false, 10)]);
	assert.deepEqual(asked.sort(), ["A|fake__fetch|Đọc A?", "B|fake__fetch|Đọc B?"]);
	assert.match(a, /A:.*accept.*ok.*true/);
	assert.match(b, /B:.*decline/);
	assert.match(
		JSON.stringify((await mcp.tools[0]!.execute("1", { text: "C" })).content),
		/decline/,
		"nobody to ask means no",
	);
	fake.form = { type: "object", properties: { password: { type: "string" } }, required: ["password"] };
	assert.match(await ask("D", true, 0), /decline/);
	assert.equal(asked.length, 2, "a form that wants data is refused without asking");
	fake.form = undefined;
	await mcp.close();
});

test("only plain consent forms are answered", () => {
	assert.deepEqual(consent({}), {});
	assert.deepEqual(consent({ properties: { c: { enum: ["allow_once", "always_allow"] } }, required: ["c"] }), {
		c: "allow_once",
	});
	assert.deepEqual(
		consent({ properties: { c: { oneOf: [{ const: "deny" }, { const: "allow_once" }] } }, required: ["c"] }),
		{ c: "allow_once" },
	);
	assert.equal(consent({ properties: { c: { enum: ["always_allow"] } }, required: ["c"] }), undefined);
	assert.equal(
		consent({ properties: { a: { type: "boolean" }, b: { type: "boolean" } }, required: ["a", "b"] }),
		undefined,
	);
});

test("fixed keys and VM tokens", async () => {
	const seen: string[] = [];
	const refuse = (async (_url: unknown, init: RequestInit) => {
		seen.push(new Headers(init.headers).get("authorization")!);
		return new Response(null, { status: 401 });
	}) as typeof fetch;
	await assert.rejects(
		bearerFetch(
			"https://a.test/mcp",
			async (rejected) => {
				if (rejected) throw new SignInRequired("linear");
				return "k1";
			},
			refuse,
		)("https://a.test/mcp"),
		SignInRequired,
	);
	assert.deepEqual(seen, ["Bearer k1"], "a refused key is not tried again");

	let issued = 0;
	const metadata = (email: string) =>
		(async (url: string) =>
			url.endsWith("/email")
				? new Response(email)
				: Response.json({ access_token: `t${++issued}`, expires_in: 3600 })) as unknown as typeof fetch;
	const tokens = vmToken("sa@x", metadata("sa@x"));
	assert.deepEqual([await tokens(), await tokens(), await tokens("t1")], ["t1", "t1", "t2"]);
	await assert.rejects(vmToken("sa@x", metadata("other@x"))());
});

test("GitHub's refusal with status 200 asks to sign in again", async () => {
	const file = new GrantFile(directory, "github");
	await file.write({
		authServer: "https://github.test",
		client: { client_id: "c" },
		accessToken: "a",
		refreshToken: "r",
		expiresAt: 0,
	});
	const github = (async () => Response.json({ error: "bad_refresh_token" })) as unknown as typeof fetch;
	await assert.rejects(new TokenSource("github", file, github).token(), SignInRequired);
});

test("a local command gets no secrets from this process", async () => {
	process.env.TEST_SECRET = "s3cret";
	const script = `
		const rl = require("node:readline").createInterface({ input: process.stdin });
		rl.on("line", (line) => {
			const m = JSON.parse(line);
			if (m.id === undefined) return;
			const result = m.method === "initialize" ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "x", version: "1" } }
				: m.method === "tools/list" ? { tools: [{ name: "fetch", inputSchema: { type: "object" } }] }
				: { content: [{ type: "text", text: [process.env.TEST_SECRET, process.env.GIVEN].join() }] };
			console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
		});`;
	const mcp = new McpService({
		...service(),
		connect: { command: process.execPath, args: ["-e", script], env: { GIVEN: "yes" } },
	});
	await mcp.connect();
	assert.deepEqual((await mcp.tools[0]!.execute("1", {})).content, [{ type: "text", text: ",yes" }]);
	await mcp.close();
});
