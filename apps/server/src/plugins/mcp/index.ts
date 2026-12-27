import { bearer, definePlugin, type Settings } from "../../plugin.ts";

const urlOf = (settings: Settings) => String(settings.url);

/** Any MCP server, without writing a plugin. Nothing is known about its tools, so each call asks until the owner decides. */
export default definePlugin({
	api: 1,
	id: "mcp",
	title: { en: "MCP server", vi: "MCP server" },
	about: {
		en: "Any service with an MCP address. Its tools ask for approval until you say otherwise",
		vi: "Dịch vụ bất kỳ có địa chỉ MCP. Công cụ của nó luôn hỏi trước, tới khi bạn đổi",
	},
	version: 1,
	fields: [
		{
			key: "url",
			type: "url",
			label: { en: "Address", vi: "Địa chỉ" },
			pattern: /https:\/\/\S+|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/\S*)?/,
		},
		{
			key: "auth",
			type: "choice",
			label: { en: "How to sign in", vi: "Cách đăng nhập" },
			options: [
				{ value: "oauth", label: { en: "In the browser", vi: "Trên trình duyệt" } },
				{ value: "key", label: { en: "With a key", vi: "Bằng khoá" } },
				{ value: "none", label: { en: "Not needed", vi: "Không cần" } },
			],
			default: "oauth",
		},
		{ key: "key", type: "secret", optional: true, label: { en: "Key", vi: "Khoá" } },
		{
			key: "about",
			type: "text",
			optional: true,
			label: { en: "What it is for", vi: "Dùng để làm gì" },
			help: { en: "Helps the assistant to choose it.", vi: "Giúp trợ lý biết khi nào nên dùng." },
		},
	],
	signIn: { serverUrl: urlOf, needed: (settings) => settings.auth === "oauth" },
	open(account) {
		const url = urlOf(account.settings);
		const { auth } = account.settings;
		return {
			services: [
				{
					name: account.name("mcp"),
					title: account.title,
					connect:
						auth === "oauth"
							? { url, fetch: account.fetch(url) }
							: auth === "key"
								? bearer(url, account.secret("key"), account)
								: { url, fetch: (input, init) => fetch(input, { ...init, redirect: "error" }) },
					others: "write",
				},
			],
		};
	},
	guide: (accounts) =>
		`Services that the owner added:\n${accounts
			.map((a) => `- ${a.name("mcp")}: ${a.title}${a.settings.about ? `, ${a.settings.about}` : ""}`)
			.join("\n")}`,
});
