import { bearer, definePlugin } from "../../plugin.ts";

export default definePlugin({
	api: 1,
	id: "linear",
	title: "Linear",
	about: {
		en: "Reads issues and projects; writes issues and comments only after you approve",
		vi: "Đọc đầu việc và dự án; chỉ viết đầu việc và bình luận khi được duyệt",
	},
	help: {
		en: "Create a personal API key in Linear under Settings, Security & access.",
		vi: "Tạo personal API key trong Linear ở Settings, mục Security & access.",
	},
	version: 1,
	fields: [{ key: "key", type: "secret", label: { en: "API key", vi: "Khoá API" }, pattern: /lin_api_\w+/ }],
	open: (account) => ({
		services: [
			{
				name: account.name("linear"),
				title: account.title,
				connect: bearer("https://mcp.linear.app/mcp", account.secret("key"), account),
				read: [
					"SearchEntities",
					"RetrieveEntities",
					"DescribeEntityTypes",
					"ListIssues",
					"QueryIssueActivity",
					"ListIssueLabels",
					"ListProjects",
					"ListProjectUpdates",
					"QueryProjectActivity",
					"ListTeams",
					"ListTeamMembers",
					"ListUsers",
					"GetCurrentUser",
					"ListCycles",
					"ListDocuments",
					"ListInitiativesInView",
					"ListInitiativeUpdates",
					"QueryInitiativeActivity",
					"ListInboxNotifications",
				],
				// Issues and comments only: no delete, bulk change, sharing, projects, documents or automations.
				write: ["CreateIssue", "UpdateIssue", "PostComment", "EditComment"],
			},
		],
	}),
	guide: () => "Linear: read freely when needed. There is no tool to delete.",
	refs: (text) =>
		[...text.matchAll(/linear\.app\/[\w-]+\/issue\/([A-Za-z]{2,7}-\d+)/g)].map((m) => `issue:${m[1]!.toUpperCase()}`),
});
