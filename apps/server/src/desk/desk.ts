import type { ClosedRequest, DeskButton, DeskInfo, TopicList } from "@linhchi/api";
import type { AccountStore } from "../accounts/account-store.ts";
import type { CodeHosts } from "../accounts/code-hosts.ts";
import type { Classify } from "../engine/ask.ts";
import type { Decider } from "../engine/decider.ts";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import type { Search } from "../memory/search.ts";
import type { Board, Heard, Inbox } from "../plugin.ts";
import { pullsOf } from "../refs.ts";
import type { Store } from "../store.ts";
import { when } from "../time.ts";
import type { CatalogTool } from "../tools.ts";
import { Cards, waited } from "./cards.ts";
import { type DeskStore, type Item, MAIN, type Source, type Topic } from "./desk-store.ts";
import { habitCard, habitTool, learn } from "./habits.ts";
import { Intake } from "./intake.ts";
import { choices, recent, requests, topicInfo } from "./overview.ts";
import { Reminders } from "./reminders.ts";
import { Replies } from "./replies.ts";
import { requestTool, topicTools } from "./tools.ts";
import { isWorkTime, workTime } from "./worktime.ts";

const MINUTE = 60_000;
const LEARNED = "habits_learned";
/** What a button carries: kind, action, number, and for some where to. */
export const BUTTON = /^(item|draft|habit|topic|note):([a-z]+):(\d{1,9})(?::(\d{1,9}|new))?$/;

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
	code: Pick<CodeHosts, "for" | "any">;
	classify: Classify;
	/** Sorts messages first, where the owner chose a model for that. */
	decider: Decider;
	/** The conversation where everything comes together. */
	mainThread(): Promise<string>;
	/** Deletes a note about the owner. False when it was gone already. */
	forget?(note: number): Promise<boolean>;
	/** Shows a text in a conversation. */
	notify(threadId: string, text: string): Promise<void>;
}

