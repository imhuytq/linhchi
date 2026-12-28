import { randomUUID } from "node:crypto";
import { runToolCall } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { say } from "../i18n/say.ts";
import { log } from "../log.ts";
import type { Approval, Store } from "../store.ts";
import { type CatalogTool, callContext, type Origin } from "../tools.ts";
import type { Outbox } from "./outbox.ts";
import { toolCalls, toolResult } from "./transcript.ts";

export interface ApprovalOptions {
	approvalTtlMs?: number;
	/** How long a service waits for an answer in the middle of a call. */
	confirmMs?: number;
	now?: () => Date;
	paused?: () => boolean;
}

type ConfirmState = "approved" | "denied" | "cancelled";
interface Waiter {
	threadId: string;
	answer(state: ConfirmState): void;
}

/** How long other work waits for the answer to a card. */
const PATIENCE_MS = 15 * 60_000;

/**
 * Cards that wait for the owner. A write is only a row in the database until they answer, so a restart in between changes nothing.
 * A question from a service (confirm) belongs to a call that is still open, and dies with the process.
 */
export class Approvals {
	readonly #store: Store;
	readonly #outbox: Outbox;
	readonly #tools: () => CatalogTool[];
	readonly #o: ApprovalOptions;
	/** Questions of services whose calls are open in this process, by approval id. */
	readonly #waiters = new Map<string, Waiter>();

	constructor(store: Store, outbox: Outbox, tools: () => CatalogTool[], options: ApprovalOptions) {
		this.#store = store;
		this.#outbox = outbox;
		this.#tools = tools;
		this.#o = options;
	}

	#age(since: Date): number {
		return (this.#o.now?.() ?? new Date()).getTime() - since.getTime();
	}

	#patience({ kind }: Approval): number {
		return kind === "confirm" ? (this.#o.confirmMs ?? 240_000) : (this.#o.approvalTtlMs ?? 24 * 3600_000);
	}

