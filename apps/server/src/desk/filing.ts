import { say } from "../i18n/say.ts";
import type { BoardCard } from "../plugin.ts";
import { pullsOf, refsIn } from "../refs.ts";
import type { DeskStore, Item, Place, Topic } from "./desk-store.ts";
import { at, byOthers, type Line } from "./reader.ts";
import type { Matter } from "./triage.ts";
import { firstReminder, nextReminder } from "./worktime.ts";

/** Turns the model's labels into requests and notes, each in its channel or in the main conversation. */
export function file(
	desk: DeskStore,
	input: {
		place: Place;
		/** What the service is called, and the conversation. */
		service: string;
		label: string;
		lines: Line[];
		matters: Matter[];
		open: Item[];
		/** Channels and ideas. */
		topics: Topic[];
		past: Item[];
		now: Date;
	},
): { changed: { item: Item; card?: BoardCard }[]; added: number } {
	const { place, service, label, lines, matters, topics, past, now } = input;
	const open = [...input.open];
	const changed: { item: Item; card?: BoardCard }[] = [];
	const started = new Map<string, number>();
	/** Counted once for each reading, however many messages it took to say it. */
	const mentioned = new Map<number, string>();
	let added = 0;
	const others = lines.some((l) => l.isNew && byOthers(l));
	const answered = lines.some((l) => l.isNew && l.message.mine);

	const isTopic = (id: number | undefined) => topics.some((t) => t.id === id);
	const isChannel = (id: number | null | undefined) => topics.some((t) => t.id === id && t.state === "open");
	/** The channel that the model chose. */
	const chosen = (m: Matter) => (m.fit === "old" && isChannel(m.topic) ? m.topic : undefined);

	/** News of a request that is open already. */
	const update = (known: Item, m: Matter, refs: string[]) => {
		let item = desk.updateItem(known.id, { ...m, refs, unclear: m.unclear && refs.length === 0 });
		if (item && known.waits_on === "them" && m.waiting && others)
			item = desk.handBack(known.id, firstReminder(known.kind, known.urgent, now));
		else if (item && m.waitsOnThem) item = desk.waitOnThem(known.id);
		else if (item && m.promised && answered) item = desk.promise(known.id, nextReminder(false, 0, now));
		// A pull request that came later may show where the request belongs. What is in a channel already stays there.
		const linked = desk.topicOfRefs(refs);
		// Nobody chose the idea that it was filed under, so a channel that fits goes before it.
		const better = known.topic_id !== null && !isChannel(linked) ? chosen(m) : undefined;
		const topicId = better ?? linked;
		if (item && topicId && topicId !== known.topic_id && !desk.isInChannel(known.topic_id)) {
			item = desk.moveItem(known.id, topicId);
			if (item && better) desk.bind(item.refs, item.place_key, better);
		}
		if (item?.topic_id) mentioned.set(item.topic_id, "");
		if (!item) return;
		open[open.findIndex((i) => i.id === known.id)] = item;
		const copy = desk.copies.get(`item:${known.id}`);
		const isShown = [item.card_ref, copy?.ref].includes(known.card_ref);
		if (isShown) changed.push({ item });
		else if (known.card_ref) changed.push({ item: known, card: { text: say().cards.resent(item.summary) } });
	};

	for (const m of matters) {
		// The messages about it first: the one who asks speaks there. What they mean may stand elsewhere.
		const about = m.messages.flatMap((n) => lines[n - 1] ?? []);
		const object = m.object.flatMap((n) => lines[n - 1] ?? []);
		const refs = refsIn([...about, ...object].map((l) => l.text).join("\n"));
		const known = open.find((i) => i.id === m.request);
		if (known) {
			if (m.settled) {
				const item = desk.closeItem(known.id, "done", say().outcomes.settled(service, m.result));
				if (item) changed.push({ item });
			} else update(known, m, refs);
			continue;
		}
		if (m.fit === "skip" || !others) continue;
		const source =
			about.find((l) => byOthers(l) && l.isNew) ??
			about.find(byOthers) ??
			lines.findLast((l) => byOthers(l) && l.isNew);
		if (!source) continue;
		if (about.length + object.length === 0) refs.push(...refsIn(source.text));

		const pulls = pullsOf(refs);
		const twin = m.waiting && open.find((i) => i.kind === m.kind && pullsOf(i.refs).some((p) => pulls.includes(p)));
		if (twin) {
			update(twin, m, refs);
			continue;
		}

		// What is certain comes first: the same pull request or issue, then the same thread. Then the model's opinion.
		// But the owner made the channels, and nobody the ideas: any channel goes before an idea.
		const name = m.fit === "new" ? m.title.toLowerCase() : "";
		const fitting = [
			desk.topicOfRefs(refs),
			place.topic_id ?? undefined,
			m.fit === "old" && isTopic(m.topic) ? m.topic : undefined,
			name ? (started.get(name) ?? topics.find((t) => t.title.toLowerCase() === name)?.id) : undefined,
		].filter((id) => id !== undefined);
		let topicId = fitting.find(isChannel) ?? fitting[0];
		if (!topicId && name) {
			topicId = desk.addIdea(m.title, m.about).id;
			started.set(name, topicId);
		}
		const candidates = m.fit === "unsure" ? [...new Set(m.candidates)].filter(isTopic) : [];
		if (topicId) {
			mentioned.set(topicId, m.fit === "old" || m.fit === "new" ? m.about : "");
			desk.bind(refs, place.key, topicId);
		} else if (!m.waiting && candidates.length < 2) continue; // of no interest where everything comes together
		const kind = m.waiting ? m.kind : "note";
		const promised = m.promised && answered && kind !== "note";
		const item = desk.addItem({
			topic_id: topicId ?? null,
			kind,
			title: m.title || m.summary.slice(0, 60).toWellFormed() || say().filing.untitled(service),
			summary: m.summary || source.text.slice(0, 200),
			ask: m.waiting ? m.ask : "",
			excerpt: [source, ...object.filter((l) => l !== source).slice(0, 1)]
				.map((l) => l.text.slice(0, 400))
				.join("\n↳ ")
				.toWellFormed(),
			asked_by: source.author,
			place_key: place.key,
			place_label: label,
			account: place.account,
			channel: place.channel,
			thread_ts: place.thread_ts,
			message_ts: source.message.ts,
			refs,
			candidates: topicId ? [] : candidates,
			urgent: m.urgent && m.waiting,
			remind_at: promised ? nextReminder(false, 0, now) : firstReminder(kind, m.urgent, now),
			created_at: at(source.message.ts),
			basis: m.basis,
			unclear: m.waiting && m.unclear && refs.length === 0,
			ask_back: m.reply,
			aliases: m.aliases,
			related: m.waiting && past.some((i) => i.id === m.like) ? m.like! : null,
		});
		if (kind !== "note") open.push(promised ? (desk.promise(item.id, item.remind_at) ?? item) : item);
		added++;
	}
	for (const [id, about] of mentioned) desk.mention(id, about);
	return { changed, added };
}

/** Stands in for an answer that could not be understood. */
export const unread = (place: string): Matter => ({
	fit: "quick",
	kind: "request",
	waiting: true,
	urgent: false,
	topic: undefined,
	candidates: [],
	request: undefined,
	settled: false,
	title: say().filing.unreadTitle,
	about: "",
	summary: say().filing.unread(place),
	ask: "",
	waitsOnThem: false,
	promised: false,
	messages: [],
	object: [],
	basis: "",
	unclear: false,
	reply: "",
	aliases: "",
	result: "",
	like: undefined,
});
