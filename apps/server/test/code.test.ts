import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { BoxRun } from "../src/box/box.ts";
import { codeTools, longDiff } from "../src/box/code.ts";
import { Scripts, scriptTools } from "../src/box/scripts.ts";
import { bearerFetch, type CodeHost } from "../src/plugin.ts";
import { GitHub } from "../src/plugins/github/git.ts";
import { type CatalogTool, mayUse, previewCall, Refusal } from "../src/tools.ts";
import { database } from "./helpers.ts";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const b64 = (text: string) => Buffer.from(text).toString("base64");

let drop: () => Promise<void>;
let base: Awaited<ReturnType<typeof database>>["db"];
let pool: Awaited<ReturnType<typeof database>>["pool"];
let tools: CatalogTool[];
let inBox: BoxRun;
let ran: { argv?: string[]; code?: string; options: any }[];
let sent: { method: string; path: string; body?: any; token: string | null }[];
let branches: Record<string, { sha: string; protected?: boolean }>;
beforeEach(async () => {
	const db = await database();
	drop = db.drop;
	[ran, sent] = [[], []];
	branches = { main: { sha: HEAD, protected: true }, "fix/a": { sha: BASE } };
	const files: Record<string, string> = { "a.ts": "one\ntwo\nthree\n", "old.ts": "x\n" };
	const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
	const github = async (input: any, init: any = {}) => {
		const url = new URL(input);
		const path = decodeURIComponent(url.pathname);
		const method = init.method ?? "GET";
		const body = init.body && JSON.parse(init.body);
		sent.push({ method, path, body, token: new Headers(init.headers).get("authorization") });
		if (url.host === "codeload.github.com") return new Response("tar");
		if (method === "GET") {
			if (path === "/repos/o/r") return answer({ default_branch: "main" });
			if (path.startsWith("/repos/o/r/commits/")) return answer({ sha: BASE });
			if (path.startsWith("/repos/o/r/tarball/")) {
				assert.equal(init.redirect, "manual");
				return new Response(null, { status: 302, headers: { location: "https://codeload.github.com/x?token=1" } });
			}
			const branch = branches[path.replace("/repos/o/r/branches/", "")];
			if (branch) return answer({ commit: { sha: branch.sha }, protected: !!branch.protected });
			const file = files[path.replace("/repos/o/r/contents/", "")];
			if (file !== undefined) return new Response(file);
			if (path === `/repos/o/r/git/commits/${BASE}`) return answer({ tree: { sha: "tree0" } });
			return answer({}, 404);
		}
		return answer({ sha: `${path.split("/").at(-1)}-sha` }, 201);
	};
	const box = {
		run: async (argv: string[], options: any) => (ran.push({ argv, options }), inBox),
		script: async (_lang: string, code: string, options: any) => (ran.push({ code, options }), inBox),
	};
	const fetchFn = bearerFetch("https://api.github.com/", async () => "secret-token", github as typeof fetch);
	const host = {
		git: new GitHub(fetchFn, github as typeof fetch),
		branchUrl: (repo: string, branch: string) => `https://github.com/${repo}/tree/${branch}`,
	} as unknown as CodeHost;
	base = db.db;
	pool = db.pool;
	tools = [...scriptTools(new Scripts(db.db), box, async () => {}), ...codeTools(db.db, box, async () => host)];
	inBox = { code: 0, out: "" };
});
afterEach(() => drop());

const use = async (name: string, args: object) => {
	const { content, isError } = await tools.find((t) => t.name === `box__${name}`)!.execute("1", args as never);
	return `${isError ? "LỖI " : ""}${content.map((c) => ("text" in c ? c.text : "")).join("")}`;
};
const card = (name: string, args: Record<string, unknown>) =>
	previewCall(tools.find((t) => t.name === `box__${name}`)!, args);
const changed = (files: object[], base = BASE) => {
	inBox = { code: 0, out: `rác\n${JSON.stringify({ base, files })}\n` };
};
const prepare = (over = {}) => use("prepare_push", { repo: "o/r", branch: "linhchi/x", message: "fix: x", ...over });

test("only Minh can start any of this, and what leaves the box needs their approval", () => {
	for (const t of tools) assert.deepEqual([mayUse("schedule", t), mayUse("event:github", t)], [false, false], t.name);
	assert.deepEqual(
		tools.filter((t) => t.access === "write").map((t) => t.name),
		["box__run_script_online", "box__push_code"],
	);
});

