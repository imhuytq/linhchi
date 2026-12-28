import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { ServerEvent } from "@linhchi/api";
import { Copies } from "../copies.ts";
import { errorKind, log } from "../log.ts";
import type { Channel } from "../plugin.ts";
import type { Approval, Store } from "../store.ts";
import { messageText } from "./transcript.ts";

/** Something changed in a conversation. Carries no content except the text being written; readers fetch the rest. */
export type EngineEvent = Extract<ServerEvent, { thread: string }>;

/** Shows what a run is doing until end(). */
export interface Progress {
	text(text: string): void;
	tool(label: string): void;
	end(): Promise<void>;
}

/**
 * Everything others see of a conversation: answers and cards at its home, and events for whoever follows along.
 * Showing something is best effort: a failing channel must not lose or repeat work.
 */
export class Outbox {
	readonly #store: Store;
	readonly #channel: Channel;
	readonly #main: () => Promise<string | null>;
	readonly #copies: Copies;
	readonly #listeners = new Set<(event: EngineEvent) => void>();

	/** `main`: where the main conversation is shown, which gets a copy of every card. */
	constructor(store: Store, channel: Channel, main: () => Promise<string | null> = async () => null) {
		this.#store = store;
		this.#channel = channel;
		this.#main = main;
		this.#copies = new Copies(store.db);
	}

	/** Calls `listener` on every change; returns a function that ends it. */
	subscribe(listener: (event: EngineEvent) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	#emit(event: EngineEvent): void {
		for (const listener of this.#listeners) listener(event);
	}

	async #show<T>(work: () => Promise<T>): Promise<T | undefined> {
		try {
			return await work();
		} catch (error) {
			log("channel.failed", { error: errorKind(error) });
			return undefined;
		}
	}

	async home(threadId: string): Promise<string | null | undefined> {
		return (await this.#store.thread(threadId))?.home;
	}

	/** Adds a message to the conversation. `deliver`: also show it at the home. */
	async append(
		threadId: string,
		message: AgentMessage,
		options?: { inboxId?: number; deliver?: boolean },
	): Promise<void> {
		this.#emit({ type: "message", thread: threadId, id: await this.#store.append(threadId, message, options) });
	}

	async addNotice(threadId: string, text: string): Promise<void> {
		this.#emit({ type: "message", thread: threadId, id: await this.#store.addNotice(threadId, text) });
	}

	/** Tells wherever the conversation is shown why work in it stopped. Must not reject: something went wrong already. */
	async say(threadId: string, text: string): Promise<void> {
		try {
			// Trying again without getting any further is no news.
			if (text === (await this.#store.lastNotice(threadId))) return;
			await this.addNotice(threadId, text);
			await this.deliverPending(threadId);
		} catch (error) {
			log("notice.failed", { thread: threadId, error: errorKind(error) });
		}
	}

	async deliverPending(threadId: string): Promise<void> {
		const waiting = await this.#store.undelivered(threadId);
		const home = waiting.length > 0 && (await this.home(threadId));
		if (!home) return;
		for (const m of waiting) {
			const sent = await this.#show(async () => {
				await this.#channel.deliver(home, messageText(m.payload));
				return true;
			});
			if (!sent) return; // keep the order; the next step tries again
			await this.#store.markDelivered(m.id);
		}
	}

	live(threadId: string, home: string | null | undefined): Progress {
		const preview = home ? this.#channel.live(home) : undefined;
		const update = (text: string, tool: boolean) => {
			preview?.update(text);
			this.#emit({ type: "live", thread: threadId, text, tool });
		};
		return {
			text: (text) => update(text, false),
			tool: (label) => update(`⏳ ${label}`, true),
			end: async () => {
				await preview?.end();
				this.#emit({ type: "live", thread: threadId, text: null });
			},
		};
	}

	/** Records the result of a call that waited for approval; closes the approval with it. */
	async settle(a: Approval, state: Approval["state"], result: ToolResultMessage): Promise<void> {
		const id = await this.#store.settle(a, state, result);
		if (id !== undefined) this.#emit({ type: "message", thread: a.thread_id, id });
	}

	running(threadId: string, running: boolean): void {
		this.#emit({ type: "run", thread: threadId, running });
	}

	approvalChanged(a: Approval): void {
		this.#emit({ type: "approval", thread: a.thread_id, id: a.id });
	}

	/** False when the card could not be shown. */
	async showCard(home: string, a: Approval): Promise<boolean> {
		const ref = await this.#show(() => this.#channel.askApproval(home, a));
		if (!ref) return false;
		a.card_ref = ref;
		await this.#store.setCardRef(a.id, ref);
		return true;
	}

	/** Shows it in the main conversation too, unless that is where it is from. */
	async copyCard(home: string | null | undefined, a: Approval): Promise<void> {
		const key = `approval:${a.id}`;
		const main = await this.#main();
		if (!main || main === home || this.#copies.get(key)) return;
		const ref = await this.#show(() => this.#channel.askApproval(main, a));
		if (ref) this.#copies.set(key, { home: main, ref });
	}

	async closeCard(a: Approval, outcome: string): Promise<void> {
		this.approvalChanged(a);
		await this.#show(async () => {
			const home = a.card_ref && (await this.home(a.thread_id));
			if (home) await this.#channel.closeApproval(home, a, outcome);
		});
		const copy = this.#copies.take(`approval:${a.id}`);
		if (copy) await this.#show(() => this.#channel.closeApproval(copy.home, { ...a, card_ref: copy.ref }, outcome));
	}
}
