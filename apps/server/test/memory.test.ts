import assert from "node:assert/strict";
import { test } from "node:test";
import { classify, Memory } from "../src/memory/memory.ts";
import { Search, searchTool } from "../src/memory/search.ts";
import type { CatalogTool } from "../src/tools.ts";
import { database } from "./helpers.ts";

// The cases of integrations/test_memory_guard.py.
const WORK = [
	"Dự án: HM",
	"Tiến độ: A-42 thử nghiệm ngày 20/12/2026",
	"Quyết định: Atlas chuyển Node.js sang Go để giảm độ trễ",
	"Phân công: Atlas - Minh phụ trách backend",
	"Kiến trúc: Atlas dùng REST API và PostgreSQL 16",
	"Cuộc họp: Atlas thống nhất dời ngày bàn giao",
	"Vấn đề: Atlas bị chậm, sẽ tăng bộ nhớ đệm",
	"Thời hạn: Atlas bàn giao bản beta trước 17:00 ngày 30/12",
	"Ưu tiên: Atlas giảm 30% độ trễ API trong quý 1",
	"Kiến trúc: Atlas dùng C# và .NET cho dịch vụ thanh toán",
];
const PERSONAL = [
	"Sở thích: Anh thích trà ô long",
	"Thói quen: Anh chạy bộ lúc 6:00 sáng",
	"Cá nhân: Anh có con gái tên An",
	"Cam kết: Đưa mẹ đi khám thứ Bảy 20/12",
];
const REJECTED = [
	"Dự án: Atlas confidential",
	"Dự án: Atlas chứa mật khẩu mẫu",
	"Quyết định: Atlas API key mẫu",
	"Dự án: Atlas token mẫu",
	"Phân công: Atlas có email liên hệ",
	"Tiến độ: Atlas vượt ngân sách",
	"Dự án: Atlas dữ liệu khách hàng",
	"Cuộc họp: Atlas - tài liệu mật",
	"Dự án: Atlas team.test",
	"Dự án: Atlas 10.0.0.1",
	"Cá nhân: Thích trà và dự án Atlas",
	"Sở thích: lương tháng này",
	"Cá nhân: số CCCD của anh",
	"Cá nhân: Anh ở 12 Lý Thường Kiệt, địa chỉ mới",
	"Dự án: Atlas dùng sk_live_abcdefghijklmnop",
	"Ghi chú: không có nhãn",
	"Dự án: Atlas\nhai dòng",
	`Dự án: ${"a ".repeat(100)}`,
	"Vấn đề: xem https://example.com/x",
	"Cá nhân: STK 0123456789",
];

test("the memory guard decides as the Python one does", () => {
	for (const note of WORK) assert.equal(classify(note).category, "work", note);
	for (const note of PERSONAL) assert.equal(classify(note).category, "personal", note);
	for (const note of REJECTED) assert.throws(() => classify(note), Error, note);
	assert.equal(classify("Sở thích: Anh thích trà".normalize("NFD")).category, "personal");
	assert.throws(() => classify("Dự án: Atlas mật khẩu mẫu".normalize("NFD")));
});

test("notes: guarded, replaced when no longer true, and gone when Minh says so", async () => {
	const { pool, drop } = await database();
	try {
		const memory = new Memory(pool);
		const search = searchTool(new Search(pool));
		const run = async (tool: CatalogTool, args: object) => {
			const { content, isError } = await tool.execute("1", args as never);
			return `${isError ? "LỖI " : ""}${content.map((c) => ("text" in c ? c.text : "")).join("")}`;
		};
		const [remember, forget] = memory.tools() as [CatalogTool, CatalogTool];
		assert.equal(await memory.forConversation(), "");
		assert.match(await run(remember, { content: "Dự án: Atlas token mẫu" }), /^LỖI Not stored/);
		assert.match(await run(remember, { content: "Dự án: Atlas", aliases: "mật khẩu Atlas" }), /^LỖI Not stored/);
		await run(remember, { content: "Sở thích: Anh thích trà ô long", aliases: "đồ uống, tea, công việc" });
		await run(remember, { content: "Sở thích: Anh thích trà ô long" });
		assert.equal(await memory.forConversation(), "[N1] Sở thích: Anh thích trà ô long");
		assert.match(await run(search, { query: "do uong" }), /N1 \| .* \| Sở thích: Anh thích trà ô long$/);

		assert.match(await run(remember, { content: "Sở thích: Anh thích cà phê", replaces: 9 }), /^LỖI/);
		await run(remember, { content: "Sở thích: Anh thích cà phê", replaces: 1 });
		assert.equal(await memory.forConversation(), "[N2] Sở thích: Anh thích cà phê");
		assert.match(await run(search, { query: "trà", in: ["notes"] }), /N1 .* no longer true since/i);
		assert.equal(await run(forget, { id: 2 }), "Deleted: Sở thích: Anh thích cà phê");
		assert.match(await run(forget, { id: 2 }), /^LỖI/);
		assert.equal(await memory.forConversation(), "", "what it replaced stays history");

		for (let i = 0; i < 40; i++) await memory.add(`Dự án: ${i} ${"dài ".repeat(35)}`, "");
		const shown = await memory.forConversation();
		assert.ok(shown.length < 4200);
		assert.match(shown, /^\[N\d+\] Dự án: 39 [\s\S]*\d+ older notes/);
	} finally {
		await drop();
	}
});

test("old chats: a question with its answer, never the one being answered or a bank notification", async () => {
	const { pool, store, drop } = await database();
	try {
		const thread = await store.threadAt("t1");
		const user = (text: string) => ({ role: "user" as const, content: text, timestamp: 1 });
		const reply = (text: string, stopReason: string) =>
			({ role: "assistant", content: [{ type: "text", text }], stopReason, timestamp: 1 }) as never;
		const receive = async (key: string, text: string, origin: "owner" | "event:bank") => {
			await store.enqueue(thread, key, text, origin);
			const item = (await store.queued(thread)).at(-1)!;
			await store.append(thread, user(`<ky_uc>bí ẩn</ky_uc> ${text}`), { inboxId: item.id });
		};
		await receive("1", "quán nào gần nhà", "owner");
		await store.append(thread, reply("để em tìm nhà hàng", "toolUse"));
		await store.append(thread, reply("Có quán Phở Thìn", "stop"));
		await receive("2", "biến động Phở Thìn", "event:bank");
		await store.append(thread, reply("Đã ghi Phở Thìn", "stop"));
		await store.newEpoch(thread, []);
		await receive("3", "Phở Thìn ở đâu nhỉ", "owner");
		const search = new Search(pool);
		const find = async (text: string) => (await search.chats({ text, limit: 5 })).rows;
		assert.deepEqual(
			(await find("pho thin")).map((c) => [c.question, c.answer]),
			[["quán nào gần nhà", "Có quán Phở Thìn"]],
		);
		assert.deepEqual(await find("bí ẩn"), []);
	} finally {
		await drop();
	}
});