test("code goes into the box without the token", async () => {
	inBox = { code: 0, out: "a.ts\n" };
	assert.match(await use("get_code", { repo: "o/r" }), /^Fetched o\/r at main \(aaaaaaa\)/);
	const tar = sent.find((s) => s.path === "/x")!;
	assert.equal(tar.token, null);
	assert.ok(!JSON.stringify(ran[0]!.argv).includes("token"));
	inBox = { code: 3, out: "KEEP\n" };
	assert.match(await use("get_code", { repo: "o/r" }), /^LỖI The box holds changes to this repository/);
	for (const repo of ["o", "../r", "o/..", "o/r/x", "o/r;x"])
		assert.match(await use("get_code", { repo }), /^LỖI repo must/);
});

test("pushes exactly what the card showed, as one commit on a new branch", async () => {
	changed([
		{ path: "a.ts", mode: "100644", content: b64("one\nTWO\nthree\n") },
		{ path: "new.sh", mode: "100755", content: b64("echo\n") },
		{ path: "old.ts" },
		{ path: "never-was.ts" },
	]);
	assert.match(await prepare(), /^Prepared as 1\./);
	assert.ok(sent.every((s) => s.method === "GET"));
	const shown = await card("push_code", { id: 1 });
	assert.match(
		shown,
		/Repo: o\/r\nNhánh: linhchi\/x \(nhánh mới, tiếp theo aaaaaaa\)\nLời commit: fix: x\n3 file, \+2 −2/,
	);
	assert.match(shown, /- sửa a.ts \(\+1 −1\)\n- thêm new.sh \(\+1 −0, chạy được\)\n- xoá old.ts/);
	assert.match(shown, /── a.ts\n {2}one\n- two\n\+ TWO\n {2}three/);

	changed([{ path: "a.ts", mode: "100644", content: b64("đã bị đổi sau khi duyệt") }]);
	assert.match(await use("push_code", { id: 1 }), /^Pushed .*https:\/\/github.com\/o\/r\/tree\/linhchi\/x/);
	const writes = sent.filter((s) => s.method !== "GET");
	assert.deepEqual(
		writes.map((s) => `${s.method} ${s.path}`),
		[
			"POST /repos/o/r/git/blobs",
			"POST /repos/o/r/git/blobs",
			"POST /repos/o/r/git/trees",
			"POST /repos/o/r/git/commits",
			"POST /repos/o/r/git/refs",
		],
	);
	assert.equal(writes[0]!.body.content, b64("one\nTWO\nthree\n"));
	assert.deepEqual(writes[2]!.body, {
		base_tree: "tree0",
		tree: [
			{ path: "a.ts", mode: "100644", type: "blob", sha: "blobs-sha" },
			{ path: "new.sh", mode: "100755", type: "blob", sha: "blobs-sha" },
			{ path: "old.ts", mode: "100644", type: "blob", sha: null },
		],
	});
	assert.deepEqual(writes[3]!.body, { message: "fix: x", tree: "trees-sha", parents: [BASE] });
	assert.deepEqual(writes[4]!.body, { ref: "refs/heads/linhchi/x", sha: "commits-sha" });
	assert.match(await use("push_code", { id: 1 }), /^LỖI This id can no longer/);
	await assert.rejects(card("push_code", { id: 1 }), Refusal);
});

test("adds to an existing branch only forward, never to the main or a protected one", async () => {
	changed([{ path: "a.ts", mode: "100644", content: b64("x") }]);
	assert.match(await prepare({ branch: "main" }), /^LỖI main is the default branch/);
	branches.release = { sha: BASE, protected: true };
	assert.match(await prepare({ branch: "release" }), /^LỖI The branch release is protected/);
	branches.moved = { sha: HEAD };
	assert.match(await prepare({ branch: "moved" }), /^LỖI The branch moved exists and does not end/);
	for (const branch of ["-x", "a..b", "a b", "x.lock", "x/", ""])
		assert.match(await prepare({ branch }), /^LỖI The branch name/, branch);
	assert.match(await prepare({ branch: "fix/a" }), /^Prepared/);
	assert.match(await card("push_code", { id: 1 }), /⚠️ thêm vào nhánh đã có/);
	await use("push_code", { id: 1 });
	const last = sent.at(-1)!;
	assert.deepEqual(
		[last.method, last.path, last.body],
		["PATCH", "/repos/o/r/git/refs/heads/fix/a", { sha: "commits-sha", force: false }],
	);
	assert.ok(sent.every((s) => s.body?.force !== true));
});

