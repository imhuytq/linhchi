import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, Message, Model } from "@earendil-works/pi-ai";

/** Characters of a token, on the safe side for Vietnamese. */
const PER_TOKEN = 2.5;
/** What stays of a result that had to make room. */
const KEPT = 500;
const CUT = "\n[… left out, as it does not fit in this model; ask for less, or call the tool again if it is needed …]";

type Window = Pick<Model<Api>, "contextWindow">;

/** When to compact: as usual, or earlier for a model that takes in less. What comes next has to fit as well. */
export const compactAt = ({ contextWindow }: Window, usual: number) =>
	contextWindow > 0 ? Math.min(usual, Math.max(contextWindow - 33_000, contextWindow / 2)) : usual;

const size = (m: Message) => JSON.stringify(m).length;

/**
 * The conversation as it is sent. When it is too long for the model, results of tools are shortened, the oldest first and
 * the latest only as far as needed. What is stored stays whole.
 */
export function fit(all: AgentMessage[], { contextWindow }: Window): Message[] {
	const messages = all as Message[];
	if (contextWindow <= 0) return messages;
	// The rest is for the answer.
	let excess = messages.reduce((sum, m) => sum + size(m), 0) - contextWindow * 0.75 * PER_TOKEN;
	if (excess <= 0) return messages;
	const latest = messages.findLastIndex((m) => m.role === "toolResult");
	return messages.map((m, i) => {
		if (excess <= 0 || m.role !== "toolResult") return m;
		const text = m.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
		const keep = i === latest ? Math.max(KEPT, Math.floor(text.length - excess - CUT.length)) : KEPT;
		if (text.length <= keep + CUT.length) return m;
		const short: Message = { ...m, content: [{ type: "text", text: text.slice(0, keep).toWellFormed() + CUT }] };
		excess -= size(m) - size(short);
		return short;
	});
}
