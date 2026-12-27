import type { CodeHosts } from "../accounts/code-hosts.ts";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import { outcomeOf } from "../memory/search.ts";
import { type Board, type BoardCard, HomeGone, type Inbox } from "../plugin.ts";
import { pullsOf, refUrl } from "../refs.ts";
import { when } from "../time.ts";
import type { DeskStore, Item, Topic } from "./desk-store.ts";
import { askAgain, askBots } from "./replies.ts";
import { isWorkTime } from "./worktime.ts";

const MINUTE = 60_000;
/** More new requests than this at once, as after a night with the computer off, make one sound together. */
const FEW = 3;

const ICONS = { review: "🔎", ops: "🚀", question: "💬", note: "📝" };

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
	/** `hasBoard`: false while no channel has topics. Requests are then only on the web. */
	board: Board & { readonly hasBoard: boolean };
	inbox(account: string): Inbox | undefined;
	code: Pick<CodeHosts, "for">;
	/** Tells the owner something where notices go. */
	notify(text: string): Promise<void>;
}

/** What the owner sees of the requests: one card each, in the topic of the work it belongs to. */
export class Cards {
	readonly #o: CardsOptions;
	readonly #desk: DeskStore;
	#showing: Promise<unknown> = Promise.resolve();
	#posting: Promise<unknown> = Promise.resolve();

	constructor(options: CardsOptions) {
		this.#o = options;
		this.#desk = options.desk;
	}

