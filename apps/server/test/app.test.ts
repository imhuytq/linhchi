import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AccountStore } from "../src/accounts/account-store.ts";
import { saveProfile } from "../src/profile.ts";
import { database, until } from "./helpers.ts";
import { TESTER } from "./profile.ts";

const freePort = () =>
	new Promise<number>((resolve) => {
		const server = createServer().listen(0, "127.0.0.1", () => {
			const { port } = server.address() as { port: number };
			server.close(() => resolve(port));
		});
	});

test("the app runs with a profile and one key only; accounts can come later, and one that is broken is no harm", async () => {
	const { db, file, store, drop } = await database();
	const secrets = mkdtempSync(join(tmpdir(), "app-"));
	writeFileSync(join(secrets, "anthropic-api-key"), "sk-ant-test");
	await saveProfile(store, TESTER);
	const port = await freePort();
	const env = {
		...process.env,
		...{ LINHCHI_DATABASE: file, LINHCHI_SECRETS: secrets, HTTP_PORT: String(port) },
		NODE_OPTIONS: "",
	};
	const child = spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts")], { env });
	let out = "";
	child.stdout.on("data", (d) => (out += d));
	child.stderr.on("data", (d) => (out += d));
	const ended = new Promise<number | null>((resolve) => child.on("close", resolve));
	try {
		const url = `http://127.0.0.1:${port}`;
		await until(() =>
			fetch(`${url}/health`).then(
				(r) => r.ok,
				() => false,
			),
		);
		const token = readFileSync(join(secrets, "api-token"), "utf8").trim();
		assert.match(token, /^[0-9a-f]{64}$/, "made at the first start");
		assert.equal(statSync(join(secrets, "api-token")).mode & 0o777, 0o600);
		const get = async (path: string) =>
			(await fetch(`${url}/api${path}`, { headers: { authorization: `Bearer ${token}` } })).json() as any;
		assert.equal((await fetch(`${url}/api/threads`)).status, 403);
		assert.deepEqual((await get("/accounts")).accounts, []);
		const ids = (await get("/plugins")).plugins.map((p: any) => p.id);
		for (const id of ["telegram", "slack", "google", "github", "mcp"]) assert.ok(ids.includes(id), id);
		assert.equal((await get("/desk")).on, false);
		const [first, second] = await Promise.all([get("/topics"), get("/topics")]);
		assert.deepEqual([first.topics, first.main.news], [[], 0], "a new one has only the main conversation");
		assert.equal(first.main.thread, second.main.thread);
		assert.equal((await get("/threads")).main, first.main.thread);
		assert.equal((await get("/threads")).threads.length, 1);

		await new AccountStore(db).add({ id: "telegram", plugin: "telegram", title: "T", settings: {}, version: 1 });
		const response = await fetch(`${url}/api/accounts`, {
			method: "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			body: JSON.stringify({ plugin: "mcp", name: "x", fields: { url: "http://127.0.0.1:9/mcp", auth: "none" } }),
		});
		assert.equal(response.status, 201);
		const { accounts } = await get("/accounts");
		assert.deepEqual(
			accounts.map((a: any) => [a.id, a.state]).filter(([id]: string[]) => id === "mcp-x"),
			[["mcp-x", "down"]],
		);
		assert.ok(!out.includes(token) && !out.includes("sk-ant-test"));
	} finally {
		child.kill("SIGTERM");
		const code = await ended;
		rmSync(secrets, { recursive: true });
		await drop();
		assert.equal(code, 0, out);
	}
});
