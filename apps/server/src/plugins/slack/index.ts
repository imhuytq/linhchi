import { bearer, definePlugin, type Inbox, SignInRequired } from "../../plugin.ts";
import { SlackLive } from "./live.ts";
import { destination, slackNames, slackPreview } from "./preview.ts";
import { isRefused, Slack } from "./slack.ts";

const SEND = "slack_send_message";
const SEARCH = "slack_search_public_and_private";

export default definePlugin({
	api: 1,
	id: "slack",
	title: "Slack",
	about: {
		en: "Reads your conversations, files requests into your channels and reminds you; writes only after you approve",
		vi: "Đọc các cuộc trò chuyện, xếp việc vào topic và nhắc; chỉ gửi tin khi được duyệt",
	},
	help: {
		en: "Create an app at https://api.slack.com/apps and install it in your workspace. The user token is under OAuth & Permissions. For news without delay, turn on Socket Mode, subscribe to message events on behalf of users, and create an app-level token with connections:write.",
		vi: "Tạo app ở https://api.slack.com/apps rồi cài vào workspace. User token nằm ở mục OAuth & Permissions. Muốn nhận tin ngay, bật Socket Mode, đăng ký các sự kiện message ở phần on behalf of users, và tạo app-level token có quyền connections:write.",
	},
	version: 1,
	fields: [
		{
			key: "token",
			type: "secret",
			label: { en: "User token (xoxp-…)", vi: "User token (xoxp-…)" },
			pattern: /xox[a-z]-\S+/,
		},
		{
			key: "app_token",
			type: "secret",
			optional: true,
			label: { en: "App-level token (xapp-…)", vi: "App-level token (xapp-…)" },
			help: {
				en: "Without it, new messages are looked for once a minute.",
				vi: "Không có thì mỗi phút tìm tin mới một lần.",
			},
			pattern: /xapp-\S+/,
		},
	],

	async open(account) {
		const token = account.secret("token");
		const name = account.name("slack");
		const toolName = (tool: string) => `${name}__${tool}`;
		const slack = new Slack(token, () => account.tool(toolName(SEARCH)));
		await slack.me().catch((error) => {
			if (isRefused(error)) throw new SignInRequired(account.id);
			throw error;
		});
		const appToken = account.secret("app_token");
		const live = appToken ? new SlackLive(appToken, async () => (await slack.me()).id) : undefined;
		const inbox: Inbox = {
			service: "Slack",
			owner: () => slack.owner(),
			place: (channel) => slack.place(channel),
			link: (channel, ts, thread) => slack.link(channel, ts, thread),
			discover: (since, now) => slack.discover(since, now),
			read: (channel, thread, since) => slack.read(channel, thread, since),
			message: (channel, ts, thread) => slack.message(channel, ts, thread),
			images: (channel, ts, thread) => slack.images(channel, ts, thread),
			send: (channel, thread, message) =>
				account.call(toolName(SEND), { channel_id: channel, thread_ts: thread, message }),
			destination: (tool, args) => (tool === toolName(SEND) ? destination(args) : undefined),
			...(live ? { live } : {}),
		};
		return {
			inbox,
			services: [
				{
					name,
					title: account.title,
					connect: bearer("https://mcp.slack.com/mcp", token, account),
					read: [
						"slack_search_public",
						SEARCH,
						"slack_search_channels",
						"slack_search_users",
						"slack_read_channel",
						"slack_read_thread",
						"slack_list_channel_members",
						"slack_list_user_channels",
					],
					// No scheduled messages or drafts.
					write: [SEND],
					previews: { [SEND]: slackPreview(account.title, slackNames(token)) },
				},
			],
		};
	},

	guide: (accounts) =>
		`Slack: the owner's conversations, read with the owner's account. Read only what is needed. Never mention a whole channel. It can search by meaning: write the whole question into natural_language_query.${
			accounts.length > 1
				? `\nThe name of a tool says which workspace it uses: ${accounts.map((a) => `${a.name("slack")} is ${a.title}`).join(", ")}. Answer in the workspace that a message came from.`
				: ""
		}`,
});