	/** Until when an answer counts. */
	expires(a: Approval): Date {
		return new Date(a.created_at.getTime() + this.#patience(a));
	}

	/** Records the owner's answer. `wake` is the thread that can now go on. */
	async decide(approvalId: string, approve: boolean): Promise<{ outcome: "ok" | "expired" | "closed"; wake?: string }> {
		const approval = await this.#store.approval(approvalId);
		if (approval?.state !== "pending") return { outcome: "closed" };
		if (approval.kind === "confirm") {
			const waiter = this.#waiters.get(approvalId);
			waiter?.answer(approve ? "approved" : "denied");
			return { outcome: waiter ? "ok" : "closed" };
		}
		const expired = this.#age(approval.created_at) > this.#patience(approval);
		const answer = approve ? "approved" : "denied";
		const moved = await this.#store.transition(approvalId, "pending", expired ? "cancelled" : answer);
		if (!moved) return { outcome: "closed" };
		return { outcome: expired ? "expired" : "ok", wake: moved.thread_id };
	}

	/** Answers no to the questions open in a thread. */
	cancelQuestions(threadId: string): void {
		for (const waiter of this.#waiters.values()) if (waiter.threadId === threadId) waiter.answer("cancelled");
	}

	/** Closes the questions of a process that is gone. */
	async closeLeftovers(): Promise<void> {
		for (const a of await this.#store.openConfirms()) {
			if (await this.#store.closeConfirm(a.id, "cancelled")) await this.#outbox.closeCard(a, say().approvals.restarted);
		}
	}

	/** Runs `work` so that services can ask. Only work that the owner started may: nobody is expected to be there for the rest. */
	withConfirm<T>(threadId: string, origin: Origin, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
		const confirm = async (tool: string, question: string) =>
			origin === "owner" && this.#confirm(threadId, tool, question, signal);
		return callContext.run({ thread: threadId, confirm }, work);
	}

	async #confirm(threadId: string, tool: string, question: string, signal: AbortSignal): Promise<boolean> {
		const approval = await this.#store.createApproval({
			thread_id: threadId,
			kind: "confirm",
			tool_call_id: `confirm-${randomUUID()}`,
			tool,
			args: {},
			preview: question,
		});
		this.#outbox.approvalChanged(approval);
		const timeout = AbortSignal.any([signal, AbortSignal.timeout(this.#patience(approval))]);
		const answered = new Promise<ConfirmState>((answer) => {
			this.#waiters.set(approval.id, { threadId, answer });
			if (timeout.aborted) answer("cancelled");
			timeout.addEventListener("abort", () => answer("cancelled"), { once: true });
		});
		const home = await this.#outbox.home(threadId);
		// A card that could not be shown can never be answered.
		if (home && !(await this.#outbox.showCard(home, approval))) this.#waiters.get(approval.id)?.answer("cancelled");
		else await this.#outbox.copyCard(home, approval);
		const state = await answered;
		this.#waiters.delete(approval.id);
		await this.#store.closeConfirm(approval.id, state);
		const outcome = say().approvals[state];
		await this.#outbox.closeCard(approval, outcome);
		log("confirm.done", { thread: threadId, tool, state });
		return state === "approved";
	}

	/** Carries out what the owner decided and shows new cards. True while at least one still waits for an answer. */
	async process(threadId: string, signal: AbortSignal): Promise<boolean> {
		const open = await this.#store.openApprovals(threadId);
		for (const a of open) if (a.state !== "pending") await this.#finish(a, signal);
		const pending = open.filter((a) => a.state === "pending");
		if (pending.length === 0) return false;

		// Other work waits a while for the answer, but a forgotten card must not hold up bank notifications for long.
		const queued = await this.#store.queued(threadId);
		const owner = queued.some((i) => i.origin === "owner");
		// While everything is paused, nothing else could go on anyway.
		if (owner || (!this.#o.paused?.() && queued.some((i) => this.#age(i.created_at) > PATIENCE_MS))) {
			for (const a of pending) await this.#withdraw(a, owner);
			// One of them may have been answered in the meantime.
			return this.process(threadId, signal);
		}
		const home = await this.#outbox.home(threadId);
		for (const a of pending) {
			if (home && !a.card_ref) await this.#outbox.showCard(home, a);
			await this.#outbox.copyCard(home, a);
		}
		return true;
	}

	async #finish(a: Approval, signal: AbortSignal): Promise<void> {
		const words = say().approvals;
		const tell = (text: string) => toolResult({ id: a.tool_call_id, name: a.tool }, text);
		if (a.state === "approved") await this.#execute(a, signal);
		else if (a.state === "denied")
			await this.#settle(
				a,
				"denied",
				tell("The owner declined. Do not try again unless they ask for it."),
				words.denied,
			);
		else if (a.state === "cancelled")
			await this.#settle(a, "cancelled", tell("The approval was cancelled; nothing was done."), words.cancelled);
		else if (a.state === "executing")
			// The process died after starting it. Running it again could send twice.
			await this.#settle(
				a,
				"failed",
				tell(
					"It is not clear whether this was done, because the system restarted in between. Check with a reading tool and tell the owner; do not do it again by yourself.",
				),
				words.unknown,
			);
	}

	/** Cancels a card that nobody answered. */
	async #withdraw(a: Approval, newMessage: boolean): Promise<void> {
		const moved = await this.#store.transition(a.id, "pending", "cancelled");
		if (!moved) return;
		const [reason, outcome] = newMessage
			? [
					"The owner sent a new message instead of approving, so this was cancelled and not done. Follow the new message.",
					say().approvals.newMessage,
				]
			: ["This waited too long for approval, so it was cancelled and not done.", say().approvals.tooLong];
		await this.#settle(moved, "cancelled", toolResult({ id: a.tool_call_id, name: a.tool }, reason), outcome);
	}

	async #settle(a: Approval, state: Approval["state"], result: ToolResultMessage, outcome: string): Promise<void> {
		await this.#outbox.settle(a, state, result);
		await this.#outbox.closeCard(a, outcome);
	}

	async #execute(approval: Approval, signal: AbortSignal): Promise<void> {
		const context = await this.#store.context(approval.thread_id);
		const assistantMessage = context.findLast(
			(m): m is AssistantMessage => m.role === "assistant" && toolCalls(m).some((c) => c.id === approval.tool_call_id),
		);
		const tool = this.#tools().find((t) => t.name === approval.tool);
		const call = { id: approval.tool_call_id, name: approval.tool };
		if (!assistantMessage || !tool) {
			const result = toolResult(call, "This service is not connected, so nothing was done.");
			await this.#settle(approval, "failed", result, say().approvals.disconnected);
			return;
		}
		if (!(await this.#store.transition(approval.id, "approved", "executing"))) return;
		// The stored arguments are the ones shown on the card.
		const outcome = await this.withConfirm(approval.thread_id, "owner", signal, () =>
			runToolCall(
				{ type: "toolCall", ...call, arguments: approval.args as ToolCall["arguments"] },
				{ tools: [tool], assistantMessage, context: { messages: context, tools: [tool] }, signal },
			),
		);
		log("tool.approved", { thread: approval.thread_id, tool: tool.name, ok: !outcome.isError, ms: outcome.durationMs });
		const result = { ...toolResult(call, "", outcome.isError), content: outcome.result.content };
		if (outcome.isError) await this.#settle(approval, "failed", result, say().approvals.failed);
		else await this.#settle(approval, "done", result, say().approvals.done);
	}
}
