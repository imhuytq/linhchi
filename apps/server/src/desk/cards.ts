import type { CodeHosts } from "../accounts/code-hosts.ts";
import type { Shown } from "../copies.ts";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import { outcomeOf } from "../memory/search.ts";
import { type Board, type BoardCard, HomeGone, type Inbox } from "../plugin.ts";
import { pullsOf, refUrl } from "../refs.ts";
import { when } from "../time.ts";
import { type DeskStore, type Item, MAIN, QUIET_DAYS, type Source, type Topic } from "./desk-store.ts";
import { reviewAgain } from "./replies.ts";
import { isWorkTime } from "./worktime.ts";

const MINUTE = 60_000;
/** More new requests than this at once, as after a night with the computer off, make one sound together. */
const FEW = 3;

const ICONS = { review: "🔎", request: "💬", note: "📝" };
/** A button carries the text it will offer; more of it would not fit. */
const SHORT = 24;

export function waited(since: Date, now: Date): string {
	const minutes = Math.max(1, Math.round((now.getTime() - since.getTime()) / MINUTE));
	const words = say().cards;
	if (minutes < 60) return words.minutes(minutes);
	return minutes < 48 * 60 ? words.hours(Math.round(minutes / 60)) : words.days(Math.round(minutes / 60 / 24));
}
const closing = (item: Item) => say().cards[item.state === "done" ? "done" : "dropped"](item.outcome ?? "");
function rows<T>(all: T[], size: number): T[][] {
	return Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));
}

export interface CardsOptions {
	desk: DeskStore;
	/** `hasBoard`: false while no chat app has topics. Requests are then only on the web. */
	board: Board & { readonly hasBoard: boolean };
	/** Where the main conversation is shown; null when that is only on the web. */
	mainHome(): Promise<string | null>;
	inbox(account: string): Inbox | undefined;
	code: Pick<CodeHosts, "for">;
	/** Tells the owner something where notices go. */
	notify(text: string): Promise<void>;
}

/** What the owner sees of the requests: one card each, in its channel and in the main conversation. */
export class Cards {
	readonly #o: CardsOptions;
	readonly #desk: DeskStore;
	#showing: Promise<unknown> = Promise.resolve();
	#posting: Promise<unknown> = Promise.resolve();

	constructor(options: CardsOptions) {
		this.#o = options;
		this.#desk = options.desk;
	}

	/** The address of the message; undefined while its account is closed. */
	async link(item: Source): Promise<string | undefined> {
		return this.#o.inbox(item.account)?.link(item.channel, item.message_ts, item.thread_ts);
	}