test("warns of CI files and secrets, and does not believe what the box says", async () => {
	const key = `ghp_${"a1".repeat(18)}`;
	changed([
		{ path: ".github/workflows/ci.yml", mode: "100644", content: b64("on: push\n") },
		{ path: "k.ts", mode: "100644", content: b64(`const k = "${key}";\n`) },
		{ path: ".env", mode: "100644", content: b64("A=1\n") },
	]);
	const text = await prepare();
	assert.match(text, /⚠️ \.github\/workflows\/ci\.yml điều khiển CI/);
	assert.match(text, /⚠️ k\.ts có chuỗi giống mật khẩu/);
	assert.match(text, /⚠️ \.env thường chứa bí mật/);

	for (const path of ["../x", "/etc/x", ".git/config", "a//b", "a\u202eb", "a\nb"]) {
		changed([{ path, mode: "100644", content: "" }]);
		assert.match(await prepare(), /^LỖI A file has a name/, path);
	}
	changed([{ path: "sub", mode: "160000", content: "" }]);
	assert.match(await prepare(), /^LỖI sub cannot be pushed/);
	changed([], "main");
	assert.match(await prepare(), /^LỖI It is not clear which commit/);
	changed([{ path: "a.ts", mode: "100644", content: b64("y\n".repeat(9000)) }]);
	assert.match(await prepare(), /Thẻ này không hiện nội dung thay đổi vì quá dài/);
	const { rows } = await pool.query("select max(id) as id from pushes");
	const whole = await longDiff(base, { tool: "box__push_code", args: rows[0] });
	assert.equal(whole!.split("\n").filter((l) => l.startsWith("+")).length, 9000);
	assert.equal(await longDiff(base, { tool: "box__push_code", args: { id: 1 } }), undefined, "the card shows it all");
	assert.equal(await longDiff(base, { tool: "notion__create", args: rows[0] }), undefined);
	changed([]);
	assert.match(await prepare(), /^LỖI There is nothing to push/);
	inBox = { code: 1, out: "" };
	assert.match(await prepare(), /^LỖI The box has no code/);
});

test("keeps scripts and runs them by name; going online shows the script and where it may reach", async () => {
	const save = { action: "save", name: "tong", about: "Cộng các số", language: "python", code: "print(1)" };
	assert.match(await use("scripts", { ...save, name: "Tổng" }), /^LỖI Tên chỉ gồm/);
	await use("scripts", save);
	await use("scripts", { ...save, code: "print(2)" });
	assert.equal(await use("scripts", { action: "list" }), "- tong (python): Cộng các số");
	inBox = { code: 1, out: `hỏng ghp_${"a1".repeat(18)}` };
	assert.match(
		await use("run_script", { name: "tong", args: ["3"] }),
		/^LỖI Failed with exit code 1\..*\nhỏng \[đã ẩn\]$/,
	);
	assert.deepEqual(
		[ran.at(-1)!.code, ran.at(-1)!.options.args, ran.at(-1)!.options.hosts],
		["print(2)", ["3"], undefined],
	);
	assert.match(await use("run_script", { name: "khac" }), /^LỖI Needs code/);

	const online = { why: "cài gói", code: "npm ci", hosts: ["Registry.npmjs.org"] };
	assert.match(await card("run_script_online", online), /Ra được: registry\.npmjs\.org\n[\s\S]*\(bash\):\nnpm ci$/);
	for (const hosts of [[], ["*.npmjs.org"], ["https://a.com"], ["localhost"], ["10.0.0.1"], ["a.com,b.com"]])
		await assert.rejects(card("run_script_online", { ...online, hosts }), Refusal, String(hosts));
	await use("run_script_online", online);
	assert.deepEqual(ran.at(-1)!.options.hosts, ["registry.npmjs.org"]);
	await use("scripts", { action: "remove", name: "tong" });
	assert.equal(await use("scripts", { action: "list" }), "No scripts are saved.");
});
