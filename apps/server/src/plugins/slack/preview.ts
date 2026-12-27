import { Refusal } from "../../plugin.ts";
import { words as texts } from "./words.ts";

const TEXT_KEYS = ["text", "message", "markdown_text", "content"];
const CHANNEL_KEYS = ["channel_id", "channel", "conversation_id"];
const OTHER_KEYS = ["thread_ts", "reply_broadcast", "unfurl_app_links"];
const BROADCAST = /<!(?:here|channel|everyone|subteam)|@(?:here|channel|everyone)\b/i;

/** Where a call of the sending tool would write to. */
export const destination = (args: Record<string, unknown>): string | undefined => {
	const found = CHANNEL_KEYS.map((k) => args[k]).find((v) => typeof v === "string");
	return found as string | undefined;
};

/** The one argument that is present among several possible names. Two would leave one of them off the card. */
function only(args: Record<string, unknown>, keys: string[]): string {
	const present = keys.filter((k) => args[k] !== undefined && args[k] !== null);
	const value = present.length === 1 ? args[present[0]!] : undefined;
	if (typeof value !== "string" || !value.trim())
		throw new Refusal("Not sent: exactly one destination and one text are needed.");
	return value;
}

/** Card for a Slack message: one plain message to one place, shown word for word. */
export function slackPreview(account: string, describe: (channel: string) => Promise<string>) {
	return async (args: Record<string, unknown>): Promise<string> => {
		const text = only(args, TEXT_KEYS);
		const channel = only(args, CHANNEL_KEYS);
		const known = [...TEXT_KEYS, ...CHANNEL_KEYS, ...OTHER_KEYS];
		if (text.length > 4000) throw new Refusal("Not sent: longer than 4000 characters.");
		if (BROADCAST.test(text)) throw new Refusal("Not sent: it mentions a whole channel.");
		if (Object.keys(args).some((k) => !known.includes(k)) || args.reply_broadcast)
			throw new Refusal("Not sent: only one plain message is allowed.");
		const thread = args.thread_ts;
		if (thread && !/^\d{10}\.\d{6}$/.test(String(thread))) throw new Refusal("Not sent: thread_ts is not valid.");
		const words = texts().send;
		return [
			words.title,
			words.account(account),
			words.to(await describe(channel)),
			words.thread(thread ? String(thread) : ""),
			words.text,
			text,
		].join("\n");
	};
}

/** Name of a Slack channel or person. The ID is always shown; a failed lookup says so instead of guessing. */
export function slackNames(token: string, fetchFn: typeof fetch = fetch) {
	const call = async (method: string, query: Record<string, string>) => {
		const response = await fetchFn(`https://slack.com/api/${method}?${new URLSearchParams(query)}`, {
			headers: { authorization: `Bearer ${token}` },
			redirect: "error",
			signal: AbortSignal.timeout(5000),
		});
		const body = await response.json();
		if (!body.ok) throw new Error("Slack lookup failed");
		return body;
	};
	const person = async (id: string) => {
		const { user } = await call("users.info", { user: id });
		return texts().send.dm(user.real_name || user.name);
	};
	return async (id: string): Promise<string> => {
		const words = texts().send;
		try {
			if (/^[UW][A-Z0-9]{8,}$/.test(id)) return `${await person(id)} (${id})`;
			if (!/^[CDG][A-Z0-9]{8,}$/.test(id)) throw new Error("unknown id");
			const { channel } = await call("conversations.info", { channel: id });
			if (channel.is_im) return `${await person(channel.user)} (${id})`;
			const kind = channel.is_mpim ? words.groupDm : channel.is_private ? words.privateChannel : words.publicChannel;
			return `#${channel.name} (${kind}, ${id})${channel.is_ext_shared ? ` · ${words.external}` : ""}`;
		} catch {
			return words.unknown(id);
		}
	};
}
