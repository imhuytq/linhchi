import { texts } from "../../plugin.ts";

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export const words = texts({
	en: {
		card: "⚠️ Needs your approval",
		approve: "✅ Approve",
		deny: "❌ Decline",
		hello: (assistant: string) => `I am ${assistant}, your personal assistant.`,
		fresh: "I started a new conversation in this topic.",
		notices: "From now on, notices and scheduled messages come to this topic.",
		onlyText: "I can only read text messages so far, not pictures, files or recordings.",
		received: "Got it",
		expired: "This request has expired; nothing was done",
		handled: "This request was already handled",
		failed: "I did not get this message because of a system error. Please send it again.",
	},
	vi: ({ self, owner }) => ({
		card: `⚠️ Cần ${owner} duyệt`,
		approve: "✅ Duyệt",
		deny: "❌ Từ chối",
		hello: (assistant) => `${capital(self)} là ${assistant}, thư ký riêng của ${owner}.`,
		fresh: `${capital(self)} đã bắt đầu cuộc trò chuyện mới ở topic này.`,
		notices: "Từ giờ thông báo và lịch tự động vào topic này.",
		onlyText: `${capital(self)} mới đọc được tin nhắn chữ, chưa đọc được ảnh, file hay ghi âm.`,
		received: "Đã nhận",
		expired: "Yêu cầu đã quá hạn, chưa thực hiện",
		handled: "Yêu cầu này đã được xử lý",
		failed: `${capital(self)} chưa nhận được tin này vì lỗi hệ thống. ${capital(owner)} gửi lại giúp ${self}.`,
	}),
});
