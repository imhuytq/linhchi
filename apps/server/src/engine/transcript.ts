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

/**
 * Text that the owner did not write is marked, so neither the model nor a summary takes it for their words. The later
 * names are older ones: conversations of that time are still there.
 */
const EVENT = /<(?:event from="[^"]*"|bank_notification|thong_bao_ngan_hang)>/;
const SCHEDULE = /<(?:scheduled_task|lich_tu_dong)>/;
const OUR_TAGS =
	/<\/?\s*(notes|notice|requests|channels|event|slack_work|scheduled_task|bank_notification|summary|latest|thong_bao|viec_slack|lich_tu_dong|ky_uc|tom_tat|gan_nhat)\w*(\s[^<>]*)?>/gi;

/**
 * A received message as the model sees it. `notes`: about the owner. `notices`: shown to the owner since the last message.
 * `brief`: what is going on in this channel, worded by others. `channels`: where else to put what an event or a schedule brings.
 */
export function received(
	item: InboxItem,
	notes: string,
	notices: readonly string[],
	brief = "",
	channels = "",
): string {
	const text = item.text.replace(OUR_TAGS, "");
	return [
		...(notes ? [`<notes>\n${notes}\n</notes>`] : []),
		...(notices.length > 0 ? [`<notice>\n${notices.join("\n")}\n</notice>`] : []),
		...(brief ? [`<requests>\n${brief.replace(OUR_TAGS, "")}\n</requests>`] : []),
		...(channels ? [`<channels>\n${channels.replace(OUR_TAGS, "")}\n</channels>`] : []),
		stamp(item.created_at),
		item.origin === "owner"
			? item.text
			: item.origin === "schedule"
				? `<scheduled_task>\n${text}\n</scheduled_task>`
				: `<event from="${item.origin.slice("event:".length)}">\n${text}\n</event>`,
	].join("\n");
}

/** The notes that a received message carries. */
export const notesIn = (text: string) => /^<(notes|ky_uc)>\n([\s\S]*?)\n<\/\1>/.exec(text)?.[2];

export function speaker(message: AgentMessage): string {
	if (message.role !== "user") return "You";
	const text = messageText(message);
	if (EVENT.test(text)) return "Event";
	return SCHEDULE.test(text) ? "Schedule" : "Owner";
}
