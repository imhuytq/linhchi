import { say } from "../i18n/say.ts";
import type { BoardCard } from "../plugin.ts";
import { pullsOf, refsIn } from "../refs.ts";
import type { DeskStore, Item, Place, Topic } from "./desk-store.ts";
import { at, byOthers, type Line } from "./reader.ts";
import type { Matter, RequestKind } from "./triage.ts";
import { firstReminder } from "./worktime.ts";

/** Turns the model's labels into requests, notes and topics. */
export async function file(
	desk: DeskStore,
	input: {
		place: Place;
		/** What the service is called, and the conversation. */
		service: string;
		label: string;
		lines: Line[];
		matters: Matter[];
		open: Item[];
		topics: Topic[];
		past: Item[];
		now: Date;
	},
): Promise<{ changed: { item: Item; card?: BoardCard }[]; added: number }> {
	const { place, service, label, lines, matters, topics, past, now } = input;
	const open = [...input.open];
	const changed: { item: Item; card?: BoardCard }[] = [];
	const started = new Map<string, number>();
	let added = 0;
	const others = lines.some((l) => l.isNew && byOthers(l));

	/** News of a request that is open already. */
	const update = async (known: Item, m: Matter, refs: string[]) => {
		let item = await desk.updateItem(known.id, { ...m, refs, unclear: m.unclear && refs.length === 0 });
		if (item && known.waits_on === "them" && m.waiting && others)
			item = await desk.handBack(known.id, firstReminder(known.kind, known.urgent, now));
		else if (item && m.waitsOnThem) item = await desk.waitOnThem(known.id);
		// A pull request that came later may show where the request belongs. What the owner chose stays.
		const topicId = await desk.topicOfRefs(refs);
		const old = known.topic_id === null ? undefined : await desk.topic(known.topic_id);
		if (item && topicId && old?.fixed) item = await desk.moveItem(known.id, topicId);
		if (!item) return;
		open[open.findIndex((i) => i.id === known.id)] = item;
		if (item.card_ref) changed.push({ item });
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
				const item = await desk.closeItem(known.id, "done", say().outcomes.settled(service, m.result));
				if (item) changed.push({ item });
			} else await update(known, m, refs);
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
			await update(twin, m, refs);
			continue;
		}

		// What is certain comes first: the same pull request or issue, then the same thread. Then the model's opinion.
		const isTopic = (id: number | undefined) => topics.some((t) => t.id === id);
		let topicId = (await desk.topicOfRefs(refs)) ?? place.topic_id ?? undefined;
		if (!topicId && m.fit === "old" && isTopic(m.topic)) topicId = m.topic;
		if (!topicId && m.fit === "new" && m.title) {
			const name = m.title.toLowerCase();
			topicId = started.get(name) ?? topics.find((t) => t.title.toLowerCase() === name)?.id;
			topicId ??= (await desk.createTopic(m.title, m.about)).id;
			started.set(name, topicId);
		}
		const candidates = m.fit === "unsure" ? [...new Set(m.candidates)].filter(isTopic) : [];
		if (topicId) {
			await desk.touchTopic(topicId, m.fit === "old" || m.fit === "new" ? m.about : "");
			await desk.bind(refs, place.key, topicId);
		} else if (candidates.length < (m.waiting ? 1 : 2)) {
			if (!m.waiting) continue;
			topicId = (await desk.fixedTopic(m.kind as RequestKind)).id;
		}
		const kind = m.waiting ? m.kind : "note";
		const item = await desk.addItem({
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
			remind_at: firstReminder(kind, m.urgent, now),
			created_at: at(source.message.ts),
			basis: m.basis,
			unclear: m.waiting && m.unclear && refs.length === 0,
			ask_back: m.askBack,
			aliases: m.aliases,
			related: m.waiting && past.some((i) => i.id === m.like) ? m.like! : null,
		});
		if (kind !== "note") open.push(item);
		added++;
	}
	return { changed, added };
}

/** Stands in for an answer that could not be understood. */
export const unread = (place: string): Matter => ({
	fit: "quick",
	kind: "question",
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
	messages: [],
	object: [],
	basis: "",
	unclear: false,
	askBack: "",
	aliases: "",
	result: "",
	like: undefined,
});