	/** The address of the message that asked; undefined while its account is closed. */
	async link(item: Item): Promise<string | undefined> {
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
		const old = item.related === null ? undefined : await this.#desk.item(item.related);
		if (old) lines.push(`\n${words.similar(old.id, when(old.created_at), old.summary, outcomeOf(old))}`);
		const links = await this.links(item, old);
		if (item.state !== "open")
			return {
				text: item.kind === "note" ? lines.join("\n") : `${lines.join("\n")}\n\n${closing(item)}`,
				links,
			};
		if (item.topic_id === null)
			return { text: `${lines.join("\n")}\n\n${words.whichTopic}`, links, buttons: await this.choices(item) };
		if (item.kind === "note") return { text: lines.join("\n"), links };
		const reviews = await this.#desk.openReviews(item.id);
		const status = [
			...reviews.map((r) => `\n${words.reviewing(r.ref.split("#")[1]!)}`),
			...(item.waits_on === "them" ? [`\n${words.waitsOn(item.asked_by)}`] : []),
		];
		const next = await this.#nextSteps(
			item,
			reviews.map((r) => r.ref),
		);
		return {
			text: `R${item.id}. ${[...lines, ...status].join("\n")}`,
			links,
			buttons: [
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

	/** What the owner usually does with a request like this. */
	async #nextSteps(item: Item, underReview: string[]): Promise<{ label: string; data: string }[]> {
		const words = say().cards;
		if (item.unclear) return item.ask_back ? [{ label: words.askBack, data: `item:ask:${item.id}` }] : [];
		if (item.kind === "ops") return [{ label: words.approved, data: `item:approved:${item.id}` }];
		if (item.kind !== "review" || !askBots()) return [];
		const refs = pullsOf(item.refs).slice(0, 3);
		const steps = await Promise.all(
			refs.map(async (ref, i) => {
				if (underReview.includes(ref)) return [];
				const again = (await this.#desk.lastReview(item.id, ref))?.state === "done";
				const which = refs.length > 1 ? ` (#${ref.split("#")[1]})` : "";
				// The label is what will be written, word for word.
				return [
					{
						label: `🤖 ${again ? askAgain() : askBots()}${which}`,
						data: `item:${again ? "again" : "bots"}:${item.id}:${i}`,
					},
				];
			}),
		);
		return steps.flat();
	}

	/** Looks up the pull requests of an item once. The card does without when its host cannot be asked. */
	async #withDetail(item: Item): Promise<Item> {
		const refs = pullsOf(item.refs).slice(0, 3);
		if (item.detail || refs.length === 0) return item;
		try {
			const lines = await Promise.all(refs.map(async (r) => (await this.#o.code.for(r))?.brief(r)));
			const detail = lines.filter(Boolean).join("\n");
			if (!detail) return item;
			await this.#desk.setDetail(item.id, detail);
			return { ...item, detail };
		} catch (error) {
			log("desk.pull_unknown", { error: errorKind(error) });
			return item;
		}
	}

	/** One button per topic this item could go to. */
	async choices(item: Item): Promise<NonNullable<BoardCard["buttons"]>> {
		const work = await this.#desk.workTopics();
		const candidates = await Promise.all(item.candidates.map((id) => this.#desk.topic(id)));
		const likely = candidates
			.flatMap((t) => (t && !t.closed ? [t] : []))
			.sort((a, b) => b.active_at.getTime() - a.active_at.getTime() || b.id - a.id);
		const others = item.topic_id === null ? [] : work.filter((t) => t.id !== item.topic_id).slice(0, 10);
		const fixed =
			item.kind === "note" ? [] : [await this.#desk.fixedTopic(item.kind)].filter((t) => t.id !== item.topic_id);
		return [
			...[...likely, ...others, ...fixed].map((t) => [{ label: t.title, data: `item:to:${item.id}:${t.id}` }]),
			[{ label: say().cards.newTopic, data: `item:to:${item.id}:new` }],
			[
				item.topic_id === null
					? { label: say().cards.drop, data: `item:drop:${item.id}` }
					: { label: say().cards.back, data: `item:back:${item.id}` },
			],
		];
	}

	/** Shows the card as it is now. */
	async refresh(item: Item, card?: BoardCard): Promise<void> {
		if (item.card_ref)
			await this.edit(item.card_home, item.card_ref, card ?? (await this.card(await this.#withDetail(item))));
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
	 * Posts in a topic, which is created when first needed or when the owner deleted it. One at a time, so only one is.
	 * Undefined without a board.
	 */
	post(topic: Topic, card: BoardCard, silent: boolean): Promise<{ home: string; ref: string } | undefined> {
		if (!this.#o.board.hasBoard) return Promise.resolve(undefined);
		const post = this.#posting.then(async () => {
			let home = (await this.#desk.topic(topic.id))?.home ?? null;
			for (let fresh = false; ; fresh = true) {
				if (!home) {
					home = await this.#o.board.createTopic(topic.title);
					await this.#desk.setTopicHome(topic.id, home);
				}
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

	/** Posts cards that are not on the board yet. One round at a time, so none is posted twice. */
	show(now: Date): Promise<void> {
		const round = this.#showing.then(async () => {
			const items = await this.#desk.unshown();
			const sounding = items.filter((i) => i.kind !== "note" && (i.urgent || isWorkTime(now)));
			const together = sounding.length > FEW;
			const told: Item[] = [];
			let failures = 0;
			for (const item of items) {
				try {
					const topic = item.topic_id === null ? undefined : await this.#desk.topic(item.topic_id);
					const shown = await this.post(
						topic ?? (await this.#desk.fixedTopic("question")),
						await this.card(await this.#withDetail(item)),
						together || !sounding.includes(item),
					);
					if (shown) await this.#desk.setCard(item.id, shown.home, shown.ref);
					if (item.kind === "note" && topic) await this.#desk.closeItem(item.id, "done", say().cards.filed);
					if (shown && sounding.includes(item)) told.push(item);
				} catch (error) {
					log("desk.post_failed", { error: errorKind(error) }); // stays unshown, so the next round tries again
					if (++failures === 3) break;
				}
			}
			if (together && told.length > 0) await this.summarise(told, now);
		});
		this.#showing = round.catch(() => {});
		return round;
	}

	/** One message with a sound about several requests. */
	async summarise(waiting: Item[], now: Date): Promise<void> {
		const words = say().cards;
		const topics = new Set(waiting.map((i) => i.topic_id));
		const only = topics.size === 1 ? waiting[0]!.topic_id : null;
		const topic = (only && (await this.#desk.topic(only))) || (await this.#desk.fixedTopic("question"));
		const shown = waiting.slice(0, 20);
		const text = shown.map(
			(i) => `R${i.id}. ${ICONS[i.kind]} ${i.summary}\n${words.waitingLine(i.asked_by, waited(i.created_at, now))}`,
		);
		if (!this.#o.board.hasBoard) return this.#o.notify(`${words.waiting(waiting.length)}\n\n${text.join("\n\n")}`);
		const more = waiting.length > shown.length ? `\n\n${words.more(waiting.length - shown.length)}` : "";
		const single = shown.length === 1 ? shown[0] : undefined;
		await this.post(
			topic,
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
