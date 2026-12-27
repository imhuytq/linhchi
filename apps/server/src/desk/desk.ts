import type { DeskButton, DeskInfo, TopicDetail } from "@linhchi/api";
import type { AccountStore } from "../accounts/account-store.ts";
import type { CodeHosts } from "../accounts/code-hosts.ts";
import type { Classify } from "../engine/ask.ts";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import type { Search } from "../memory/search.ts";
import type { Board, Heard, Inbox } from "../plugin.ts";
import { pullsOf } from "../refs.ts";
import type { Store } from "../store.ts";
import { when } from "../time.ts";
import { type CatalogTool, textResult } from "../tools.ts";
import { Cards, waited } from "./cards.ts";
import type { DeskStore, Item, Topic } from "./desk-store.ts";
import { habitCard, habitTool, learn } from "./habits.ts";
import { Intake } from "./intake.ts";
import { choices, overview, topicDetail } from "./overview.ts";
import { Reminders } from "./reminders.ts";
import { askAgain, askBots, Replies } from "./replies.ts";
import type { RequestKind } from "./triage.ts";
import { isWorkTime, workTime } from "./worktime.ts";

const MINUTE = 60_000;
const LEARNED = "habits_learned";
/** What a button carries: kind, action, number, and for some where to. */
export const BUTTON = /^(item|draft|habit):([a-z]+):(\d{1,9})(?::(\d{1,9}|new))?$/;

export interface DeskOptions {
	search: Search;
	store: Store;
	desk: DeskStore;
	accounts: Pick<AccountStore, "state" | "setState">;
	board: Board & { readonly hasBoard: boolean };
	/** The inbox of an account that is open. */
	inbox(account: string): Inbox | undefined;
	/** The open accounts whose inboxes are followed. */
	followed(): Promise<string[]>;
	/** Without a host for it, a review is only known to be done from what people write. */
	code: Pick<CodeHosts, "for">;
	classify: Classify;
	notify(text: string): Promise<void>;
}

/**
 * Follows what people write to the owner: files what is new under the piece of work it belongs to, keeps a card for every
 * request that waits for them, and reminds them until it is settled. Work is one, wherever people write about it, so all
 * inboxes share the same topics.
 *
 * A model without tools reads the messages and only labels them. Code decides where things go, takes links and names
 * from the messages themselves, and does all reminding.
 */
export class Desk {
	readonly #o: DeskOptions;
	readonly #desk: DeskStore;
	readonly #timers = new Map<string, NodeJS.Timeout>();
	readonly #listeners = new Set<() => void>();
	#busy: Promise<void> | undefined;
	readonly #intake: Intake;
	readonly #cards: Cards;
	readonly #reminders: Reminders;
	readonly #replies: Replies;

