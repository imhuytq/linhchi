import type { Classify, Image } from "../engine/ask.ts";
import { say } from "../i18n/say.ts";
import { log } from "../log.ts";
import { hideSecrets } from "../text.ts";
import { when } from "../time.ts";
import type { Item, Place, Topic } from "./desk-store.ts";
import type { Slack, SlackMessage } from "./slack.ts";
import {
	linkedMessages,
	type Matter,
	parseLook,
	parseTriage,
	plainText,
	triagePrompt,
	triageRequest,
} from "./triage.ts";

export interface Line {
	message: SlackMessage;
	isNew: boolean;
	mine: boolean;
	/** The message, the names of its files, and what it passes on or links to. */
	text: string;
	author: string;
}
interface Knowledge {
	open: Item[];
	settled: Item[];
	past: Item[];
	topics: Topic[];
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

export const byOthers = (l: Line) => !l.mine && !l.message.bot_id;
export const at = (ts: string) => new Date(Number(ts) * 1000);

/** Reads a conversation the way the owner would: what was said, what it points to, and more of both when that is not enough. */
export class Reader {
	readonly #slack: Slack;
	readonly #classify: Classify;

	constructor(slack: Slack, classify: Classify) {
		this.#slack = slack;
		this.#classify = classify;
	}

	/** What is new in a place, after some context. `until`: how far the lines go. */
	async lines(place: Place, context = NEAR): Promise<{ lines: Line[]; until: string }> {
		const slack = this.#slack;
		const { id: me } = await slack.me();
		const from = String(Number(place.handled_ts) - context.seconds);
		const kept = ["thread_broadcast", "file_share", "me_message", "bot_message"];
		const all = (await slack.read(place.channel, place.thread_ts, from)).filter(
			(m) => !m.subtype || kept.includes(m.subtype),
		);
		const firstNew = all.findIndex((m) => m.ts > place.handled_ts);
		if (firstNew < 0) return { lines: [], until: place.latest_ts };
		const start = Math.max(firstNew - context.messages, 0);
		const end = firstNew + MAX_NEW;
		const window = all.slice(start, end);
		const last = window.at(-1)!.ts;
		const until = end >= all.length && last < place.latest_ts ? place.latest_ts : last;
		if (place.thread_ts && start > 0) window.unshift(all[0]!); // what the thread is about

		const mentioned = window.flatMap((m) => [...(m.text ?? "").matchAll(/<@(\w+)/g)].map((x) => x[1]!));
		const names = await this.#names([...mentioned, ...window.flatMap((m) => m.user ?? [])]);
		const lines = window.map((message): Line => {
			const bot = !!message.bot_id;
			const text = hideSecrets(plainText(message.text ?? "", names)).slice(0, bot ? 400 : 1500);
			return {
				message,
				isNew: message.ts > place.handled_ts,
				mine: message.user === me,
				text: [text, ...this.#enclosed(message, names)].join(" ").toWellFormed(),
				author: `${bot ? "(bot) " : ""}${(message.user && names.get(message.user)) || say().messages.unknown}`,
			};
		});
		await this.#follow(lines);
		return { lines, until };
	}

	async #names(ids: string[]): Promise<Map<string, string>> {
		const load = async (id: string) => [id, await this.#slack.person(id).catch(() => id)] as const;
		return new Map(await Promise.all([...new Set(ids)].map(load)));
	}

	/** Files by name, and messages passed on. */
	#enclosed(message: SlackMessage, names: ReadonlyMap<string, string>): string[] {
		const words = say().messages;
		const files = (message.files ?? []).slice(0, 5).map((f) => {
			const kind = f.mimetype?.startsWith("image/") ? words.image : words.file;
			return `[${kind}: ${hideSecrets(f.name ?? words.noName).slice(0, 100)}]`;
		});
		const passed = (message.attachments ?? []).slice(0, 3).flatMap((a) => {
			const text = hideSecrets(plainText([a.title, a.text ?? a.fallback].filter(Boolean).join(": "), names));
			return text ? [words.quoted(a.author_name ?? "", text.slice(0, 500))] : [];
		});
		return [...files, ...passed];
	}

	/** Adds the Slack messages that new lines link to. */
	async #follow(lines: Line[]): Promise<void> {
		let left = 3;
		for (const line of lines.filter((l) => l.isNew && !l.message.attachments?.length)) {
			for (const link of linkedMessages(line.text)) {
				if (left-- <= 0) return;
				const message = await this.#slack.message(link.channel, link.ts, link.thread).catch(() => undefined);
				if (!message?.text) continue;
				const names = await this.#names(message.user ? [message.user] : []);
				const text = hideSecrets(plainText(message.text, names)).slice(0, 500);
				const { linked, unknown } = say().messages;
				line.text += ` ${linked(names.get(message.user ?? "") ?? unknown, text)}`.toWellFormed();
			}
		}
	}

	/**
	 * Asks the model what the new lines are about. It may ask to see older messages or pictures, which code then fetches
	 * from this conversation only. `matters` is undefined when the answer could not be understood. They refer to the
	 * returned `lines`.
	 */
	async matters(
		place: Place,
		lines: Line[],
		known: Knowledge,
		now: Date,
		called: () => void,
	): Promise<{ matters: Matter[] | undefined; lines: Line[] }> {
		const pictures: { ts: string; image: Image }[] = [];
		let note = "";
		for (let call = 1; ; call++) {
			const mayLook = call < MAX_CALLS;
			const shown = pictures.map((p) => lines.findIndex((l) => l.message.ts === p.ts) + 1);
			const seen = shown.length > 0 ? `The pictures belong to messages ${shown.join(", ")}.` : "";
			const request = await this.#request(place, lines, known, now, mayLook, [seen, note].filter(Boolean).join(" "));
			called();
			const answer = await this.#classify(
				triagePrompt(),
				request,
				pictures.map((p) => p.image),
			);
			const look = mayLook ? parseLook(answer) : undefined;
			if (!look) return { matters: parseTriage(answer), lines };
			log("slack.look", { older: look.older, images: look.images.length });
			note = "";
			for (const n of look.images) {
				const message = lines[n - 1]?.message;
				const images = await Promise.all((message?.files ?? []).slice(0, 2).map((f) => this.#slack.image(f)));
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

	async #request(place: Place, lines: Line[], known: Knowledge, now: Date, mayLook: boolean, note: string) {
		const { id: me } = await this.#slack.me();
		return triageRequest({
			me: await this.#slack.person(me),
			now: when(now),
			place: known.label,
			isThread: place.thread_ts !== null,
			threadTopic: place.topic_id,
			topics: known.topics,
			requests: known.open.slice(-40).map((i) => ({
				id: i.id,
				text:
					`[${i.kind}]${i.waits_on === "them" ? "[waiting for them]" : ""} ` +
					`${i.asked_by}, ${i.place_label}: ${i.summary} ${i.refs.join(" ")}`,
			})),
			settled: known.settled.map((i) => `${i.summary} (${i.outcome})`),
			past: known.past.map((i) => ({
				id: i.id,
				text: `${when(i.created_at)}, ${i.asked_by}: ${i.summary} (${i.outcome})`,
			})),
			habits: known.habits,
			corrections: known.corrections,
			messages: lines.map((l) => {
				const reactions = l.message.reactions?.filter((r) => r.users?.includes(me)).map((r) => r.name) ?? [];
				const seen = reactions.length > 0 ? ` (the owner reacted: ${reactions.join(", ")})` : "";
				return { isNew: l.isNew, text: `[${when(at(l.message.ts))}] ${l.author}: ${l.text}${seen}` };
			}),
			mayLook,
			note,
		});
	}
}
