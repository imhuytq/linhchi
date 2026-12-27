/** Slack messages that a text links to. */
export const linkedMessages = (text: string) =>
	[...text.matchAll(/slack\.com\/archives\/([CDG][A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?thread_ts=(\d{10}\.\d{6}))?/g)].map(
		(m) => ({
			channel: m[1]!,
			ts: `${m[2]}.${m[3]}`,
			thread: m[4] ?? null,
		}),
	);

/** Slack's markup as plain text. `names`: people mentioned. */
export function plainText(text: string, names: ReadonlyMap<string, string>): string {
	return text
		.replace(/<@(\w+)(?:\|[^>]*)?>/g, (_, id: string) => `@${names.get(id) ?? id}`)
		.replace(/<#\w+\|([^>]*)>/g, "#$1")
		.replace(/<!(?:subteam\^\w+\|)?([^>|]*)(?:\|[^>]*)?>/g, "@$1")
		.replace(/<((?:https?|mailto):[^>|]+)\|([^>]*)>/g, (_, url: string, label: string) =>
			url === label ? url : `${label} (${url})`,
		)
		.replace(/<((?:https?|mailto):[^>]+)>/g, "$1")
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&amp;", "&");
}

/** A reaction that means "done" or "yes". Seeing it (👀) or laughing is no answer. */
const ANSWERS = new Set([
	"white_check_mark",
	"heavy_check_mark",
	"ballot_box_with_check",
	"+1",
	"thumbsup",
	"ok_hand",
	"ok",
	"done",
	"approved",
	"lgtm",
	"merged",
	"no_entry",
	"-1",
	"x",
]);
export const isAnswer = (reaction: string) => ANSWERS.has(reaction.split("::")[0]!);
