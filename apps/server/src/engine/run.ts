import {
	type AgentContext,
	type AgentLoopConfig,
	type AgentMessage,
	runAgentLoop,
	runAgentLoopContinue,
	type StreamFn,
	type ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import {
	type Api,
	type AssistantMessage,
	getCurrentSystemMessage,
	getCurrentTools,
	type Message,
	type Model,
	type SystemMessage,
	type UserMessage,
} from "@earendil-works/pi-ai";
import { say } from "../i18n/say.ts";
import { log } from "../log.ts";
import type { Purpose } from "../spending.ts";
import type { InboxItem, Store } from "../store.ts";
import {
	type CatalogTool,
	findToolsTool,
	mayUse,
	type Origin,
	previewCall,
	Refusal,
	type ToolSource,
} from "../tools.ts";
import type { Approvals } from "./approvals.ts";
import { compactAt, fit } from "./fit.ts";
import type { Outbox, Progress } from "./outbox.ts";
import { failed, messageText, notesIn, received } from "./transcript.ts";

export interface RunOptions {
	model: Model<Api>;
	streamFn: StreamFn;
	/** What the model is told about its job; read before every run, as the profile can change. */
	persona: () => string;
	thinkingLevel?: ThinkingLevel;
	/** Always in the request. */
	coreTools?: () => readonly CatalogTool[];
	/** Found through find_tools. */
	catalog?: ToolSource;
	/** Lasting notes about the owner, or "" when there are none. Must not reject. */
	notes?: () => Promise<string>;
	/** What is going on in the channel of a conversation, and about what `text` names, or "". Must not reject. */
	brief?: (threadId: string, text: string) => Promise<string>;
	/** The owner's channels, a line each, for work that they did not start. */
	channels?: () => string;
	/** Something the owner should know before they approve a call, or "". */
	warning?: (threadId: string, tool: CatalogTool, args: Record<string, unknown>) => Promise<string>;
	/** Told of every model call. Must not reject. */
	spent?: (purpose: Purpose, answer: AssistantMessage) => Promise<void>;
	/**
	 * Told when scheduled work came to its end, or could not. Returns whether the owner knows already that it fails, so
	 * that the same failure is not told with every run. Must not reject.
	 */
	ended?: (threadId: string, ok: boolean) => Promise<boolean>;
	compactAtTokens?: number;
	/**
	 * The same for work the owner did not start. It arrives hours apart, when the cache has expired, so each time the whole
	 * history is paid for again.
	 */
	backgroundCompactAtTokens?: number;
	/** The same for a conversation that rests: the next message would pay for all of it again. */
	restCompactAtTokens?: number;
	maxTurns?: number;
}

export const MAX_OUTPUT = 16_000;
const BACKGROUND = 20_000;
/** What to do about the length of a conversation: compact it now, or once the owner pauses, or nothing. */
export type Length = "long" | "rest" | "short";

/** The owner's messages at the head of the queue; the ones behind something else wait for their turn. */
export const ownersFirst = (items: InboxItem[]): InboxItem[] => {
	const other = items.findIndex((i) => i.origin !== "owner");
	return other < 0 ? items : items.slice(0, other);
};

export interface RunInput {
	threadId: string;
	/** The conversation so far. */
	messages: AgentMessage[];
	/** New messages to answer; empty to go on with unfinished work. */
	queued: InboxItem[];
	/** Where the work came from, which decides what it may do. */
	origin: Origin;
	signal: AbortSignal;
}

type LoopEvent = Parameters<Parameters<typeof runAgentLoop>[3]>[0];
type BeforeToolCall = Parameters<NonNullable<AgentLoopConfig["beforeToolCall"]>>[0];
type FinishTurn = Parameters<NonNullable<AgentLoopConfig["finishTurn"]>>[0];

/** One run of the model over a conversation: from new messages to an answer, a card, or a stop. */
export class Run {
	readonly #o: RunOptions;
	readonly #store: Store;
	readonly #outbox: Outbox;
	readonly #approvals: Approvals;
	readonly #in: RunInput;
	readonly #limit: number;
	/** Service tools the conversation has found so far. */
	readonly #loaded: Set<string>;
	#loadedChanged = false;
	readonly #finder: CatalogTool;
	readonly #inboxIds = new WeakMap<AgentMessage, number>();
	readonly #taken = new Set<number>();
	/** Calls that ended in a card. */
	readonly #gated = new Set<string>();
	#turns = 0;
	#tooMany = false;
	#last: AssistantMessage | undefined;
	#home: string | null | undefined;
	#shownNotes: string | undefined;
	#live!: Progress;

	constructor(options: RunOptions, store: Store, outbox: Outbox, approvals: Approvals, input: RunInput) {
		this.#o = options;
		this.#store = store;
		this.#outbox = outbox;
		this.#approvals = approvals;
		this.#in = input;
		this.#limit = options.maxTurns ?? 40;
		this.#loaded = new Set(getCurrentTools(input.messages as Message[]).map((t) => t.name));
		const usable = () => this.#catalog().filter((t) => mayUse(input.origin, t));
		// An event has only the few tools of its account, so they are there from the start.
		if (input.origin.startsWith("event:")) for (const t of usable()) this.#loaded.add(t.name);
		this.#finder = findToolsTool(usable, (names) => {
			for (const name of names) this.#loaded.add(name);
			this.#loadedChanged = true;
		});
	}

	async start(): Promise<Length> {
		const { threadId, messages, queued, origin, signal } = this.#in;
		this.#home = await this.#outbox.home(threadId);
		this.#live = this.#outbox.live(threadId, this.#home);
		const config: AgentLoopConfig = {
			model: this.#o.model,
			maxTokens: MAX_OUTPUT,
			...(this.#o.thinkingLevel === "off" ? {} : { reasoning: this.#o.thinkingLevel ?? "medium" }),
			convertToLlm: (all) => fit(all, this.#o.model),
			getSteeringMessages: async () =>
				signal.aborted || origin !== "owner" ? [] : this.#take(ownersFirst(await this.#store.queued(threadId))),
			beforeToolCall: (call) => this.#beforeToolCall(call),
			finishTurn: (turn) => this.#finishTurn(turn),
			prepareNextTurn: async ({ context }) => {
				if (!this.#loadedChanged) return undefined;
				this.#loadedChanged = false;
				return { context: { ...context, tools: this.#tools() } };
			},
		};
		const onEvent = (event: LoopEvent) => this.#onEvent(event);
		try {
			const update = this.#personaUpdate();
			const prompts: AgentMessage[] = [...(update ? [update] : []), ...(await this.#take(queued))];
			const context: AgentContext = { messages, tools: this.#tools() };
			await this.#approvals.withConfirm(threadId, origin, signal, () =>
				prompts.length > 0
					? runAgentLoop(prompts, context, config, onEvent, signal, this.#o.streamFn)
					: runAgentLoopContinue(context, config, onEvent, signal, this.#o.streamFn),
			);
		} finally {
			await this.#live.end();
		}
		return this.#conclude();
	}

	#catalog(): readonly CatalogTool[] {
		return this.#o.catalog?.() ?? [];
	}

	#tools(): CatalogTool[] {
		return [
			...(this.#o.catalog ? [this.#finder] : []),
			...(this.#o.coreTools?.() ?? []),
			...this.#catalog().filter((t) => this.#loaded.has(t.name)),
		];
	}

	/** The persona at the start of a thread, or an update when it changed since. History is never rewritten. */
	#personaUpdate(): SystemMessage | undefined {
		const current = getCurrentSystemMessage(this.#in.messages as Message[])?.sections?.persona;
		const persona = this.#o.persona();
		if (current === persona) return undefined;
		return { role: "system", content: "", sections: { persona }, timestamp: Date.now() };
	}

	async #take(items: InboxItem[]): Promise<UserMessage[]> {
		const fresh = items.filter((i) => !this.#taken.has(i.id));
		for (const i of fresh) this.#taken.add(i.id);
		return Promise.all(
			fresh.map(async (item) => {
				const notes = item.origin === "owner" ? await this.#newNotes() : "";
				const notices = await this.#store.unseenNotices(this.#in.threadId);
				const brief = item.origin === "owner" ? ((await this.#o.brief?.(this.#in.threadId, item.text)) ?? "") : "";
				const channels = item.origin === "owner" ? "" : (this.#o.channels?.() ?? "");
				const content = received(item, notes, notices, brief, channels);
				const message: UserMessage = { role: "user", content, timestamp: item.created_at.getTime() };
				this.#inboxIds.set(message, item.id);
				return message;
			}),
		);
	}

	/** The notes, unless the conversation has them already as they are now. */
	async #newNotes(): Promise<string> {
		const notes = (await this.#o.notes?.()) ?? "";
		this.#shownNotes ??= this.#in.messages
			.flatMap((m) => (m.role === "user" ? (notesIn(messageText(m)) ?? []) : []))
			.at(-1);
		if (notes === (this.#shownNotes ?? "")) return "";
		this.#shownNotes = notes;
		return notes || "(no notes any more)";
	}

	/** Lets a call through, refuses it, or turns it into a card and ends the run. */
	async #beforeToolCall({ toolCall, args }: BeforeToolCall) {
		const { threadId, origin } = this.#in;
		const tool = this.#tools().find((t) => t.name === toolCall.name);
		if (!tool) return { block: true, reason: "This tool is not available." };
		if (!mayUse(origin, tool))
			return {
				block: true,
				reason: "Background work may not do this. Only when the owner asks for it directly in the chat.",
			};
		if (tool.access !== "write") return undefined;
		let preview: string;
		try {
			preview = await previewCall(tool, args as Record<string, unknown>);
			preview += (await this.#o.warning?.(threadId, tool, args as Record<string, unknown>)) ?? "";
		} catch (error) {
			return {
				block: true,
				reason: error instanceof Refusal ? error.message : "The preview could not be made, so this was blocked.",
			};
		}
		const approval = await this.#store.createApproval({
			thread_id: threadId,
			kind: "write",
			tool_call_id: toolCall.id,
			tool: toolCall.name,
			args: args as Record<string, unknown>,
			preview,
		});
		this.#outbox.approvalChanged(approval);
		this.#gated.add(toolCall.id);
		return { block: true, reason: "Waiting for the owner's approval", terminate: true };
	}

	async #finishTurn({ message, toolResults }: FinishTurn) {
		if (this.#gated.size > 0) return { action: "end" as const };
		if (++this.#turns < this.#limit || toolResults.length === 0 || failed(message)) return undefined;
		const { threadId } = this.#in;
		await this.#store.halt(threadId);
		this.#tooMany = true;
		return { action: "end" as const };
	}

	async #onEvent(event: LoopEvent): Promise<void> {
		if (event.type === "tool_execution_start") {
			const tool = this.#tools().find((t) => t.name === event.toolName);
			if (tool && tool.access !== "write") this.#live.tool(tool.label);
		} else if (event.type === "message_update") {
			const text = messageText(event.message);
			if (text.trim()) this.#live.text(text);
		} else if (event.type === "tool_execution_end") {
			if (this.#gated.has(event.toolCallId)) return;
			log("tool.done", { thread: this.#in.threadId, tool: event.toolName, ok: !event.isError, ms: event.durationMs });
		} else if (event.type === "message_end") await this.#record(event.message);
	}

	/** Saves each message as soon as it is complete, before anything is done with it. */
	async #record(m: AgentMessage): Promise<void> {
		const { threadId } = this.#in;
		if (m.role === "toolResult" && this.#gated.has(m.toolCallId)) return; // the real result comes with the answer
		if (m.role !== "assistant") {
			const inboxId = this.#inboxIds.get(m);
			await this.#outbox.append(threadId, m, inboxId === undefined ? {} : { inboxId });
			return;
		}
		this.#last = m;
		await this.#outbox.append(threadId, m, { deliver: !!this.#home && !failed(m) && messageText(m).trim() !== "" });
		const { origin } = this.#in;
		await this.#o.spent?.(origin === "owner" || origin === "schedule" ? origin : "event", m);
		if (m.stopReason !== "toolUse") await this.#live.end(); // before the answer, so no preview lands below it
		await this.#outbox.deliverPending(threadId);
	}

	async #conclude(): Promise<Length> {
		const last = this.#last;
		if (!last) return "short";
		const { threadId, origin, signal } = this.#in;
		log("run.done", {
			thread: threadId,
			origin,
			stop: last.stopReason,
			turns: this.#turns,
			input: last.usage.input + last.usage.cacheRead + last.usage.cacheWrite,
			cached: last.usage.cacheRead,
		});
		const failing = last.stopReason === "error" || this.#tooMany;
		if (last.stopReason === "error") await this.#store.halt(threadId);
		else if (!failing && (signal.aborted || this.#gated.size > 0)) return "short";
		const isKnown = origin === "schedule" && (await this.#o.ended?.(threadId, !failing));
		if (failing && !isKnown)
			await this.#outbox.say(
				threadId,
				this.#tooMany ? say().engine.tooManySteps(this.#limit) : say().engine.modelFailed,
			);
		if (last.stopReason === "error" || signal.aborted) return "short";
		if (last.stopReason === "length") await this.#outbox.say(threadId, say().engine.tooLong);
		await this.#store.setResumes(threadId, 0);
		const usual =
			origin === "owner" ? (this.#o.compactAtTokens ?? 100_000) : (this.#o.backgroundCompactAtTokens ?? BACKGROUND);
		if (last.usage.totalTokens > compactAt(this.#o.model, usual)) return "long";
		return last.usage.totalTokens > (this.#o.restCompactAtTokens ?? BACKGROUND) ? "rest" : "short";
	}
}
