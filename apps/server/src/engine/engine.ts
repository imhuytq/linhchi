import type { Message } from "@earendil-works/pi-ai";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import type { Channel } from "../plugin.ts";
import type { Approval, Store } from "../store.ts";
import type { CatalogTool, Origin } from "../tools.ts";
import { type ApprovalOptions, Approvals } from "./approvals.ts";
import { compact } from "./compact.ts";
import { type EngineEvent, Outbox } from "./outbox.ts";
import { ownersFirst, Run, type RunInput, type RunOptions } from "./run.ts";
import { failed, toolCalls, toolResult } from "./transcript.ts";

export interface EngineOptions extends RunOptions, ApprovalOptions {
	store: Store;
	channel: Channel;
	/** Where the main conversation is shown, if anywhere. */
	mainHome?: () => Promise<string | null>;
	/** How long after an answer a long conversation is compacted: before the model's provider forgets it, so it costs little. */
	restMs?: number;
	/** Runs at once that the owner did not start. Their own never wait for them, except in the same conversation. */
	maxBackground?: number;
	/** While true, work that the owner did not start waits in the queue. */
	paused?: () => boolean;
}

interface Lane {
	again: boolean;
	/** Covers one step, so a stop also catches work that is about to start. */
	abort: AbortController;
	done: Promise<void>;
}

const MAX_RESUMES = 3;
/** The provider keeps a conversation at hand for 5 minutes. */
const REST = 4 * 60_000;

/**
 * Runs conversations. Each thread has one lane, so its work never overlaps; different threads run side by side.
 *
 * Everything needed to go on is in the database before it is shown or acted on. A write that needs approval ends the run:
 * no process waits for the answer, so a restart in between changes nothing.
 */
export class Engine {
	readonly #o: EngineOptions;
	readonly #store: Store;
	readonly #outbox: Outbox;
	readonly #approvals: Approvals;
	readonly #lanes = new Map<string, Lane>();
	readonly #running = new Set<string>();
	/** Long conversations that are compacted when nothing happens for a while. */
	readonly #resting = new Map<string, NodeJS.Timeout>();
	readonly #rested = new Set<string>();
	#background = 0;
	#freed: (() => void)[] = [];
	#closing = false;

	constructor(options: EngineOptions) {
		this.#o = options;
		this.#store = options.store;
		this.#outbox = new Outbox(options.store, options.channel, options.mainHome);
		this.#approvals = new Approvals(options.store, this.#outbox, () => this.#allTools(), options);
	}

	/** Calls `listener` on every change; returns a function that ends it. */
	subscribe(listener: (event: EngineEvent) => void): () => void {
		return this.#outbox.subscribe(listener);
	}

	/** Whether an answer is being worked on. False while a card waits for the owner. */
	running(threadId: string): boolean {
		return this.#running.has(threadId);
	}

	/** The conversation shown at `home`. */
	threadAt(home: string): Promise<string> {
		return this.#store.threadAt(home);
	}

