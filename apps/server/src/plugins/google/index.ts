import { definePlugin, type Settings, texts } from "../../plugin.ts";
import { watchGoogle } from "./watch.ts";

type Group = "gmail" | "calendar" | "files";

/** Read-only by scope as well: Google refuses writes even if a write tool were exposed. */
const SCOPES: Record<Group, string[]> = {
	gmail: ["gmail.readonly"],
	calendar: ["calendar.readonly"],
	files: ["drive.readonly", "documents.readonly", "spreadsheets.readonly"],
};
const READS: Record<Group, string> = { gmail: "mail", calendar: "calendar", files: "files" };

const PRODUCTS: { product: string; title: string; group: Group; read: string[] }[] = [
	{
		product: "gmail",
		title: "Gmail",
		group: "gmail",
		read: ["search_threads", "get_thread", "get_message", "list_labels"],
	},
	{
		product: "calendar",
		title: "", // in the owner's language
		group: "calendar",
		read: ["list_calendars", "list_events", "search_events", "get_event", "suggest_time"],
	},
	{
		product: "drive",
		title: "Drive",
		group: "files",
		read: ["search_files", "list_recent_files", "get_file_metadata", "read_file_content"],
	},
	{ product: "docs", title: "Docs", group: "files", read: ["read_doc"] },
	{ product: "sheets", title: "Sheets", group: "files", read: ["get_spreadsheet", "get_values"] },
];

const words = texts({
	en: {
		calendar: "Calendar",
		pick: (email: string) => `Choose the account ${email} and tick every box. Only permission to read is asked for.`,
		notAllTicked: "Not every box for reading was ticked",
		cannotCheck: (status: number) => `Could not check the account (HTTP ${status})`,
		wrongAccount: (email: string) => `Signed in to the wrong account; ${email} is needed`,
	},
	vi: () => ({
		calendar: "Lịch",
		pick: (email) => `Chọn đúng tài khoản ${email} và tick đủ các ô. Chỉ xin quyền đọc.`,
		notAllTicked: "Chưa tick đủ các ô quyền đọc",
		cannotCheck: (status) => `Không kiểm tra được tài khoản (HTTP ${status})`,
		wrongAccount: (email) => `Đăng nhập nhầm tài khoản, cần ${email}`,
	}),
});

const emailOf = (settings: Settings) => String(settings.email).toLowerCase();
const groupsOf = (settings: Settings) => (settings.groups ?? []) as Group[];
const scopeOf = (settings: Settings) =>
	groupsOf(settings)
		.flatMap((g) => SCOPES[g].map((s) => `https://www.googleapis.com/auth/${s}`))
		.join(" ");

/** Whose data a token opens, asked in a way that the granted scopes allow. */
// biome-ignore lint/suspicious/noExplicitAny: the shape depends on the address.
const WHO: Record<Group, { url: string; pick(body: Record<string, any>): unknown }> = {
	gmail: { url: "https://gmail.googleapis.com/gmail/v1/users/me/profile", pick: (b) => b.emailAddress },
	calendar: { url: "https://www.googleapis.com/calendar/v3/calendars/primary", pick: (b) => b.id },
	files: { url: "https://www.googleapis.com/drive/v3/about?fields=user", pick: (b) => b.user?.emailAddress },
};

export default definePlugin({
	api: 1,
	id: "google",
	title: "Google",
	about: {
		en: "Reads mail, calendar and files. It can change nothing",
		vi: "Đọc thư, lịch và file. Không sửa được gì",
	},
	version: 1,
	fields: [
		{
			key: "email",
			type: "text",
			label: { en: "Address of the account", vi: "Địa chỉ tài khoản" },
			pattern: /[^\s@<>]+@[^\s@<>]+/,
		},
		{
			key: "groups",
			type: "choices",
			label: { en: "What may be read", vi: "Được đọc những gì" },
			options: [
				{ value: "gmail", label: { en: "Mail", vi: "Thư" } },
				{ value: "calendar", label: { en: "Calendar", vi: "Lịch" } },
				{ value: "files", label: { en: "Drive, Docs and Sheets", vi: "Drive, Docs và Sheets" } },
			],
		},
	],
	signIn: {
		serverUrl: "https://www.googleapis.com/",
		authServer: {
			issuer: "https://accounts.google.com",
			authorize: "https://accounts.google.com/o/oauth2/v2/auth",
			token: "https://oauth2.googleapis.com/token",
		},
		app: {
			help: {
				en: "In https://console.cloud.google.com create an OAuth client of the type Desktop app, turn on the APIs you want to read and their MCP servers, and add your address as a test user.",
				vi: "Trong https://console.cloud.google.com tạo OAuth client loại Desktop app, bật các API muốn đọc cùng MCP server của chúng, và thêm địa chỉ của bạn làm test user.",
			},
		},
		scope: scopeOf,
		params: (settings) => ({ access_type: "offline", prompt: "consent", login_hint: emailOf(settings) }),
		hint: (settings) => words().pick(emailOf(settings)),
		/** A wrong account would be labelled as the right one from then on. */
		async check(fetchFn, settings, granted) {
			const have = new Set(granted.split(" "));
			if (
				scopeOf(settings)
					.split(" ")
					.some((s) => !have.has(s))
			)
				throw new Error(words().notAllTicked);
			const { url, pick } = WHO[groupsOf(settings)[0]!];
			const response = await fetchFn(url);
			if (!response.ok) throw new Error(words().cannotCheck(response.status));
			if (String(pick(await response.json())).toLowerCase() !== emailOf(settings))
				throw new Error(words().wrongAccount(emailOf(settings)));
		},
	},

	open(account) {
		const groups = groupsOf(account.settings);
		return {
			services: PRODUCTS.filter((p) => groups.includes(p.group)).map(({ product, title, read }) => {
				const url = `https://${product}mcp.googleapis.com/mcp/v1self`;
				return {
					name: account.name(product),
					title: `${title || words().calendar} (${emailOf(account.settings)})`,
					connect: { url, fetch: account.fetch(url) },
					read,
				};
			}),
			...(groups.some((g) => g !== "files") ? { watch: watchGoogle(account, groups) } : {}),
		};
	},

	guide: (accounts) => `Google, read only. The name of a tool says which account it uses:
- ${accounts
		.map((a) => {
			const groups = groupsOf(a.settings);
			const product = PRODUCTS.find((p) => groups.includes(p.group))!.product;
			return `${a.title} is ${emailOf(a.settings)} (${groups.map((g) => READS[g]).join(", ")}; tools such as ${a.name(product)})`;
		})
		.join(". ")}.
- A general question about mail or calendar: look at every account that has it, merge the results by time, and point out overlapping events. Where the notes about the owner say which account is for what, follow them.
- Open an ID with the account that returned it. Always say which account something came from. When an account fails, say so; never use another in its place.
- Search mail with Gmail syntax, such as is:important newer_than:1d. Read Google Docs with read_doc. For Google Sheets use get_spreadsheet to learn the sheet names, then get_values for a range; read a large sheet in parts. Read other files with read_file_content.
- Google may ask the owner before it lets you read mail or files from outsiders. If they decline or do not answer in time, say what you could not read, and do not try another way.
- You cannot send mail or change events or files. If the owner needs that, write a draft in the chat.`,
});
