import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { ACCOUNT_ID } from "../src/accounts/account-store.ts";
import { nameFor } from "../src/accounts/accounts.ts";
import { readFields } from "../src/accounts/fields.ts";
import { type Account, inWords, type Plugin, type Settings } from "../src/plugin.ts";
import { watchGoogle } from "../src/plugins/google/watch.ts";
import { BUILT_IN } from "../src/plugins/index.ts";
import { DEFAULT, setProfile } from "../src/profile.ts";
import { TESTER } from "./profile.ts";

const SRC = join(import.meta.dirname, "../src");
const filled: Record<string, Settings> = {
	telegram: { owner_id: 1 },
	google: { email: "a@b.c", groups: ["gmail", "calendar", "files"] },
	ezbookkeeping: { url: "http://l/mcp", web: "https://l.example/" },
	gcp: { project: "my-project", service_account: "a@b.iam.gserviceaccount.com" },
	mcp: { url: "https://m.example/mcp", auth: "none", about: "Weather" },
};
const account = (plugin: Plugin, id: string): Account => ({
	...{ id, title: `My ${id}`, settings: filled[plugin.id] ?? {}, name: nameFor(id) },
	secret: () => "xoxp-1",
	fetch: () => fetch,
	signal: new AbortController().signal,
	call: async () => false,
	tool: () => undefined,
	assistant: undefined as never,
});

test("the core knows no plugin, and a plugin knows only the contract", () => {
	const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
	for (const file of files) {
		const imports = [...readFileSync(join(SRC, file), "utf8").matchAll(/(?:from|import\() ?"(\.[^"]+)"/g)].map((m) =>
			relative(SRC, join(SRC, file, "..", m[1]!)),
		);
		const own = /^plugins\/\w+\//.exec(file)?.[0];
		for (const target of imports) {
			if (own) assert.ok(target === "plugin.ts" || target.startsWith(own), `${file} imports ${target}`);
			else if (file !== "plugins/index.ts")
				assert.ok(!target.startsWith("plugins/") || target === "plugins/index.ts", `${file} imports ${target}`);
		}
	}
});

test("every plugin describes itself in both languages, with names that fit", async (t) => {
	t.after(() => setProfile(TESTER));
	assert.equal(new Set(BUILT_IN.map((p) => p.id)).size, BUILT_IN.length);
	for (const p of BUILT_IN) {
		assert.match(p.id, ACCOUNT_ID);
		assert.deepEqual(
			p.fields.filter((f) => !/^[a-z][a-z_]*$/.test(f.key)),
			[],
		);
		for (const words of [p.about, ...p.fields.map((f) => f.label)]) {
			setProfile({ ...DEFAULT, language: "en" });
			assert.doesNotMatch(inWords(words), /[ăđơưạ-ỹ]/i, p.id);
			setProfile(TESTER);
			assert.ok(inWords(words));
		}
	}
	for (const p of BUILT_IN) {
		if (p.id === "telegram" || p.id === "slack") continue; // these ask their service first
		const names = new Set<string>();
		for (const id of [p.id, `${p.id}-work`]) {
			for (const s of (await p.open(account(p, id))).services ?? []) {
				assert.ok(!names.has(s.name), "each account has tools of its own");
				names.add(s.name);
				const all = [...(s.read ?? []), ...(s.direct ?? []), ...(s.write ?? [])];
				assert.equal(new Set(all).size, all.length, s.name);
				assert.ok(
					all.every((tool) => `${s.name}__${tool}`.length <= 64),
					s.name,
				);
			}
		}
		assert.doesNotMatch(p.guide?.([account(p, p.id), account(p, `${p.id}-work`)]) ?? "", /undefined|\[object/, p.id);
	}
});

test("a form takes only what its fields allow, and keeps what is not given", () => {
	const by = (id: string) => BUILT_IN.find((p) => p.id === id)!;
	const wrong = (id: string, input: object) => "wrong" in readFields(by(id), input as Record<string, unknown>);
	const google = { email: "a@b.c", groups: ["files", "gmail"] };
	assert.deepEqual(readFields(by("google"), google), {
		settings: { email: "a@b.c", groups: ["gmail", "files"] },
		secrets: {},
	});
	for (const over of [{ email: "a" }, { email: 5 }, { groups: [] }, { groups: ["x"] }, { groups: "gmail" }])
		assert.ok(wrong("google", { ...google, ...over }), JSON.stringify(over));
	for (const url of ["file:///etc/passwd", "http://evil.example/mcp", "https://u:p@a.b/", "x"])
		assert.ok(wrong("mcp", { url }), url);
	const old = { url: "https://a.b/", auth: "none" };
	assert.deepEqual(readFields(by("mcp"), { about: " Thời tiết " }, old), {
		settings: { ...old, about: "Thời tiết" },
		secrets: {},
	});
	const token = `1:${"a".repeat(35)}`;
	assert.ok(wrong("telegram", { owner_id: "12" }), "its key is missing");
	assert.deepEqual(readFields(by("telegram"), { owner_id: "12", token }), {
		settings: { owner_id: 12 },
		secrets: { token },
	});
	assert.deepEqual(readFields(by("telegram"), { token: "" }, { owner_id: 12 }, new Set(["token"])), {
		settings: { owner_id: 12 },
		secrets: {},
	});
});

test("Google: mail and events of one account, page by page, without titles", async () => {
	const now = new Date("2026-12-28T08:50:00+07:00");
	const event = (id: string, start: string, end: string, more = {}) => ({
		...{ id, etag: `v-${id}`, summary: "Bí mật" },
		start: { dateTime: `2026-12-28T${start}:00+07:00` },
		end: { dateTime: `2026-12-28T${end}:00+07:00` },
		...more,
	});
	const events = [
		event("a", "09:00", "10:00"),
		event("b", "11:00", "12:00", { transparency: "transparent" }),
		event("c", "13:00", "14:00", { status: "cancelled" }),
		event("d", "15:00", "16:00", { attendees: [{ self: true, responseStatus: "declined" }] }),
		{ id: "e", etag: "x", start: { date: "2026-12-28" }, end: { date: "2026-12-29" } },
	];
	const hosts = new Set<string>();
	const fetchFn = (async (address: string) => {
		const url = new URL(address);
		hosts.add(url.host);
		if (url.host === "gmail.googleapis.com") return Response.json({ messages: [{ id: "m1", snippet: "Bí mật" }] });
		const page = Number(url.searchParams.get("pageToken") ?? 0);
		const more = page + 1 < events.length ? { nextPageToken: String(page + 1) } : {};
		return Response.json({ items: events.slice(page, page + 1), ...more });
	}) as never;
	const source = { title: "Công ty", fetch: () => fetchFn, signal: new AbortController().signal };
	const { things, busy } = await watchGoogle(source, ["gmail", "calendar"]).check(now);
	assert.deepEqual(
		things.map((t) => t.news),
		[
			"Công ty: có thư quan trọng mới.",
			"Lịch mới hoặc thay đổi: Công ty 09:00 28/12",
			"Sắp họp: Công ty 09:00 28/12",
			"Lịch mới hoặc thay đổi: Công ty 11:00 28/12",
			"Lịch mới hoặc thay đổi: Công ty 15:00 28/12",
		],
	);
	assert.deepEqual(
		busy!.map((b) => b.key),
		["a"],
		"only what really takes the owner's time",
	);
	assert.doesNotMatch(JSON.stringify([things, busy]), /Bí mật/);
	assert.deepEqual([...hosts].sort(), ["gmail.googleapis.com", "www.googleapis.com"]);
});
