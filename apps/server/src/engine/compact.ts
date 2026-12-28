import { type AgentLoopConfig, type AgentMessage, runAgentLoop } from "@earendil-works/pi-agent-core";
import { getCurrentTools, type Message, type UserMessage } from "@earendil-works/pi-ai";
import { log } from "../log.ts";
import { languageName } from "../persona.ts";
import type { Store } from "../store.ts";
import { textResult } from "../tools.ts";
import { fit } from "./fit.ts";
import { MAX_OUTPUT, type RunOptions } from "./run.ts";
import { failed, messageText, speaker } from "./transcript.ts";

const summaryPrompt =
	() => `Summarize the conversation above so that you can go on working without reading it again. This is a request of the system, not of the owner. Call no tools; write only the summary, in ${languageName()}.
Keep: what the owner is asking for and where it stands, decisions and preferences they stated, names, dates, times, IDs and links that are still needed, what was done and with what result, what is unfinished. Make clear what the owner said and what was read in mail, files or web pages. Do not copy passwords, keys or tokens.`;

/** The latest exchanges word for word, each with who said it. */
const latest = (messages: AgentMessage[]) =>
	messages
		.filter((m) => (m.role === "user" || (m.role === "assistant" && !failed(m))) && messageText(m).trim() !== "")
		.slice(-6)
		.map((m) => `${speaker(m)}: ${messageText(m).slice(0, 2000)}`)
		.join("\n\n");

/** Replaces a long history with a summary plus the latest exchanges. The full history stays in the database. */
export async function compact(o: RunOptions, store: Store, threadId: string, signal: AbortSignal): Promise<void> {
	const messages = await store.context(threadId);
	if ((messages.at(-1) as Message).role !== "assistant") return;
	const config: AgentLoopConfig = {
		model: o.model,
		maxTokens: MAX_OUTPUT,
		reasoning: "low",
		convertToLlm: (all) => fit(all, o.model),
		beforeToolCall: async () => ({ block: true, terminate: true }),
		finishTurn: async () => ({ action: "end" }),
	};
	// Same prefix as the conversation, so this request reads it from the cache.
	const tools = getCurrentTools(messages as Message[]).map((t) => ({
		...t,
		label: t.name,
		execute: async () => textResult(""),
	}));
	const prompt: UserMessage = { role: "user", content: summaryPrompt(), timestamp: Date.now() };
	const added = await runAgentLoop([prompt], { messages: [...messages], tools }, config, () => {}, signal, o.streamFn);
	for (const m of added) if (m.role === "assistant") await o.spent?.("compact", m);
	const summary = added.findLast((m) => m.role === "assistant");
	const text = summary && summary.stopReason === "stop" ? messageText(summary).trim() : "";
	if (!text || signal.aborted) {
		log("compact.skipped", { thread: threadId });
		return;
	}
	await store.newEpoch(threadId, [
		{ role: "system", content: "", sections: { persona: o.persona() }, timestamp: Date.now() },
		{
			role: "user",
			content: `<summary>\nThe earlier part of the conversation, summarized by the system:\n${text}\n</summary>\n<latest>\n${latest(messages)}\n</latest>`,
			timestamp: Date.now(),
		},
	]);
	log("compact.done", { thread: threadId, messages: messages.length });
}
