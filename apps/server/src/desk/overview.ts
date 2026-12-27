import type { DeskButton, DeskInfo, RequestInfo, TopicDetail, TopicInfo } from "@linhchi/api";
import type { Cards } from "./cards.ts";
import type { DeskStore, Item, OpenTopic } from "./desk-store.ts";

const topicInfo = (t: OpenTopic): TopicInfo => ({
	id: t.id,
	title: t.title,
	about: t.about,
	fixed: t.fixed !== null,
	closed: t.closed,
	activeAt: t.active_at.toISOString(),
	open: t.open,
});

/** The same as the cards show, in parts, for a screen that lays them out itself. The buttons are those of the card. */
export async function overview(desk: DeskStore, cards: Cards): Promise<Omit<DeskInfo, "on">> {
	const [topics, items] = await Promise.all([desk.openTopics(), desk.waiting()]);
	const requests = await Promise.all(items.slice(0, 200).map((item) => request(desk, cards, item)));
	return { topics: topics.map(topicInfo), requests };
}

async function request(desk: DeskStore, cards: Cards, item: Item): Promise<RequestInfo> {
	const [card, reviews, drafts] = await Promise.all([
		cards.card(item),
		desk.openReviews(item.id),
		desk.shownDrafts(item.id),
	]);
	// A card changes itself to show other topics; a screen asks for them and shows them beside it.
	const buttons = (card.buttons ?? []).flat().filter((b) => !/^item:(move|back):/.test(b.data));
	return {
		id: item.id,
		topic: item.topic_id,
		kind: item.kind,
		urgent: item.urgent,
		summary: item.summary,
		detail: item.detail,
		excerpt: item.excerpt,
		from: item.asked_by,
		place: item.place_label,
		at: item.created_at.toISOString(),
		waitsOn: item.waits_on,
		basis: item.basis,
		unclear: item.unclear,
		ask: item.ask,
		reviewing: reviews.map((r) => r.ref),
		links: card.links ?? [],
		buttons,
		drafts: drafts.map(({ id, intro, text }) => ({ id, intro, text })),
	};
}

/** Where a request could go instead. */
export async function choices(desk: DeskStore, cards: Cards, id: number): Promise<DeskButton[]> {
	const item = await desk.item(id);
	if (item?.state !== "open") return [];
	return (await cards.choices(item)).flat().filter((b) => b.data.startsWith("item:to:"));
}

export async function topicDetail(
	desk: DeskStore,
	id: number,
	threadAt: (home: string) => Promise<string>,
): Promise<TopicDetail | undefined> {
	const topic = await desk.openTopic(id);
	if (!topic) return undefined;
	const recent = await desk.recent(id, 30);
	return {
		topic: topicInfo(topic),
		thread: topic.home && (await threadAt(topic.home)),
		recent: recent.map((i) => ({
			id: i.id,
			summary: i.summary,
			from: i.asked_by,
			at: i.created_at.toISOString(),
			done: i.state === "done",
			outcome: i.outcome ?? "",
		})),
	};
}
