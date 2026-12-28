import type { Classify } from "../engine/ask.ts";
import { say } from "../i18n/say.ts";
import { log } from "../log.ts";
import type { Image, Inbox, InboxMessage } from "../plugin.ts";
import { hideSecrets } from "../text.ts";
import { when } from "../time.ts";
import type { Item, Place, Topic } from "./desk-store.ts";
import {
	type Fact,
	type Matter,
	parseFacts,
	parseLook,
	parseTriage,
	type TriageInput,
	triagePrompt,
	triageRequest,
} from "./triage.ts";

export interface Line {
	message: InboxMessage;
	isNew: boolean;
	/** The message, the names of its files, and what it passes on or links to. */
	text: string;
	author: string;
}
export interface Knowledge {
	open: Item[];
	settled: Item[];
	/** Of this thread. */
	done: Item[];
	past: Item[];
	facts: string[];
	channels: Topic[];
	ideas: Topic[];
	habits: string[];
	corrections: string[];
	label: string;
}

const HOUR = 3600;
/** How much is read before what is new: at first, and when the model asks for more. */
const NEAR = { seconds: 6 * HOUR, messages: 15 };
const FAR = { seconds: 72 * HOUR, messages: 60 };
/** Read at once. The rest of a long exchange follows in the next round. */
const MAX_NEW = 80;
const MAX_CALLS = 3;

export const byOthers = (l: Line) => !l.message.mine && !l.message.bot;
export const at = (ts: string) => new Date(Number(ts) * 1000);

/**
 * Where a request was made, seen from the place that is read now: an answer is often written next to its thread.
 * `isHere`: its message is among those that are read. One from a thread can be sent to the chat as well.
 */
const whereOf = (item: Item, place: Place, isHere: boolean) => {
	if (item.account !== place.account || item.channel !== place.channel) return item.place_label;
	if (isHere && item.thread_ts && !place.thread_ts) return "in this chat, and in a thread of it";
	// A thread may have begun with it.
	if (place.thread_ts && [item.thread_ts, item.message_ts].includes(place.thread_ts)) return "in this thread";
	if (item.thread_ts) return `in ${place.thread_ts ? "another" : "a"} thread of this chat`;
	return place.thread_ts ? "in this chat, outside this thread" : "in this chat";
};

/** Reads a conversation the way the owner would: what was said, what it points to, and more of both when that is not enough. */
export class Reader {
	readonly #inbox: Inbox;
	readonly #classify: Classify;
	readonly #reviews: boolean;

	/** `reviews`: whether pull requests can be looked up. */
	constructor(inbox: Inbox, classify: Classify, reviews: boolean) {
		this.#inbox = inbox;
		this.#classify = classify;
		this.#reviews = reviews;
	}

	/** What is new in a place, after some context. `until`: how far the lines go. */
	async lines(place: Place, context = NEAR): Promise<{ lines: Line[]; until: string }> {
		const from = String(Number(place.handled_ts) - context.seconds);
		const all = await this.#inbox.read(place.channel, place.thread_ts, from);
		const firstNew = all.findIndex((m) => m.ts > place.handled_ts);
		if (firstNew < 0) return { lines: [], until: place.latest_ts };
		const start = Math.max(firstNew - context.messages, 0);
		const end = firstNew + MAX_NEW;
		const window = all.slice(start, end);
		const last = window.at(-1)!.ts;
		const until = end >= all.length && last < place.latest_ts ? place.latest_ts : last;
		if (place.thread_ts && start > 0) window.unshift(all[0]!); // what the thread is about

		const lines = window.map((message): Line => {
			const text = hideSecrets(message.text).slice(0, message.bot ? 400 : 1500);
			return {
				message,
				isNew: message.ts > place.handled_ts,
				text: [text, ...message.enclosed.map((e) => hideSecrets(e).slice(0, 600))].join(" ").toWellFormed(),
				author: `${message.bot ? "(bot) " : ""}${message.author || say().messages.unknown}`,
			};
		});
		await this.#follow(lines);
		return { lines, until };
	}

