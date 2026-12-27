import assert from "node:assert/strict";
import { test } from "node:test";
import { slackNames, slackPreview } from "../src/services/guards.ts";
import { Refusal } from "../src/tools.ts";

const preview = slackPreview(async (id) => `#chung (${id})`);
const ok = { channel_id: "C12345678", text: "Chào *team*" };

test("a Slack card shows where, which thread and the exact text", async () => {
	assert.equal(
		await preview({ ...ok, thread_ts: "1700000000.123456" }),
		"Gửi Slack bằng tài khoản của anh\nTới: #chung (C12345678)\nThread: 1700000000.123456\nNội dung chính xác:\nChào *team*",
	);
	assert.match(await preview(ok), /Thread: không \(tin mới\)/);
});

test("anything but one plain message is refused", async () => {
	for (const args of [
		{ text: "x" },
		{ channel_id: "C12345678" },
		{ ...ok, text: " " },
		{ ...ok, message: "thứ hai" },
		{ ...ok, message: 5 },
		{ ...ok, channel: "C87654321" },
		{ ...ok, text: "x".repeat(4001) },
		{ ...ok, text: "gấp <!channel>" },
		{ ...ok, text: "gấp <!subteam^S1>" },
		{ ...ok, text: "@Everyone ơi" },
		{ ...ok, reply_broadcast: true },
		{ ...ok, thread_ts: "hôm qua" },
		{ ...ok, blocks: [] },
	])
		await assert.rejects(preview(args), Refusal, JSON.stringify(args));
});

test("Slack names are looked up, and a failed lookup still shows the ID", async () => {
	const fake = (async (address: string, init: RequestInit) => {
		const url = new URL(address);
		assert.equal(new Headers(init.headers).get("authorization"), "Bearer k");
		assert.doesNotMatch(address, /k$|token/);
		if (url.pathname.endsWith("users.info")) return Response.json({ ok: true, user: { real_name: "Minh" } });
		const channel = {
			C12345678: { name: "chung", is_private: true, is_ext_shared: true },
			D12345678: { is_im: true, user: "U12345678" },
		}[url.searchParams.get("channel")!];
		return Response.json(channel ? { ok: true, channel } : { ok: false });
	}) as unknown as typeof fetch;
	const names = slackNames("k", fake);
	assert.equal(await names("C12345678"), "#chung (kênh riêng tư, C12345678) · CÓ NGƯỜI NGOÀI TỔ CHỨC");
	assert.equal(await names("D12345678"), "DM với Minh (D12345678)");
	assert.equal(await names("U12345678"), "DM với Minh (U12345678)");
	assert.equal(await names("C00000000"), "C00000000 (không tra được tên)");
	assert.equal(await names("general"), "general (không tra được tên)");
});