	/** `sourceKey`: the sender's own id for the message; a repeated one is dropped. */
	async receive(threadId: string, sourceKey: string, text: string, origin: Origin = "owner"): Promise<void> {
		if (!(await this.#store.enqueue(threadId, sourceKey, text, origin))) return;
		// Writing instead of answering a question means no, as with an approval card.
		if (origin === "owner") this.#approvals.cancelQuestions(threadId);
		this.kick(threadId);
	}

	/** Shows text that no model wrote. The model learns of it with the next message. */
	async notify(threadId: string, text: string): Promise<void> {
		await this.#outbox.addNotice(threadId, text);
		this.kick(threadId);
	}

	/** Records the owner's answer to an approval card. */
	async decide(approvalId: string, approve: boolean): Promise<"ok" | "expired" | "closed"> {
		const { outcome, wake } = await this.#approvals.decide(approvalId, approve);
		if (wake) this.kick(wake);
		return outcome;
	}

	/** Until when an answer to an approval card counts. */
	expires(approval: Approval): Date {
		return this.#approvals.expires(approval);
	}

	/** Aborts the current run and drops everything queued or awaiting approval in the thread. */
	async stop(threadId: string): Promise<void> {
		await this.#store.cancelAll(threadId);
		this.#lanes.get(threadId)?.abort.abort();
		this.kick(threadId);
	}

	/** Forgets the conversation (the rows stay) and starts an empty one. */
	async reset(threadId: string): Promise<void> {
		await this.stop(threadId);
		await this.idle(threadId);
		await this.#store.newEpoch(threadId, []);
	}

	/** Picks up what a previous process left unfinished. */
	async recover(): Promise<void> {
		await this.#approvals.closeLeftovers();
		for (const { id, interrupted, resumes } of await this.#store.unfinishedThreads()) {
			// It is not even tried now, so this counts for nothing.
			if (this.#paused && !(await this.#isForOwner(id))) continue;
			if (interrupted) await this.#store.setResumes(id, resumes + 1);
			if (interrupted && resumes >= MAX_RESUMES) {
				await this.#store.setResumes(id, 0);
				await this.#store.cancelAll(id);
				log("thread.gave_up", { thread: id });
				await this.#outbox.say(id, say().engine.gaveUp);
			}
			this.kick(id);
		}
	}

	/** Goes on with what is waiting: answers and cards that could not be sent, messages behind an old card. */
	async sweep(): Promise<void> {
		for (const id of await this.#store.waitingThreads()) this.kick(id);
	}

	/** Goes on with what waited while everything was paused. */
	async resume(): Promise<void> {
		for (const { id } of await this.#store.unfinishedThreads()) this.kick(id);
	}

	/** Whether the owner waits for something in a conversation. */
	async #isForOwner(threadId: string): Promise<boolean> {
		if ((await this.#store.lastOrigin(threadId)) === "owner") return true;
		return (await this.#store.queued(threadId)).some((i) => i.origin === "owner");
	}

	get #paused(): boolean {
		return this.#o.paused?.() ?? false;
	}

	kick(threadId: string): void {
		const running = this.#lanes.get(threadId);
		if (running) {
			running.again = true;
			return;
		}
		if (this.#closing) return;
		const lane: Lane = { again: false, abort: new AbortController(), done: Promise.resolve() };
		this.#lanes.set(threadId, lane);
		lane.done = this.#drive(threadId, lane);
	}

	async idle(threadId?: string): Promise<void> {
		while (threadId ? this.#lanes.has(threadId) : this.#lanes.size > 0) {
			await Promise.all([...this.#lanes].filter(([id]) => !threadId || id === threadId).map(([, l]) => l.done));
		}
	}

	/** Lets current runs finish for up to `graceMs`. What is cut off is resumed by recover(). */
	async close(graceMs: number): Promise<void> {
		this.#closing = true;
		for (const timer of this.#resting.values()) clearTimeout(timer);
		for (const go of this.#freed.splice(0)) go();
		const timeout = new Promise((resolve) => setTimeout(resolve, graceMs).unref());
		await Promise.race([this.idle(), timeout]);
	}

	#allTools(): CatalogTool[] {
		return [...(this.#o.coreTools?.() ?? []), ...(this.#o.catalog?.() ?? [])];
	}

	async #drive(threadId: string, lane: Lane): Promise<void> {
		try {
			do {
				lane.again = false;
				while (await this.#step(threadId, lane)) {}
			} while (lane.again && !this.#closing);
		} catch (error) {
			log("thread.failed", { thread: threadId, error: errorKind(error) });
			await this.#outbox.say(threadId, say().engine.broken);
		} finally {
			// No await between the last check above and here, so a kick cannot fall in between.
			this.#lanes.delete(threadId);
			if (lane.again && !this.#closing) this.kick(threadId);
		}
	}

	/** Does the next piece of work. False when the thread has nothing to do until a message or an answer arrives. */
	async #step(threadId: string, lane: Lane): Promise<boolean> {
		lane.abort = new AbortController();
		const { signal } = lane.abort;
		await this.#outbox.deliverPending(threadId);
		if (await this.#approvals.process(threadId, signal)) {
			this.#awake(threadId);
			return false;
		}

		await this.#closeOrphans(threadId);
		const thread = await this.#store.thread(threadId);
		const messages = await this.#store.context(threadId);
		const last = messages.at(-1);
		const unanswered = !thread?.halted && (last?.role === "user" || last?.role === "toolResult");
		// Messages of different origins are never answered together: that would mix what each may do. Work in progress
		// is finished first, with the rights it started with.
		const all = await this.#store.queued(threadId);
		const waiting = this.#paused ? all.filter((i) => i.origin === "owner") : all;
		const origin = unanswered || !waiting[0] ? await this.#store.lastOrigin(threadId) : waiting[0].origin;
		const queued = origin === "owner" ? ownersFirst(waiting) : unanswered ? [] : waiting.slice(0, 1);
		if (queued.length === 0 && !unanswered) {
			if (this.#rested.delete(threadId))
				await compact(this.#o, this.#store, threadId, signal).catch((error) =>
					log("compact.failed", { thread: threadId, error: errorKind(error) }),
				);
			return false;
		}
		// Except when the owner waits behind it.
		if (this.#paused && origin !== "owner" && waiting.length === 0) return false;
		this.#awake(threadId);
		const input: RunInput = { threadId, messages, queued, origin, signal };
		if (origin === "owner") await this.#run(input);
		else
			await this.#inBackground(signal, async () => {
				// Paused while it waited for its place: the next step leaves it in the queue.
				if (!this.#paused || all.some((i) => i.origin === "owner")) await this.#run(input);
			});
		return !this.#closing;
	}

	async #run(input: RunInput): Promise<void> {
		const { threadId, signal } = input;
		this.#running.add(threadId);
		this.#outbox.running(threadId, true);
		try {
			const length = await new Run(this.#o, this.#store, this.#outbox, this.#approvals, input).start();
			if (length === "long") await compact(this.#o, this.#store, threadId, signal);
			else if (length === "rest") this.#rest(threadId);
		} finally {
			this.#running.delete(threadId);
			this.#outbox.running(threadId, false);
		}
	}

	#rest(threadId: string): void {
		const timer = setTimeout(() => {
			this.#resting.delete(threadId);
			this.#rested.add(threadId);
			this.kick(threadId);
		}, this.#o.restMs ?? REST);
		this.#resting.set(threadId, timer.unref());
	}

	#awake(threadId: string): void {
		clearTimeout(this.#resting.get(threadId));
		this.#resting.delete(threadId);
		this.#rested.delete(threadId);
	}

	/** Waits for a free place. */
	async #inBackground(signal: AbortSignal, work: () => Promise<void>): Promise<void> {
		while (this.#background >= (this.#o.maxBackground ?? 3) && !this.#closing)
			await new Promise<void>((resolve) => this.#freed.push(resolve));
		this.#background++;
		try {
			// Stopped while it waited: nothing was taken from the queue yet, so the next step starts it again.
			if (!this.#closing && !signal.aborted) await work();
		} finally {
			this.#background--;
			this.#freed.shift()?.();
		}
	}

	/** A crash can leave tool calls without results, which the API rejects. Only a known read may simply be repeated. */
	async #closeOrphans(threadId: string): Promise<void> {
		const messages = (await this.#store.context(threadId)) as Message[];
		const answered = new Set(messages.flatMap((m) => (m.role === "toolResult" ? [m.toolCallId] : [])));
		const calls = messages.flatMap((m) => (m.role === "assistant" && !failed(m) ? toolCalls(m) : []));
		for (const call of calls) {
			if (answered.has(call.id)) continue;
			const read = call.name === "find_tools" || this.#allTools().find((t) => t.name === call.name)?.access === "read";
			const text = read
				? "Interrupted by a restart of the system; there is no result. Call it again if you still need it."
				: "Interrupted by a restart of the system; it is not clear whether it was done. Check with a reading tool first; do not do it again by yourself.";
			await this.#outbox.append(threadId, toolResult(call, text));
		}
	}
}