	/** Adds the messages that new lines link to. */
	async #follow(lines: Line[]): Promise<void> {
		let left = 3;
		for (const line of lines.filter((l) => l.isNew)) {
			for (const link of line.message.links) {
				if (left-- <= 0) return;
				const message = await this.#inbox.message(link.channel, link.ts, link.thread).catch(() => undefined);
				if (!message?.text) continue;
				const text = hideSecrets(message.text).slice(0, 500);
				const { linked, unknown } = say().messages;
				line.text += ` ${linked(message.author || unknown, text)}`.toWellFormed();
			}
		}
	}

	/**
	 * Asks the model what the new lines are about. It may ask to see older messages or pictures, which code then fetches
	 * from this conversation only. `matters` is undefined when the answer could not be understood. They refer to the
	 * returned `lines`. `hint`: what is known about them already.
	 */
	async matters(
		place: Place,
		lines: Line[],
		known: Knowledge,
		now: Date,
		called: () => void,
		hint = "",
	): Promise<{ matters: Matter[] | undefined; facts: Fact[]; lines: Line[] }> {
		const pictures: { ts: string; image: Image }[] = [];
		let note = "";
		for (let call = 1; ; call++) {
			const mayLook = call < MAX_CALLS;
			const shown = pictures.map((p) => lines.findIndex((l) => l.message.ts === p.ts) + 1);
			const seen = shown.length > 0 ? `The pictures belong to messages ${shown.join(", ")}.` : "";
			const request = triageRequest({
				...(await this.input(place, lines, known, now)),
				mayLook,
				note: [hint, seen, note].filter(Boolean).join(" "),
			});
			called();
			const answer = await this.#classify(
				triagePrompt(this.#inbox.service, this.#reviews),
				request,
				pictures.map((p) => p.image),
			);
			const look = mayLook ? parseLook(answer) : undefined;
			if (!look) return { matters: parseTriage(answer), facts: parseFacts(answer), lines };
			log("desk.look", { older: look.older, images: look.images.length });
			note = "";
			for (const n of look.images) {
				const message = lines[n - 1]?.message;
				const images = message ? await this.#inbox.images(place.channel, message.ts, place.thread_ts) : [];
				for (const image of images) if (image) pictures.push({ ts: message!.ts, image });
				if (!images.some(Boolean)) note = "Some pictures could not be opened.";
			}
			if (look.older) {
				const more = await this.lines(place, FAR);
				// Only what was there before: what came in since is for the next round.
				const last = lines.at(-1)!.message.ts;
				lines = more.lines.filter((l) => l.message.ts <= last);
			}
		}
	}

	/** All that a model needs to know to sort the lines. */
	async input(place: Place, lines: Line[], known: Knowledge, now: Date): Promise<TriageInput> {
		const shown = new Set(lines.map((l) => l.message.ts));
		/** Open requests whose own message is among the lines, by that message. */
		const here = new Map(
			known.open
				.filter((i) => i.account === place.account && i.channel === place.channel && shown.has(i.message_ts))
				.map((i) => [i.message_ts, i.id]),
		);
		return {
			service: this.#inbox.service,
			me: await this.#inbox.owner(),
			now: when(now),
			place: known.label,
			isThread: place.thread_ts !== null,
			threadTopic: place.topic_id,
			channels: known.channels,
			ideas: known.ideas,
			requests: known.open.slice(-40).map((i) => ({
				id: i.id,
				text:
					`[${i.kind}]${i.waits_on === "them" ? "[waiting for them]" : i.promised ? "[promised by the owner]" : ""} ` +
					`${i.asked_by}, ${when(i.created_at)}, ${whereOf(i, place, here.has(i.message_ts))}: ${i.summary} ${i.refs.join(" ")}`,
			})),
			settled: known.settled.map((i) => `${i.summary} (${i.outcome})`),
			done: known.done.map((i) => `${when(i.created_at)}, ${i.asked_by}: ${i.summary} → ${i.outcome}`),
			past: known.past.map((i) => ({
				id: i.id,
				text: `${when(i.created_at)}, ${i.asked_by}: ${i.summary} (${i.outcome})`,
			})),
			facts: known.facts,
			habits: known.habits,
			corrections: known.corrections,
			messages: lines.map((l) => {
				const { reactions } = l.message;
				const seen = reactions.length > 0 ? ` (the owner reacted: ${reactions.join(", ")})` : "";
				const request = here.get(l.message.ts);
				const mark = request ? `, this is R${request}` : "";
				return { isNew: l.isNew, text: `[${when(at(l.message.ts))}${mark}] ${l.author}: ${l.text}${seen}` };
			}),
			mayLook: false,
		};
	}
}