/**
 * Keeps the channels, and follows what people write to the owner: files what is new in the channel where it belongs, keeps
 * a card for every request that waits for them, and reminds them until it is settled. A matter is one, wherever people
 * write about it, so all inboxes share the same channels.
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
		this.#cards = new Cards({
			...options,
			mainHome: async () => (await options.store.thread(await options.mainThread()))?.home ?? null,
			notify: async (text) => options.notify(await options.mainThread(), text),
		});
		this.#intake = new Intake({ ...options, changed: (item, card) => this.#cards.refresh(item, card) });
		this.#replies = new Replies({
			...options,
			cards: this.#cards,
			changed: (item) => this.#cards.refresh(item),
		});
		this.#reminders = new Reminders({ ...options, cards: this.#cards, replies: this.#replies });
	}

	/** Calls `listener` when requests, channels or drafts may have changed; returns a function that ends it. */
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
			// After reading, which may bring up a matter again.
			["tidy", () => this.#withdraw()],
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
		if (kind === "topic") return this.#telling(() => this.#answerProposal(action, Number(id), now));
		if (kind === "note") return this.#forget(Number(id));
		if (kind === "draft") return this.#telling(() => this.#replies.press(action, Number(id), now));
		return this.#telling(() => this.#answerHabit(action, Number(id)));
	}

	/** Sends a message written for the owner, as they see and may have changed it. */
	sendDraft(id: number, text: string, now = new Date()): Promise<string> {
		return this.#telling(() => this.#replies.press("send", id, now, text));
	}

	async #forget(note: number): Promise<string> {
		return (await this.#o.forget?.(note)) ? say().desk.forgotten : say().desk.answered;
	}

	async #answerHabit(action: string, id: number): Promise<string> {
		const old = this.#desk.habit(id);
		if (old?.state !== "proposed") return say().desk.answered;
		const habit = this.#desk.setHabit(id, { ...old, state: action === "yes" ? "active" : "off" });
		if (habit) await this.#cards.edit(habit.card_home, habit.card_ref, habitCard(habit));
		return action === "yes" ? say().desk.habitYes : say().desk.habitNo;
	}

	/** Takes back the proposals that have gone quiet. */
	async #withdraw(): Promise<void> {
		for (const old of this.#desk.withdrawProposals())
			await this.#cards.edit(old.card_home, old.card_ref, this.#cards.proposal({ ...old, state: "idea" }));
	}

	/** Makes a channel of what was proposed, or never asks again. */
	async #answerProposal(action: string, id: number, now: Date): Promise<string> {
		const isYes = action === "make";
		const topic = isYes ? this.#desk.makeChannel(id) : this.#desk.refuseIdea(id);
		if (!topic) return say().desk.answered;
		if (isYes) await this.#showMade(topic, now);
		else await this.#cards.edit(topic.card_home, topic.card_ref, this.#cards.proposal(topic));
		return isYes ? say().desk.made(topic.title) : say().desk.notMade;
	}

	async #showMade(topic: Topic, now: Date): Promise<void> {
		await this.#cards.edit(topic.card_home, topic.card_ref, this.#cards.proposal(topic));
		for (const item of this.#desk.openRequests(topic.id)) await this.#cards.refresh(item);
		await this.#cards.show(now);
	}

	/** A channel by the owner's wish. When a matter of that name came up before, it becomes the channel, whatever was said to a proposal. */
	async #newChannel(title: string, about: string, now: Date, threadId?: string): Promise<Topic> {
		const idea = this.#desk.ideaNamed(title);
		const made = idea && this.#desk.makeChannel(idea.id, { title, about, ...(threadId ? { threadId } : {}) });
		if (!made) return this.#desk.createTopic(title, about, threadId);
		await this.#showMade(made, now);
		return made;
	}

	/** A button on a card, or the same asked for in chat. Returns what to tell the owner. */
	press(action: string, id: number, to?: string, now = new Date()): Promise<string> {
		return this.#telling(() => this.#press(action, id, to, now));
	}

	async #press(action: string, id: number, to: string | undefined, now: Date): Promise<string> {
		const words = say().desk;
		const item = this.#desk.item(id);
		if (item?.state !== "open") return words.handled;
		if (action === "done" || action === "drop") {
			const closed = this.#desk.closeItem(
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
			return this.#replies.askBots(item, ref, action === "again", now);
		}
		if (action === "answer" || action === "ask") {
			if (!item.ask_back) return words.nothingToSay;
			await this.#replies.draft(item, item.ask_back, action === "ask" ? "them" : "done", now);
			return words.drafted;
		}
		if (action === "wrong") {
			const forgotten = this.#desk.forgetObject(id);
			if (forgotten) await this.#cards.refresh(forgotten);
			await this.#corrected(item, words.wrongReason(item.basis));
			return words.wrong;
		}
		if (action === "later") {
			const next = workTime(new Date(now.getTime() + 120 * MINUTE));
			this.#desk.setReminder(id, next, Math.min(item.reminders, 1));
			return words.later(when(next));
		}
		if (action === "move" || action === "back") {
			const card = await this.#cards.card(item);
			await this.#cards.refresh(item, action === "back" ? card : { ...card, buttons: await this.#cards.choices(item) });
			return "";
		}
		if (action !== "to" || !to) return words.unknownButton;
		const wasIn = this.#desk.isInChannel(item.topic_id) ? this.#desk.topic(item.topic_id!)!.title : "";
		const twin = to === "new" ? this.#desk.topicNamed(item.title) : undefined;
		const isTwin = twin?.state === "open" && twin.id !== item.topic_id;
		const target =
			to !== "new" ? this.#desk.topic(Number(to)) : isTwin ? twin : await this.#newChannel(item.title, "", now);
		const isMain = Number(to) === MAIN;
		if (!isMain && target?.state !== "open") return words.noTopic;
		const title = isMain ? say().everything : target!.title;
		const topicId = isMain ? null : target!.id;
		// A matter that became the channel brought it along.
		const isThere = to === "new" && topicId === item.topic_id;
		const moved = isThere ? this.#desk.item(id) : this.#desk.moveItem(id, topicId);
		if (!moved) return words.handled;
		this.#desk.bind(item.refs, item.place_key, topicId);
		if (wasIn && topicId !== item.topic_id)
			await this.#cards.edit(item.card_home, item.card_ref, {
				text: words.movedCard(item.summary, title),
				links: await this.#cards.links(item),
			});
		await this.#cards.refresh(moved);
		await this.#cards.show(now);
		await this.#corrected(item, words.movedReason(wasIn, title));
		return words.moved(title);
	}

	async #corrected(item: Item, what: string): Promise<void> {
		this.#desk.addCorrection(`${item.asked_by}: ${item.summary} → ${what}`);
	}

	/** Once a day: asks the owner about habits that show in the corrections. */
	async #learn(now: Date): Promise<void> {
		if (!isWorkTime(now)) return;
		const last = await this.#o.store.setting<string>(LEARNED);
		if (!last || now.getTime() - Date.parse(last) > 20 * 60 * MINUTE) {
			await this.#o.store.setSetting(LEARNED, now.toISOString());
			const found = await learn(this.#desk, this.#o.classify);
			if (found > 0) log("habits.proposed", { found });
		}
		for (const habit of this.#desk.habits()) {
			if (habit.state !== "proposed" || habit.card_ref) continue;
			const shown = await this.#cards.post(null, habitCard(habit), true);
			if (shown) this.#desk.setHabitCard(habit.id, shown.home, shown.ref);
		}
	}

	// For a screen

	async overview(): Promise<DeskInfo> {
		return { on: (await this.#o.followed()).length > 0, requests: await requests(this.#desk, this.#cards) };
	}

	async topics(): Promise<TopicList> {
		const main = await this.#o.mainThread();
		return {
			main: { thread: main, news: this.#desk.newsOfMain(main) },
			topics: this.#desk.allTopics().map(topicInfo),
			proposals: this.#desk
				.proposals()
				.map(({ id, title, about, mentions }) => ({ id, title, about, mentions: Math.max(mentions, 0) })),
		};
	}

	/** What was settled or noted in a channel; 0: in the main conversation. */
	recent(topicId: number): Promise<ClosedRequest[]> {
		return recent(this.#desk, this.#cards, topicId);
	}

	/** Where a request could go instead. */
	choices(id: number): Promise<DeskButton[]> {
		return choices(this.#desk, this.#cards, id);
	}

	// Channels

	/** Undefined when there is one of that name already. */
	createTopic(title: string, about: string, now = new Date()): Promise<Topic | undefined> {
		return this.#telling(async () =>
			this.#desk.topicNamed(title) ? undefined : this.#newChannel(title.trim(), about.trim(), now),
		);
	}

	/** Undefined when it does not exist, or when another one has that name. */
	changeTopic(id: number, change: { title?: string; about?: string }): Promise<Topic | undefined> {
		return this.#telling(async () => {
			const twin = change.title ? this.#desk.topicNamed(change.title) : undefined;
			if (!this.#desk.isInChannel(id) || (twin && twin.id !== id)) return undefined;
			return this.#desk.changeTopic(id, change);
		});
	}

	/** Asks the owner whether to make a channel. False when it exists or was refused. */
	proposeTopic(title: string, about: string, now = new Date()): Promise<boolean> {
		return this.#telling(async () => {
			const name = title.trim().toLowerCase();
			const known = this.#desk.ideas(100).find((t) => t.title.toLowerCase() === name);
			if (this.#desk.topicNamed(title) || (known && known.state !== "idea")) return false;
			if (known) this.#desk.makeProposal(known.id);
			else this.#desk.addIdea(title.trim(), about.trim(), "proposed");
			await this.#cards.show(now);
			return true;
		});
	}

	/** Nothing new comes in any more, and what still waits goes back to the main conversation. */
	closeTopic(id: number, now = new Date()): Promise<void> {
		return this.#telling(async () => {
			const topic = this.#desk.topic(id);
			if (topic?.state !== "open") return;
			for (const old of this.#desk.closeTopic(id)) {
				await this.#cards.edit(old.card_home, old.card_ref, {
					text: say().desk.movedCard(old.summary, say().everything),
				});
				const item = this.#desk.item(old.id);
				if (item) await this.#cards.refresh(item);
			}
			await this.#cards.show(now);
		});
	}

	reopenTopic(id: number): Promise<void> {
		return this.#telling(async () => this.#desk.reopenTopic(id));
	}

	topicOf(threadId: string): Topic | undefined {
		return this.#desk.topicOf(threadId);
	}

	/**
	 * The owner writes in this conversation. In a chat app they open a topic just by writing in it, so it becomes a
	 * channel then; one that was closed is used again. `isChannel`: it is a topic of a chat app. `title`: for a new one.
	 */
	async entered(threadId: string, isChannel: boolean, title: string): Promise<void> {
		const topic = this.#desk.topicOf(threadId);
		if (topic?.state === "closed") await this.reopenTopic(topic.id);
		if (topic || !isChannel) return;
		// A topic from before there were channels has a beginning already.
		const [first = ""] = ((await this.#o.store.subject(threadId)) || title).trim().split("\n");
		await this.#telling(async () =>
			this.#newChannel(first.slice(0, 60).toWellFormed() || say().newChannel, "", new Date(), threadId),
		);
	}

	async rename(threadId: string, title: string): Promise<void> {
		const topic = this.#desk.topicOf(threadId);
		if (!topic) await this.entered(threadId, true, title);
		else
			await this.#telling(async () => this.#desk.changeTopic(topic.id, { title: title.slice(0, 60).toWellFormed() }));
	}

	// For conversations with the owner

	/**
	 * What is going on in the channel of a conversation, for the model. In the main conversation: what waits there, and
	 * the requests that `text` names, wherever they are. "" when there is nothing to say.
	 */
	async brief(threadId: string, text = "", now = new Date()): Promise<string> {
		const topic = this.#desk.topicOf(threadId);
		const isMain = !topic && threadId === (await this.#o.mainThread());
		if (!topic && !isMain) return "";
		const here = this.#desk.openRequests(topic?.id ?? MAIN).slice(topic ? -20 : -10);
		const named = [...text.matchAll(/\bR(\d{1,9})\b/g)].flatMap((m) => this.#desk.item(Number(m[1])) ?? []);
		const open = [...new Map([...here, ...named].map((i) => [i.id, i])).values()].sort((a, b) => a.id - b.id);
		const past = topic ? this.#desk.recent(topic.id, 8).reverse() : [];
		const drafts = open.flatMap((i) => this.#desk.shownDrafts(i.id));
		const where = (i: Item) => `account=${i.account} channel_id=${i.channel} thread_ts=${i.thread_ts ?? i.message_ts}`;
		const describe = (i: Item) =>
			`${i.asked_by}, ${i.place_label}, ${when(i.created_at)}: ${i.summary} | ${where(i)} ${i.refs.join(" ")}`;
		const state = (i: Item) => {
			const from =
				topic || !this.#desk.isInChannel(i.topic_id) ? "" : `, channel “${this.#desk.topic(i.topic_id!)!.title}”`;
			return i.state === "open" ? `(for ${waited(i.created_at, now)}${from})` : `(over: ${i.outcome}${from})`;
		};
		const exact = (i: Item) => `Exact text: ${i.excerpt}${i.detail ? `\n${i.detail}` : ""}`;
		return [
			...(topic ? [`Channel: ${topic.title}. ${topic.about}`] : []),
			...(open.length > 0
				? ["Waiting for the owner:", ...open.map((i) => `R${i.id} ${state(i)} ${describe(i)}\n${exact(i)}`)]
				: []),
			...drafts.map((d) => `A message written for R${d.item_id}, which the owner has not sent: ${d.text}`),
			...(past.length > 0
				? ["Lately:", ...past.map((i) => `- ${describe(i)}${i.outcome ? ` (${i.outcome})` : ""}`)]
				: []),
		].join("\n");
	}

	/** The conversation of a channel. The main one when it is closed, or when there is none. */
	async conversation(topicId: number | null): Promise<string> {
		const topic = topicId === null ? undefined : this.#desk.topic(topicId);
		if (topic?.state !== "open") return this.#o.mainThread();
		// The web page shows it in any case.
		await this.#cards.place(topic).catch((error) => log("desk.show_failed", { error: errorKind(error) }));
		return topic.thread_id!;
	}

	/** The channels by what belongs in them, for work that the owner did not start; "" when there are none. */
	list(): string {
		return this.#desk
			.openTopics()
			.map((t) => `- ${t.title}${t.about ? `: ${t.about}` : ""}`)
			.join("\n");
	}

	/** Which request a card shows, when the owner replies to that card. */
	async requestAt(home: string, ref: string): Promise<number | undefined> {
		const [kind, id] = this.#desk.copies.at(home, ref)?.split(":") ?? [];
		const item = kind === "item" ? this.#desk.item(Number(id)) : this.#desk.itemAt(home, ref);
		if (!item) return (kind === "draft" ? this.#desk.draft(Number(id)) : this.#desk.draftAt(home, ref))?.item_id;
		return item.kind === "note" ? undefined : item.id;
	}

	/** A line for the approval card when a message goes somewhere this channel has nothing to do with. */
	async warning(threadId: string, tool: CatalogTool, args: Record<string, unknown>): Promise<string> {
		const channel = tool.account && this.#o.inbox(tool.account)?.destination?.(tool.name, args);
		if (!channel) return "";
		const topic = this.#desk.topicOf(threadId);
		// Where no request came in, there is nothing to compare with.
		if (!topic || !this.#desk.hasRequests(topic.id) || this.#desk.cameFrom(topic.id, tool.account!, channel)) return "";
		return say().desk.elsewhere(topic.title);
	}

	/** Where a request came from. */
	link(item: Source): Promise<string | undefined> {
		return this.#cards.link(item);
	}

	/** Every open request, for the morning report; "" when there is none. */
	async openList(now = new Date()): Promise<string> {
		const open = this.#desk.openRequests();
		return open
			.filter((i) => i.waits_on === "owner")
			.slice(0, 30)
			.map((i) => say().desk.openLine(i.id, i.summary, i.asked_by, waited(i.created_at, now)))
			.join("\n");
	}

	/** For the model. `reads`: whether messages of other people are read at all. */
	tools(): { always: CatalogTool[]; reads: CatalogTool[] } {
		return {
			always: topicTools(this, this.#desk, this.#o),
			reads: [requestTool(this, this.#desk), habitTool(this.#desk)],
		};
	}
}