	async links(item: Item, old?: Item): Promise<NonNullable<BoardCard["links"]>> {
		const link = (i: Item) => this.link(i).catch(() => undefined);
		const source = await link(item);
		const before = old && (await link(old));
		return [
			...(source ? [{ label: say().cards.openIn(this.#o.inbox(item.account)!.service), url: source }] : []),
			...pullsOf(item.refs)
				.slice(0, 3)
				.flatMap((p) => {
					const url = refUrl(`pr:${p}`);
					return url ? [{ label: `PR #${p.split("#")[1]}`, url }] : [];
				}),
			...(before ? [{ label: say().cards.lastTime, url: before }] : []),
		];
	}

	async card(item: Item): Promise<BoardCard> {
		const words = say().cards;
		const from = `${item.asked_by} · ${item.place_label} · ${when(item.created_at)}`;
		const lines = [
			`${item.urgent ? "🔥 " : ""}${ICONS[item.kind]} ${item.summary}`,
			from,
			...(item.detail ? [item.detail] : []),
			...(item.excerpt ? [`\n“${item.excerpt}”`] : []),
			...(item.basis && !item.unclear ? [`\n${words.basis(item.basis)}`] : []),
			...(item.unclear ? [`\n${words.unclear(item.asked_by)}`] : []),
			...(item.ask && !item.unclear ? [`\n❓ ${item.ask}`] : []),
		];
		const old = item.related === null ? undefined : this.#desk.item(item.related);
		if (old) lines.push(`\n${words.similar(old.id, when(old.created_at), old.summary, outcomeOf(old))}`);
		const links = await this.links(item, old);
		if (item.state !== "open")
			return {
				text: item.kind === "note" ? lines.join("\n") : `${lines.join("\n")}\n\n${closing(item)}`,
				links,
			};
		const unsure = item.candidates.length > 0;
		if (item.kind === "note")
			return {
				text: [...lines, ...(unsure ? [`\n${words.whichTopic}`] : [])].join("\n"),
				links,
				...(unsure ? { buttons: await this.choices(item) } : {}),
			};
		const reviews = this.#desk.openReviews(item.id);
		const status = [
			...reviews.map((r) => `\n${words.reviewing(r.ref.split("#")[1]!)}`),
			...(item.waits_on === "them" ? [`\n${words.waitsOn(item.asked_by)}`] : []),
			...(item.promised && item.waits_on === "owner" ? [`\n${words.promised}`] : []),
			...(unsure ? [`\n${words.whichTopic}`] : []),
		];
		const next = await this.#nextSteps(
			item,
			reviews.map((r) => r.ref),
		);
		return {
			text: `R${item.id}. ${[...lines, ...status].join("\n")}`,
			links,
			buttons: [
				...(unsure ? this.#likely(item).map((b) => [b]) : []),
				...next.map((b) => [b]),
				[
					{ label: words.doneButton, data: `item:done:${item.id}` },
					{ label: words.later, data: `item:later:${item.id}` },
					{ label: words.drop, data: `item:drop:${item.id}` },
				],
				[
					{ label: words.move, data: `item:move:${item.id}` },
					...(item.basis && !item.unclear ? [{ label: words.wrong, data: `item:wrong:${item.id}` }] : []),
				],
			],
		};
	}

	/** What the owner may do next with a request like this. */
	async #nextSteps(item: Item, underReview: string[]): Promise<{ label: string; data: string }[]> {
		const words = say().cards;
		if (item.unclear) return item.ask_back ? [{ label: words.askBack, data: `item:ask:${item.id}` }] : [];
		const reply = item.ask_back.length > SHORT ? `${item.ask_back.slice(0, SHORT)}…` : item.ask_back;
		const answer = reply ? [{ label: words.answer(reply.toWellFormed()), data: `item:answer:${item.id}` }] : [];
		if (item.kind !== "review") return answer;
		const refs = pullsOf(item.refs).slice(0, 3);
		const steps = await Promise.all(
			refs.map(async (ref, i) => {
				if (underReview.includes(ref)) return [];
				// Without its host nobody can be asked there.
				const ask = (await this.#o.code.for(ref).catch(() => undefined))?.askReview;
				if (!ask) return [];
				const again = this.#desk.lastReview(item.id, ref)?.state === "done";
				const which = refs.length > 1 ? ` (#${ref.split("#")[1]})` : "";
				// The label is what will be written, word for word.
				return [
					{
						label: `🤖 ${again ? reviewAgain(ask) : ask}${which}`,
						data: `item:${again ? "again" : "bots"}:${item.id}:${i}`,
					},
				];
			}),
		);
		return [...steps.flat(), ...answer];
	}

	/** Looks up the pull requests of an item once. The card does without when its host cannot be asked. */
	async #withDetail(item: Item): Promise<Item> {
		const refs = pullsOf(item.refs).slice(0, 3);
		if (item.detail || refs.length === 0) return item;
		try {
			const lines = await Promise.all(refs.map(async (r) => (await this.#o.code.for(r))?.brief(r)));
			const detail = lines.filter(Boolean).join("\n");
			if (!detail) return item;
			this.#desk.setDetail(item.id, detail);
			return { ...item, detail };
		} catch (error) {
			log("desk.pull_unknown", { error: errorKind(error) });
			return item;
		}
	}

	#to(item: Item, topic: Pick<Topic, "id" | "title">) {
		return { label: topic.title, data: `item:to:${item.id}:${topic.id}` };
	}

	/** The channels that the assistant could not choose between. */
	#likely(item: Item) {
		return item.candidates
			.flatMap((id) => this.#desk.topic(id) ?? [])
			.filter((t) => t.state === "open")
			.map((t) => this.#to(item, t));
	}

	/** One button per channel this item could go to. */
	async choices(item: Item): Promise<NonNullable<BoardCard["buttons"]>> {
		const words = say().cards;
		const likely = this.#likely(item);
		const others = this.#desk
			.openTopics(12)
			.filter((t) => t.id !== item.topic_id)
			.map((t) => this.#to(item, t))
			.filter((b) => !likely.some((l) => l.data === b.data));
		const inChannel = this.#desk.isInChannel(item.topic_id);
		return [
			...[...likely, ...others].map((b) => [b]),
			...(inChannel ? [[this.#to(item, { id: MAIN, title: say().everything })]] : []),
			[{ label: words.newTopic, data: `item:to:${item.id}:new` }],
			[
				item.kind === "note"
					? { label: words.drop, data: `item:drop:${item.id}` }
					: { label: words.back, data: `item:back:${item.id}` },
			],
		];
	}

	/** Shows the card as it is now, wherever it is. */
	async refresh(item: Item, card?: BoardCard): Promise<void> {
		const copy = this.#desk.copies.get(`item:${item.id}`);
		if (!item.card_ref && !copy) return;
		const now = card ?? (await this.card(await this.#withDetail(item)));
		await this.edit(item.card_home, item.card_ref, now);
		if (copy) await this.edit(copy.home, copy.ref, this.#asCopy(item.topic_id, now));
	}

	/** Says which channel it is from. */
	#asCopy(topicId: number | null, card: BoardCard): BoardCard {
		const topic = topicId === null ? undefined : this.#desk.topic(topicId);
		return topic?.thread_id ? { ...card, text: `📁 ${topic.title}\n${card.text}` } : card;
	}

	/** A card is only a view: failing to change it loses nothing. */
	async edit(home: string | null, ref: string | null, card: BoardCard): Promise<void> {
		if (!home || !ref || !this.#o.board.hasBoard) return;
		try {
			await this.#o.board.edit(home, ref, card);
		} catch (error) {
			log("desk.card_failed", { error: errorKind(error) });
		}
	}

	/**
	 * Posts in a channel, whose place in the chat app is made when first needed or when the owner deleted it, or else in
	 * the main conversation. One at a time, so only one is made. Undefined when no chat app can show it.
	 */
	post(topicId: number | null, card: BoardCard, silent: boolean): Promise<Shown | undefined> {
		if (!this.#o.board.hasBoard) return Promise.resolve(undefined);
		const post = this.#posting.then(async () => {
			const topic = topicId === null ? undefined : this.#desk.topic(topicId);
			if (topic?.state !== "open") {
				const main = await this.#o.mainHome();
				return main ? { home: main, ref: await this.#o.board.post(main, card, silent) } : undefined;
			}
			let home = this.#desk.homeOf(topic.id);
			for (let fresh = false; ; fresh = true) {
				home ??= await this.#makeHome(topic);
				try {
					return { home, ref: await this.#o.board.post(home, card, silent) };
				} catch (error) {
					if (!(error instanceof HomeGone) || fresh) throw error;
					home = null;
				}
			}
		});
		this.#posting = post.catch(() => {});
		return post;
	}

	async #makeHome(topic: Topic): Promise<string> {
		const home = await this.#o.board.createTopic(topic.title);
		this.#desk.setTopicHome(topic.id, home);
		return home;
	}

	/** Makes a place in the chat app for a channel that has none, so that what is said there is seen. */
	place(topic: Topic): Promise<void> {
		if (!this.#o.board.hasBoard) return Promise.resolve();
		const shown = this.#posting.then(async () => {
			if (!this.#desk.homeOf(topic.id)) await this.#makeHome(topic);
		});
		this.#posting = shown.catch(() => {});
		return shown;
	}

	/** Shows a card of a channel in the main conversation too, without a sound: it made one in its channel. */
	async copy(key: string, topicId: number | null, shown: Shown | undefined, card: BoardCard): Promise<void> {
		if (!shown || !this.#desk.isInChannel(topicId)) return;
		const now = this.#asCopy(topicId, card);
		const old = this.#desk.copies.get(key);
		if (old) return this.edit(old.home, old.ref, now);
		const copy = await this.post(null, now, true).catch((error) => {
			log("desk.copy_failed", { error: errorKind(error) }); // the card itself is there
			return undefined;
		});
		if (copy && copy.home !== shown.home) this.#desk.copies.set(key, copy);
	}

	/** Posts cards that are not on the board yet. One round at a time, so none is posted twice. */
	show(now: Date): Promise<void> {
		const round = this.#showing.then(async () => {
			const items = this.#desk.unshown();
			const sounding = items.filter((i) => i.kind !== "note" && (i.urgent || isWorkTime(now)));
			const together = sounding.length > FEW;
			const told: Item[] = [];
			let failures = 0;
			for (const item of items) {
				try {
					const card = await this.card(await this.#withDetail(item));
					const shown = await this.post(item.topic_id, card, together || !sounding.includes(item));
					if (shown) this.#desk.setCard(item.id, shown.home, shown.ref);
					if (item.kind !== "note") await this.copy(`item:${item.id}`, item.topic_id, shown, card);
					else if (item.candidates.length === 0) this.#desk.closeItem(item.id, "done", say().cards.filed);
					if (shown && sounding.includes(item)) told.push(item);
				} catch (error) {
					log("desk.post_failed", { error: errorKind(error) }); // stays unshown, so the next round tries again
					if (++failures === 3) break;
				}
			}
			if (together && told.length > 0) await this.summarise(told, now);
			await this.#propose(now);
		});
		this.#showing = round.catch(() => {});
		return round;
	}

	/** Asks whether a matter that keeps coming up should get a channel. On the web the question is there already. */
	async #propose(now: Date): Promise<void> {
		for (const idea of this.#desk.proposals()) {
			if (idea.card_ref) continue;
			const shown = await this.post(null, this.proposal(idea), !isWorkTime(now));
			if (shown) this.#desk.setTopicCard(idea.id, shown.home, shown.ref);
		}
	}

	proposal(idea: Topic): BoardCard {
		const words = say().cards;
		const text = `💡 ${words.propose(idea.title, idea.mentions)}${idea.about ? `\n${idea.about}` : ""}`;
		if (idea.state === "open") return { text: `${text}\n\n${words.made}` };
		if (idea.state === "refused") return { text: `${text}\n\n${words.notMade}` };
		if (idea.state === "idea") return { text: `${text}\n\n${words.withdrawn(QUIET_DAYS)}` };
		return {
			text,
			buttons: [
				[
					{ label: words.make, data: `topic:make:${idea.id}` },
					{ label: words.dontMake, data: `topic:no:${idea.id}` },
				],
			],
		};
	}

	/** One message with a sound about several requests: in their channel, or in the main conversation when there are more. */
	async summarise(waiting: Item[], now: Date): Promise<void> {
		const words = say().cards;
		const topics = new Set(waiting.map((i) => i.topic_id));
		const only = topics.size === 1 ? waiting[0]!.topic_id : null;
		const shown = waiting.slice(0, 20);
		const text = shown.map(
			(i) => `R${i.id}. ${ICONS[i.kind]} ${i.summary}\n${words.waitingLine(i.asked_by, waited(i.created_at, now))}`,
		);
		const inChat = this.#o.board.hasBoard && (only !== null || (await this.#o.mainHome()));
		if (!inChat) return this.#o.notify(`${words.waiting(waiting.length)}\n\n${text.join("\n\n")}`);
		const more = waiting.length > shown.length ? `\n\n${words.more(waiting.length - shown.length)}` : "";
		const single = shown.length === 1 ? shown[0] : undefined;
		await this.post(
			only,
			{
				text: `${words.waiting(waiting.length)}\n\n${text.join("\n\n")}${more}`,
				...(single ? { links: await this.links(single) } : {}),
				buttons: single
					? [
							[
								{ label: words.doneButton, data: `item:done:${single.id}` },
								{ label: words.later, data: `item:later:${single.id}` },
							],
						]
					: rows(
							shown.map((i) => ({ label: `✅ R${i.id}`, data: `item:done:${i.id}` })),
							4,
						),
			},
			false,
		);
	}
}
