import { definePlugin } from "../../plugin.ts";

const MCP = "https://mcp.notion.com/mcp";

export default definePlugin({
	api: 1,
	id: "notion",
	title: "Notion",
	about: {
		en: "Reads pages and databases; changes pages only after you approve",
		vi: "Đọc trang và cơ sở dữ liệu; chỉ sửa trang khi được duyệt",
	},
	version: 1,
	fields: [],
	signIn: { serverUrl: MCP },
	open: (account) => ({
		services: [
			{
				name: account.name("notion"),
				title: account.title,
				connect: { url: MCP, fetch: account.fetch(MCP) },
				read: [
					"notion-search",
					"notion-fetch",
					"notion-get-comments",
					"notion-get-users",
					"notion-get-teams",
					"notion-get-self",
					"notion-query-data-sources",
					"notion-query-meeting-notes",
					"notion-list-pages",
					"notion-list-page-backlinks",
					"notion-get-file-content",
					"notion-get-suggested-edit",
				],
				// No delete, move, restore, database or file changes.
				write: ["notion-create-pages", "notion-update-page", "notion-create-comment"],
			},
		],
	}),
	guide: () =>
		"Notion: read freely when needed. Changing a page can overwrite what is there: say exactly which part changes. There is no tool to delete.",
});
