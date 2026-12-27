import { definePlugin } from "../../plugin.ts";
import { Telegram } from "./telegram.ts";

export default definePlugin({
	api: 1,
	id: "telegram",
	title: "Telegram",
	about: {
		en: "Talk to the assistant in a private chat with your own bot, with one topic for each piece of work",
		vi: "Nhắn với trợ lý trong chat riêng với bot của bạn, mỗi việc một topic",
	},
	help: {
		en: "Create a bot with @BotFather and turn on Threaded Mode for it. Write to @userinfobot to see your own number. Then send /start to your bot.",
		vi: "Tạo bot bằng @BotFather và bật Threaded Mode cho bot. Nhắn @userinfobot để xem số ID của bạn. Sau đó gửi /start cho bot.",
	},
	version: 1,
	fields: [
		{ key: "token", type: "secret", label: { en: "Token of the bot", vi: "Token của bot" }, pattern: /\d+:[\w-]{30,}/ },
		{
			key: "owner_id",
			type: "number",
			label: { en: "Your Telegram user ID", vi: "ID Telegram của bạn" },
			help: { en: "Only this person can talk to the bot.", vi: "Chỉ người này nói chuyện được với bot." },
		},
	],
	async open(account) {
		const telegram = new Telegram({ token: account.secret("token"), ownerId: Number(account.settings.owner_id) });
		await telegram.check(account.id);
		telegram.connect(account.assistant, () => account.assistant.name());
		return { channel: telegram, close: () => telegram.close() };
	},
});
