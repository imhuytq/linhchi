import assert from "node:assert/strict";
import { test } from "node:test";
import { Pulls } from "../src/plugins/github/pulls.ts";

test("a pull request settles a review, and a deployment only when merged after the request", async () => {
	const pulls = (pull: object, reviews: object[] = []) =>
		new Pulls((async (url: string) =>
			Response.json(url.endsWith("/user") ? { login: "huy" } : url.includes("/reviews") ? reviews : pull)) as never);
	const asked = new Date("2026-12-28T10:00:00Z");
	const merged = { state: "closed", merged: true, closed_at: "2026-12-28T09:00:00Z" };
	assert.equal(await pulls(merged).settled("a/b#1", asked, true), "PR #1 đã merge");
	assert.equal(await pulls(merged).settled("a/b#1", asked, false), undefined);
	assert.ok(await pulls({ ...merged, closed_at: "2026-12-28T11:00:00Z" }).settled("a/b#1", asked, false));
	const review = (login: string, time: string) => ({ user: { login }, submitted_at: `2026-12-28T${time}:00Z` });
	const open = { state: "open", closed_at: null };
	assert.equal(
		await pulls(open, [review("an", "11:00"), review("huy", "09:00")]).settled("a/b#1", asked, true),
		undefined,
	);
	assert.ok(await pulls(open, [review("huy", "11:00")]).settled("a/b#1", asked, true));
});

test("knows when the bots have finished, and what they found", async () => {
	const at = (minute: number) => `2026-12-28T10:${String(minute).padStart(2, "0")}:00Z`;
	const by = (login: string, minute: number, body: string, more = {}) => ({
		user: { login },
		body,
		created_at: at(minute),
		submitted_at: at(minute),
		...more,
	});
	const [claude, codex] = ["claude[bot]", "chatgpt-codex-connector[bot]"];
	let comments: object[] = [];
	let reviews: object[] = [];
	const pulls = new Pulls((async (url: string) =>
		Response.json(
			url.endsWith("/user")
				? { login: "huy" }
				: url.includes("/reviews")
					? reviews
					: url.includes("/issues/")
						? comments
						: [by(codex, 4, "thiếu kiểm tra", { path: "a.ts" }), by(codex, 1, "cũ", { path: "b.ts" })],
		)) as never);
	const since = new Date(at(2));
	comments = [
		by("huy", 2, "@claude @codex review"),
		by(claude, 1, "**Claude finished** lần trước"),
		by(claude, 3, "Claude is working"),
		by(codex, 3, "<!-- codex-pull-request-review-summary -->"),
	];
	assert.deepEqual(await pulls.botResults("a/b#1", since), {});
	assert.equal((await pulls.askedBots("a/b#1", since))!.comment, "@claude @codex review");
	assert.equal(await pulls.askedBots("a/b#1", new Date(at(3))), undefined);
	comments.push(by(claude, 5, "**Claude finished @huy's task** lỗi A"));
	reviews = [by(codex, 4, "Codex Review")];
	const results = await pulls.botResults("a/b#1", since);
	assert.match(results.claude!, /lỗi A/);
	assert.equal(results.codex, "Codex Review\n\na.ts: thiếu kiểm tra");
});
