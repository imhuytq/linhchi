import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import type { Cards } from "./cards.ts";
import type { DeskStore, Item } from "./desk-store.ts";
import type { Pulls } from "./pulls.ts";
import { pullsOf, type Replies } from "./replies.ts";
import { isGone, type Slack, type SlackMessage } from "./slack.ts";
import { isAnswer } from "./triage.ts";
import { isWorkTime, nextReminder, workTime } from "./worktime.ts";

const MINUTE = 60_000;
/** The owner reviews on GitHub, where nothing tells us; the rest is mostly settled on Slack, which is read anyway. */
const RECHECK_REVIEWS = 5 * MINUTE;
const RECHECK = 60 * MINUTE;

export interface RemindersOptions {
	desk: DeskStore;
	slack: Slack;
	pulls?: Pulls | undefined;
	cards: Cards;
	replies: Replies;
}

/** Closes requests that the owner has answered elsewhere, and reminds of the others. */
export class Reminders {
	readonly #o: RemindersOptions;
	readonly #desk: DeskStore;
	constructor(options: RemindersOptions) {
		this.#o = options;
		this.#desk = options.desk;
	}

	/** Why a request needs nothing more from the owner, or undefined. Rejects when Slack cannot be asked. */
	async #settled(item: Item): Promise<string | undefined> {
		const { slack, pulls } = this.#o;
		let message: SlackMessage | undefined;
		try {
			message = await slack.message(item.channel, item.message_ts, item.thread_ts);
			if (!message) return say().outcomes.deleted;
		} catch (error) {
			if (!isGone(error)) throw error;
		}
		const { id: me } = await slack.me();
		if (message?.reactions?.some((r) => isAnswer(r.name) && r.users?.includes(me))) return say().outcomes.reaction;
		const refs = pullsOf(item.refs);
		if (!["review", "ops"].includes(item.kind) || refs.length === 0 || !pulls) return undefined;
		try {
			const reasons = await Promise.all(refs.map((r) => pulls.settled(r, item.created_at, item.kind === "review")));
			return reasons.every(Boolean) ? reasons.join(", ") : undefined;
		} catch (error) {
			log("slack.pull_unknown", { error: errorKind(error) }); // remind rather than stay silent
			return undefined;
		}
	}

	/** Closes the request if it is settled. True when it is still open. */
	async #stillOpen(item: Item): Promise<boolean> {
		const reason = await this.#settled(item);
		await this.#desk.markChecked(item.id);
		if (!reason) return true;
		const closed = await this.#desk.closeItem(item.id, "done", reason);
		if (closed) await this.#o.cards.refresh(closed);
		return false;
	}

	async recheck(now: Date): Promise<void> {
		const ago = (ms: number) => new Date(now.getTime() - ms);
		for (const item of await this.#desk.uncheckedItems(ago(RECHECK), ago(RECHECK_REVIEWS), 5)) {
			if ((await this.#stillOpen(item)) && item.kind === "review") await this.#o.replies.noticeOwn(item);
		}
	}

	async remind(now: Date): Promise<void> {
		if ((await this.#desk.dueItems(now)).length === 0) return;
		const waiting: Item[] = [];
		// What is due soon comes along, so that it does not need a message of its own.
		for (const item of await this.#desk.dueItems(new Date(now.getTime() + 10 * MINUTE))) {
			if (!item.urgent && !isWorkTime(now)) await this.#desk.setReminder(item.id, workTime(now), item.reminders);
			else if (await this.#stillOpen(item)) waiting.push(item);
		}
		if (waiting.length === 0) return;
		await this.#o.cards.summarise(waiting, now);
		for (const i of waiting) {
			const count = i.reminders + 1;
			await this.#desk.setReminder(i.id, nextReminder(i.kind, i.urgent, count, now), count);
		}
		log("slack.reminded", { requests: waiting.length });
	}
}
