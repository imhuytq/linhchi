/** What messages say and how they are labelled for the model. No state, no I/O. */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import type { InboxItem } from "../store.ts";
import { stamp } from "../time.ts";

export const messageText = (message: AgentMessage): string =>
	typeof message.content === "string"
		? message.content
		: message.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");

export const toolCalls = (message: AssistantMessage): ToolCall[] =>
	message.content.filter((c) => c.type === "toolCall");
export const failed = (message: AssistantMessage) => message.stopReason === "error" || message.stopReason === "aborted";

export function toolResult(call: { id: string; name: string }, text: string, isError = true): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: call.id,
		toolName: call.name,
		content: [{ type: "text", text }],
		isError,
		timestamp: Date.now(),
	};
}

/** Marks text that the owner did not write, so neither the model nor a summary takes it for their words. */
const TAGS = { bank: "bank_notification", schedule: "scheduled_task" };
/** The names these had at first. Conversations of that time are still there. */
const OLD_TAGS = { bank: "thong_bao_ngan_hang", schedule: "lich_tu_dong" };
const OUR_TAGS =
	/<\/?\s*(notes|notice|slack_work|scheduled_task|bank_notification|summary|latest|thong_bao|viec_slack|lich_tu_dong|ky_uc|tom_tat|gan_nhat)\w*\s*>/gi;

/**
 * A received message as the model sees it. `notes`: about the owner. `notices`: shown to the owner since the last message.
 * `brief`: what is going on in this topic, worded by others.
 */
export function received(item: InboxItem, notes: string, notices: readonly string[], brief = ""): string {
	const tag = item.origin === "owner" ? undefined : TAGS[item.origin];
	return [
		...(notes ? [`<notes>\n${notes}\n</notes>`] : []),
		...(notices.length > 0 ? [`<notice>\n${notices.join("\n")}\n</notice>`] : []),
		...(brief ? [`<slack_work>\n${brief.replace(OUR_TAGS, "")}\n</slack_work>`] : []),
		stamp(item.created_at),
		tag ? `<${tag}>\n${item.text.replace(OUR_TAGS, "")}\n</${tag}>` : item.text,
	].join("\n");
}

/** The notes that a received message carries. */
export const notesIn = (text: string) => /^<(notes|ky_uc)>\n([\s\S]*?)\n<\/\1>/.exec(text)?.[2];

export function speaker(message: AgentMessage): string {
	if (message.role !== "user") return "You";
	const text = messageText(message);
	const from = (origin: keyof typeof TAGS) =>
		text.includes(`<${TAGS[origin]}>`) || text.includes(`<${OLD_TAGS[origin]}>`);
	if (from("bank")) return "Bank notification";
	return from("schedule") ? "Schedule" : "Owner";
}
