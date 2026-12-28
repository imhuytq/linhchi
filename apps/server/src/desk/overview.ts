import type { ClosedRequest, DeskButton, RequestInfo, TopicInfo } from "@linhchi/api";
import type { Cards } from "./cards.ts";
import type { DeskStore, Item, OpenTopic } from "./desk-store.ts";

export const topicInfo = (t: OpenTopic): TopicInfo => ({
	id: t.id,
	title: t.title,
	about: t.about,
	thread: t.thread_id!,
	closed: t.state === "closed",
	activeAt: t.active_at.toISOString(),
	open: t.open,
	news: t.news,
});

/** The same as the cards show, in parts, for a screen that lays them out itself. The buttons are those of the card. */
export function requests(desk: DeskStore, cards: Cards): Promise<RequestInfo[]> {
	const waiting = desk.waiting().slice(0, 200);
	return Promise.all(waiting.map((item) => request(desk, cards, item)));
}

async function request(desk: DeskStore, cards: Cards, item: Item): Promise<RequestInfo> {
	const [card, reviews, drafts] = await Promise.all([
		cards.card(item),
		desk.openReviews(item.id),
		desk.shownDrafts(item.id),
	]);
	// A card changes itself to show other channels; a screen asks for them and shows them beside it.
	const buttons = (card.buttons ?? []).flat().filter((b) => !/^item:(move|back):/.test(b.data));
	return {
		id: item.id,
		topic: desk.isInChannel(item.topic_id) ? item.topic_id : null,
		unsure: item.candidates.length > 0,
		kind: item.kind,
		urgent: item.urgent,
		summary: item.summary,
		detail: item.detail,
		excerpt: item.excerpt,
		from: item.asked_by,
		place: item.place_label,
		at: item.created_at.toISOString(),
		waitsOn: item.waits_on,
		promised: item.promised,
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
	const item = desk.item(id);
	if (item?.state !== "open") return [];
	return (await cards.choices(item)).flat().filter((b) => b.data.startsWith("item:to:"));
}

/** What was settled or only noted in a channel, or in the main conversation. */
export const recent = (desk: DeskStore, cards: Cards, topicId: number): Promise<ClosedRequest[]> =>
	Promise.all(
		desk.recent(topicId, 30).map(async (i) => ({
			id: i.id,
			kind: i.kind,
			summary: i.summary,
			detail: i.detail,
			excerpt: i.excerpt,
			from: i.asked_by,
			place: i.place_label,
			at: i.created_at.toISOString(),
			closedAt: i.closed_at?.toISOString() ?? null,
			done: i.state !== "dropped",
			outcome: i.kind === "note" ? "" : (i.outcome ?? ""),
			links: await cards.links(i),
		})),
	);
