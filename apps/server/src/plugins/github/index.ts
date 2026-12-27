import { definePlugin } from "../../plugin.ts";
import { escaped, GitHub } from "./git.ts";
import { Pulls } from "./pulls.ts";

const LOGIN = "https://github.com/login/oauth";
const API = "https://api.github.com/";
const MCP = "https://api.githubcopilot.com/mcp/";

export default definePlugin({
	api: 1,
	id: "github",
	title: "GitHub",
	about: {
		en: "Reads code, issues and pull requests; comments and pushes only after you approve",
		vi: "Đọc code, issue và pull request; chỉ comment và push khi được duyệt",
	},
	version: 1,
	fields: [
		{
			key: "ask_review",
			type: "text",
			label: { en: "Comment that calls review bots", vi: "Câu comment để gọi bot review" },
			help: {
				en: "For example @claude review. Requests to review a pull request then get a button that writes it. Only answers by Claude and Codex are understood. Empty: no button.",
				vi: "Ví dụ @claude review. Khi có người nhờ review PR, thẻ sẽ có nút để viết câu này. Hiện chỉ đọc được câu trả lời của Claude và Codex. Để trống thì không có nút.",
			},
			optional: true,
		},
	],
	signIn: {
		serverUrl: MCP,
		authServer: { issuer: LOGIN, authorize: `${LOGIN}/authorize`, token: `${LOGIN}/access_token` },
		app: {
			help: {
				en: "Create a GitHub App at https://github.com/settings/apps with the callback address http://localhost:27890/callback, and install it on the repositories it may see.",
				vi: "Tạo một GitHub App ở https://github.com/settings/apps với địa chỉ callback http://localhost:27890/callback, rồi cài vào những repo được phép xem.",
			},
		},
		callback: { host: "localhost", port: 27890 },
	},

	open(account) {
		const fetchFn = account.fetch(API);
		const pulls = new Pulls(fetchFn);
		const name = account.name("github");
		const askReview = String(account.settings.ask_review ?? "").trim();
		return {
			code: {
				async access(repo) {
					const response = await fetchFn(`${API}repos/${repo}`, {
						headers: { accept: "application/vnd.github+json", "user-agent": "personal-assistant" },
						signal: AbortSignal.timeout(20_000),
					});
					if (response.ok) return (await response.json()).permissions?.push ? "write" : "read";
					await response.body?.cancel();
					if (response.status === 403 || response.status === 404) return undefined;
					throw Object.assign(new Error("GitHub refused"), { code: response.status });
				},
				branchUrl: (repo, branch) => `https://github.com/${repo}/tree/${escaped(branch)}`,
				brief: (ref) => pulls.brief(ref),
				settled: (ref, askedAt, isReview) => pulls.settled(ref, askedAt, isReview),
				...(askReview ? { askReview } : {}),
				async comment(ref, body) {
					const [repo, number] = ref.split("#");
					const [owner, repository] = repo!.split("/");
					return account.call(`${name}__add_issue_comment`, {
						owner,
						repo: repository,
						issue_number: Number(number),
						body,
					});
				},
				askedBots: (ref, since) => pulls.askedBots(ref, since),
				botResults: (ref, since) => pulls.botResults(ref, since),
				git: new GitHub(fetchFn),
			},
			services: [
				{
					name,
					title: account.title,
					connect: { url: MCP, fetch: account.fetch(MCP) },
					read: [
						"get_me",
						"search_repositories",
						"search_code",
						"search_issues",
						"search_pull_requests",
						"search_commits",
						"search_users",
						"get_file_contents",
						"get_commit",
						"list_commits",
						"list_branches",
						"list_tags",
						"get_tag",
						"list_releases",
						"get_latest_release",
						"get_release_by_tag",
						"issue_read",
						"list_issues",
						"list_issue_types",
						"list_issue_fields",
						"get_label",
						"pull_request_read",
						"list_pull_requests",
					],
					// No merge, push, branch, file, fork or repository changes.
					write: [
						"add_issue_comment",
						"update_issue_comment",
						"issue_write",
						"sub_issue_write",
						"create_pull_request",
						"update_pull_request",
						"pull_request_review_write",
						"add_comment_to_pending_review",
						"add_reply_to_pull_request_comment",
					],
				},
			],
		};
	},

	guide: (accounts) =>
		`GitHub: read freely when needed. There is no tool to merge or delete.${
			accounts.length > 1
				? ` The name of a tool says which account it uses: ${accounts.map((a) => `${a.name("github")} is ${a.title}`).join(", ")}. When one cannot see a repository, try the other.`
				: ""
		}`,
	refs: (text) => [...text.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g)].map((m) => `pr:${m[1]}#${m[2]}`),
	urlOf(ref) {
		const [, repo, number] = /^pr:([^#]+)#(\d+)$/.exec(ref) ?? [];
		return repo && `https://github.com/${repo}/pull/${number}`;
	},
});