	constructor(options: DeskOptions) {
		this.#o = options;
		this.#desk = options.desk;
		this.#cards = new Cards(options);
		this.#intake = new Intake({ ...options, changed: (item, card) => this.#cards.refresh(item, card) });
		this.#replies = new Replies({
			...options,
			post: async (topic, card, silent) =>
				this.#cards.post(
					(topic !== null && (await this.#desk.topic(topic))) || (await this.#desk.fixedTopic("question")),
					card,
					silent,
				),
			edit: (home, ref, card) => this.#cards.edit(home, ref, card),
			changed: (item) => this.#cards.refresh(item),
		});
		this.#reminders = new Reminders({ ...options, cards: this.#cards, replies: this.#replies });
	}

	/** Calls `listener` when requests, topics or drafts may have changed; returns a function that ends it. */
	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	async #telling<T>(work: () => Promise<T>): Promise<T> {
		try {
			return await work();
		} finally {
			for (const listener of this.#listeners) listener();
		}
	}

	/** Starts a round unless one is still going. */
	kick(): void {
		this.#busy ??= this.tick()
			.catch((error) => log("desk.failed", { stage: "start", error: errorKind(error) }))
			.finally(() => (this.#busy = undefined));
	}

	async idle(): Promise<void> {
		await this.#busy;
	}

	/** No more rounds by itself. */
	stop(): void {
		for (const timer of this.#timers.values()) clearTimeout(timer);
		this.#timers.clear();
	}

	/** A message that an inbox told about. Must not reject: what goes wrong here is found by the next search. */
	async hear(account: string, message: Heard, now = new Date()): Promise<void> {
		try {
			const due = await this.#intake.hear(account, message, now);
			if (!due) return;
			clearTimeout(this.#timers.get(due.key));
			// A little more, as the service's clock and this one differ.
			this.#timers.set(
				due.key,
				setTimeout(() => void this.#readSoon(due.key), due.quiet + 1000),
			);
		} catch (error) {
			log("desk.hear_failed", { error: errorKind(error) });
		}
	}

	/** Reads what is due, after the round that may be going on. */
	async #readSoon(key: string): Promise<void> {
		this.#timers.delete(key);
		while (this.#busy) await this.#busy;
		const now = new Date();
		this.#busy = this.#round([
			["read", async () => this.#intake.readNew(await this.#o.followed(), now)],
			["show", () => this.#cards.show(now)],
		]).finally(() => (this.#busy = undefined));
	}

	async tick(now = new Date()): Promise<void> {
		const followed = await this.#o.followed();
		if (followed.length === 0) return;
		await this.#round([
			...followed.map((id): [string, () => Promise<unknown>] => [
				`discover ${id}`,
				() => this.#intake.discover(id, now),
			]),
			["read", () => this.#intake.readNew(followed, now)],
			["show", () => this.#cards.show(now)],
			["recheck", () => this.#reminders.recheck(now)],
			["replies", () => this.#replies.tick(now)],
			["habits", () => this.#learn(now)],
			["remind", () => this.#reminders.remind(now)],
		]);
	}

	/** Each stage works on what the database holds, so one that fails does not hold up the others. */
	#round(stages: [string, () => Promise<unknown>][]): Promise<void> {
		return this.#telling(async () => {
			for (const [stage, work] of stages) {
				try {
					await work();
				} catch (error) {
					log("desk.failed", { stage, error: errorKind(error) });
				}
			}
		});
	}

	/** Any button on the board, by its data. */
	button(data: string, now = new Date()): Promise<string> {
		const [, kind, action, id, to] = BUTTON.exec(data) ?? [];
		if (!kind || !action || !id) return Promise.resolve(say().desk.unknownButton);
		if (kind === "item") return this.press(action, Number(id), to, now);
		if (kind === "draft") return this.#telling(() => this.#replies.press(action, Number(id), now));
		return this.#telling(() => this.#answerHabit(action, Number(id)));
	}

	/** Sends a message written for the owner, as they see and may have changed it. */
	sendDraft(id: number, text: string, now = new Date()): Promise<string> {
		return this.#telling(() => this.#replies.press("send", id, now, text));
	}

	async #answerHabit(action: string, id: number): Promise<string> {
		const old = await this.#desk.habit(id);
		if (old?.state !== "proposed") return say().desk.answered;
		const habit = await this.#desk.setHabit(id, { ...old, state: action === "yes" ? "active" : "off" });
		if (habit) await this.#cards.edit(habit.card_home, habit.card_ref, habitCard(habit));
		return action === "yes" ? say().desk.habitYes : say().desk.habitNo;
	}

	/** A button on a card, or the same asked for in chat. Returns what to tell the owner. */
	press(action: string, id: number, to?: string, now = new Date()): Promise<string> {
		return this.#telling(() => this.#press(action, id, to, now));
	}

	async #press(action: string, id: number, to: string | undefined, now: Date): Promise<string> {
		const words = say().desk;
		const item = await this.#desk.item(id);
		if (item?.state !== "open") return words.handled;
		if (action === "done" || action === "drop") {
			const closed = await this.#desk.closeItem(
				id,
				action === "done" ? "done" : "dropped",
				action === "done" ? words.youDone : words.youDropped,
			);
			if (closed) await this.#cards.refresh(closed);
			if (closed && action === "drop") await this.#corrected(item, words.youDropped);
			return action === "done" ? words.done : words.dropped;
		}
		if (action === "bots" || action === "again") {
			const ref = pullsOf(item.refs)[Number(to ?? 0)];
			if (!ref) return words.noPull;
			return this.#replies.askBots(item, ref, action === "again" ? askAgain() : askBots(), now);
		}
		if (action === "approved" || action === "ask") {
			if (action === "ask" && !item.ask_back) return words.noQuestion;
			await this.#replies.draft(
				item,
				action === "ask" ? item.ask_back : "approved",
				action === "ask" ? "them" : "done",
				now,
			);
			return words.drafted;
		}
		if (action === "wrong") {
			const forgotten = await this.#desk.forgetObject(id);
			if (forgotten) await this.#cards.refresh(forgotten);
			await this.#corrected(item, words.wrongReason(item.basis));
			return words.wrong;
		}
		if (action === "later") {
			const next = workTime(new Date(now.getTime() + 120 * MINUTE));
			await this.#desk.setReminder(id, next, Math.min(item.reminders, 1));
			return words.later(when(next));
		}
		if (action === "move" || action === "back") {
			const card = await this.#cards.card(item);
			await this.#cards.refresh(item, action === "back" ? card : { ...card, buttons: await this.#cards.choices(item) });
			return "";
		}
		if (action !== "to" || !to) return words.unknownButton;
		const topic =
			to === "new" ? await this.#desk.createTopic(item.title, item.summary) : await this.#desk.topic(Number(to));
		if (!topic || topic.closed) return words.noTopic;
		const moved = await this.#desk.moveItem(id, topic.id);
		if (!moved) return words.handled;
		await this.#desk.bind(item.refs, item.place_key, topic.fixed ? null : topic.id);
		await this.#desk.touchTopic(topic.id, "");
		await this.#cards.refresh(item, {
			text: words.movedCard(item.summary, topic.title),
			links: await this.#cards.links(item),
		});
		await this.#cards.show(now);
		const from = item.topic_id === null ? "" : ((await this.#desk.topic(item.topic_id))?.title ?? "");
		await this.#corrected(item, words.movedReason(from, topic.title));
		return words.moved(topic.title);
	}

	async #corrected(item: Item, what: string): Promise<void> {
		await this.#desk.addCorrection(
			`[${say().topics[item.kind as RequestKind]}] ${item.asked_by}: ${item.summary} → ${what}`,
		);
	}

	/** Once a working day: asks the owner about habits that show in the corrections. */
	async #learn(now: Date): Promise<void> {
		if (!isWorkTime(now)) return;
		const last = await this.#o.store.setting<string>(LEARNED);
		if (!last || now.getTime() - Date.parse(last) > 20 * 60 * MINUTE) {
			await this.#o.store.setSetting(LEARNED, now.toISOString());
			const found = await learn(this.#desk, this.#o.classify);
			if (found > 0) log("habits.proposed", { found });
		}
		for (const habit of await this.#desk.habits()) {
			if (habit.state !== "proposed" || habit.card_ref) continue;
			const shown = await this.#cards.post(await this.#desk.fixedTopic("habits"), habitCard(habit), true);
			if (shown) await this.#desk.setHabitCard(habit.id, shown.home, shown.ref);
		}
	}

	// For a screen

	async overview(): Promise<DeskInfo> {
		return { on: (await this.#o.followed()).length > 0, ...(await overview(this.#desk, this.#cards)) };
	}

	/** Where a request could go instead. */
	choices(id: number): Promise<DeskButton[]> {
		return choices(this.#desk, this.#cards, id);
	}

	topic(id: number): Promise<TopicDetail | undefined> {
		return topicDetail(this.#desk, id, (home) => this.#o.store.threadAt(home));
	}

	// For conversations with the owner

	/** What is going on in the topic a conversation belongs to, for the model; "" elsewhere. */
	async brief(threadId: string, now = new Date()): Promise<string> {
		const topic = await this.#topicOf(threadId);
		if (!topic) return "";
		const open = await this.#desk.openRequests(topic.id);
		const recent = await this.#desk.recent(topic.id, 8);
		const drafts = (await Promise.all(open.map((i) => this.#desk.shownDrafts(i.id)))).flat();
		const where = (i: Item) => `account=${i.account} channel_id=${i.channel} thread_ts=${i.thread_ts ?? i.message_ts}`;
		const describe = (i: Item) =>
			`${i.asked_by}, ${i.place_label}, ${when(i.created_at)}: ${i.summary} | ${where(i)} ${i.refs.join(" ")}`;
		return [
			`Topic: ${topic.title}. ${topic.about}`,
			"Waiting for the owner:",
			...(open.length > 0
				? open
						.slice(-20)
						.map(
							(i) =>
								`R${i.id} (for ${waited(i.created_at, now)}) ${describe(i)}\nExact text: ${i.excerpt}${i.detail ? `\n${i.detail}` : ""}`,
						)
				: ["(none)"]),
			...drafts.map((d) => `A message written for R${d.item_id}, which the owner has not sent: ${d.text}`),
			...(recent.length > 0 ? ["Lately:", ...recent.reverse().map((i) => `- ${describe(i)} (${i.outcome})`)] : []),
		].join("\n");
	}

	async #topicOf(threadId: string): Promise<Topic | undefined> {
		const home = (await this.#o.store.thread(threadId))?.home;
		return home ? this.#desk.topicAt(home) : undefined;
	}

	/** Which request a card shows, when the owner replies to that card. */
	async requestAt(home: string, ref: string): Promise<number | undefined> {
		const item = await this.#desk.itemAt(home, ref);
		if (!item) return (await this.#desk.draftAt(home, ref))?.item_id;
		return item.kind === "note" ? undefined : item.id;
	}

	/** A line for the approval card when a message goes somewhere this topic has nothing to do with. */
	async warning(threadId: string, tool: CatalogTool, args: Record<string, unknown>): Promise<string> {
		const channel = tool.account && this.#o.inbox(tool.account)?.destination?.(tool.name, args);
		if (!channel) return "";
		const topic = await this.#topicOf(threadId);
		if (!topic || (await this.#desk.cameFrom(topic.id, tool.account!, channel))) return "";
		return say().desk.elsewhere(topic.title);
	}

	/** Where a request came from. */
	link(item: Item): Promise<string | undefined> {
		return this.#cards.link(item);
	}

	/** Every open request, for the morning report; "" when there is none. */
	async openList(now = new Date()): Promise<string> {
		const open = await this.#desk.openRequests();
		return open
			.filter((i) => i.waits_on === "owner")
			.slice(0, 30)
			.map((i) => say().desk.openLine(i.id, i.summary, i.asked_by, waited(i.created_at, now)))
			.join("\n");
	}

	rename(home: string, title: string): Promise<void> {
		return this.#telling(() => this.#desk.renameTopic(home, title));
	}

	/** Ends a piece of work: nothing new is filed under it, and what still waits in it is dropped. */
	closeTopic(home: string): Promise<string> {
		return this.#telling(() => this.#closeTopic(home));
	}

	async #closeTopic(home: string): Promise<string> {
		const topic = await this.#desk.topicAt(home);
		if (!topic) return say().desk.notATopic;
		if (topic.fixed) return say().desk.fixedTopic;
		await this.#desk.closeTopic(topic.id);
		for (const { id } of await this.#desk.openRequests(topic.id)) {
			const item = await this.#desk.closeItem(id, "dropped", say().desk.topicClosed);
			if (item) await this.#cards.refresh(item);
		}
		return say().desk.closed;
	}

	/** Lets the owner close or move a request by saying so. Changes only the assistant's own list. */
	tools(): CatalogTool[] {
		return [this.#requestTool(), habitTool(this.#desk)];
	}

	#requestTool(): CatalogTool {
		return {
			name: "update_request",
			label: say().tools.updateRequest,
			service: "core",
			access: "direct",
			ownerOnly: true,
			description:
				"Updates a request in your list (id R...), only when the owner says so: done = finished, drop = not needed, " +
				"later = remind again later, move = put it under another topic. Sends nothing to anyone.",
			parameters: {
				type: "object",
				properties: {
					request: { type: "integer", description: "The number in its id R, such as 12" },
					action: { type: "string", enum: ["done", "drop", "later", "move"] },
					topic: { type: "string", description: "Only for move: the title of the topic, or 'new'" },
				},
				required: ["request", "action"],
				additionalProperties: false,
			},
			execute: async (_id, args: { request: number; action: string; topic?: string }) => {
				if (args.action !== "move") return textResult(await this.press(args.action, args.request));
				const name = args.topic?.trim().toLowerCase() ?? "";
				if (name === "new") return textResult(await this.press("to", args.request, "new"));
				const topics = [
					...(await this.#desk.workTopics()),
					...(await Promise.all((["review", "ops", "question"] as const).map((k) => this.#desk.fixedTopic(k)))),
				];
				const topic = topics.find((t) => t.title.toLowerCase() === name);
				if (!topic)
					return textResult(`There is no such topic. These exist: ${topics.map((t) => t.title).join("; ")}`, true);
				return textResult(await this.press("to", args.request, String(topic.id)));
			},
		};
	}
}
