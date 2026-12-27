import type { CodeHosts } from "../accounts/code-hosts.ts";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import { type Inbox, type InboxMessage, PlaceGone } from "../plugin.ts";
import { pullsOf } from "../refs.ts";
import type { Cards } from "./cards.ts";
import type { DeskStore, Item } from "./desk-store.ts";
import type { Replies } from "./replies.ts";
import { isWorkTime, nextReminder, workTime } from "./worktime.ts";

const MINUTE = 60_000;
/** The owner reviews elsewhere, where nothing tells us; the rest is mostly settled where it was asked, which is read anyway. */
const RECHECK_REVIEWS = 5 * MINUTE;
const RECHECK = 60 * MINUTE;

export interface RemindersOptions {
	desk: DeskStore;
	inbox(account: string): Inbox | undefined;
	code: Pick<CodeHosts, "for">;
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

	/** Why a request needs nothing more from the owner, or undefined. Rejects when the service cannot be asked. */
	async #settled(item: Item): Promise<string | undefined> {
		const inbox = this.#o.inbox(item.account);
		let message: InboxMessage | undefined;
		if (inbox)
			try {
				message = await inbox.message(item.channel, item.message_ts, item.thread_ts);
				if (!message) return say().outcomes.deleted(inbox.service);
			} catch (error) {
				if (!(error instanceof PlaceGone)) throw error;
			}
		if (message?.answered) return say().outcomes.reaction(inbox!.service);
		const refs = pullsOf(item.refs);
		if (!["review", "ops"].includes(item.kind) || refs.length === 0) return undefined;
		try {
			const reasons = await Promise.all(
				refs.map(async (r) => (await this.#o.code.for(r))?.settled(r, item.created_at, item.kind === "review")),
			);
			return reasons.every(Boolean) ? reasons.join(", ") : undefined;
		} catch (error) {
			log("desk.pull_unknown", { error: errorKind(error) }); // remind rather than stay silent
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
		log("desk.reminded", { requests: waiting.length });
	}
}
