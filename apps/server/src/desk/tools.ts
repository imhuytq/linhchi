import { say } from "../i18n/say.ts";
import type { Store } from "../store.ts";
import { line } from "../text.ts";
import { when } from "../time.ts";
import { type CatalogTool, textResult } from "../tools.ts";
import type { Desk } from "./desk.ts";
import type { DeskStore } from "./desk-store.ts";

const TITLE = 60;
const ABOUT = 300;
/** How much of a channel's conversation the model reads at once. */
const LATEST = 30;

/** Lets the owner close or move a request by saying so. Changes only the assistant's own list. */
export function requestTool(desk: Desk, store: DeskStore): CatalogTool {
	return {
		name: "update_request",
		label: say().tools.updateRequest,
		service: "core",
		access: "direct",
		ownerOnly: true,
		description:
			"Updates a request in your list (id R...), only when the owner says so: done = finished, drop = not needed, " +
			"later = remind again later, move = put it in another channel. Sends nothing to anyone.",
		parameters: {
			type: "object",
			properties: {
				request: { type: "integer", description: "The number in its id R, such as 12" },
				action: { type: "string", enum: ["done", "drop", "later", "move"] },
				channel: {
					type: "string",
					description: "Only for move: the name of the channel, 'main' for the main conversation, or 'new'",
				},
			},
			required: ["request", "action"],
			additionalProperties: false,
		},
		execute: async (_id, args: { request: number; action: string; channel?: string }) => {
			if (args.action !== "move") return textResult(await desk.press(args.action, args.request));
			const name = args.channel?.trim().toLowerCase() ?? "";
			if (name === "new") return textResult(await desk.press("to", args.request, "new"));
			const isMain = name === "main" || name === say().everything.toLowerCase();
			const topic = isMain ? { id: 0 } : store.openTopics().find((t) => t.title.toLowerCase() === name);
			if (!topic) return textResult(`There is no such channel. ${names(store)}`, true);
			return textResult(await desk.press("to", args.request, String(topic.id)));
		},
	};
}

const names = (store: DeskStore) =>
	`These exist: ${
		store
			.openTopics()
			.map((t) => t.title)
			.join("; ") || "none"
	}`;

/** Lets the model see and change the channels, and put something there. */
export function topicTools(
	desk: Desk,
	store: DeskStore,
	o: { store: Store; notify(threadId: string, text: string): Promise<void> },
): CatalogTool[] {
	const known = (title: unknown) => store.topicNamed(String(title ?? ""));
	return [
		{
			name: "channels",
			label: say().tools.channels,
			service: "core",
			access: "direct",
			ownerOnly: true,
			description:
				"The owner's channels: each is a conversation about one matter, with the requests and news that belong there. " +
				"list = all of them with what waits in each. read = what was said lately in one, and its requests. " +
				"suggest = show the owner a card that offers to make a channel; use it by yourself when a matter keeps coming back and has none, at most once for each. " +
				"create, change, close, reopen = only when the owner says so. New messages are filed by the sentence in about.",
			parameters: {
				type: "object",
				properties: {
					action: { type: "string", enum: ["list", "read", "suggest", "create", "change", "close", "reopen"] },
					channel: { type: "string", description: "Its name. Needed for everything but list" },
					new_name: { type: "string", description: "For change: another name" },
					about: {
						type: "string",
						description:
							"For suggest, create and change: what belongs in it, one sentence in the owner's language, clear enough to file messages by",
					},
				},
				required: ["action"],
				additionalProperties: false,
			},
			execute: async (_id, args: Record<string, unknown>) => {
				if (args.action === "list") {
					const all = store.allTopics();
					const lines = all.map(
						(t) =>
							`- ${t.title}${t.state === "closed" ? " (closed)" : ""}: ${t.about || "(nothing said about what belongs there)"} | ${t.open} waiting, ${t.news} new`,
					);
					return textResult(lines.join("\n") || "There are no channels yet, only the main conversation.");
				}
				const title = line(args.channel, TITLE);
				const about = line(args.about, ABOUT);
				if (!title) return textResult("The name of the channel is missing.", true);
				if (args.action === "create") {
					const made = await desk.createTopic(title, about);
					return made
						? textResult(`Made the channel “${made.title}”.${made.about ? "" : " Ask the owner what belongs in it."}`)
						: textResult("There is a channel with that name already.", true);
				}
				if (args.action === "suggest")
					return (await desk.proposeTopic(title, about))
						? textResult("The owner sees the card now. Do not ask again in the chat.")
						: textResult("Not shown: that channel exists, or the owner was asked before. Do not ask again.", true);
				const topic = known(title);
				if (!topic?.thread_id) return textResult(`There is no such channel. ${names(store)}`, true);
				if (args.action === "read") {
					const said = (await o.store.history(topic.thread_id, Number.MAX_SAFE_INTEGER, LATEST)).reverse();
					const spoken = said
						.filter((m) => m.text.trim())
						.map(
							(m) =>
								`[${when(m.at)}] ${m.role === "assistant" ? "You" : (m.origin ?? "owner")}: ${m.text.slice(0, 1500)}`,
						);
					const brief = await desk.brief(topic.thread_id);
					return textResult([brief, "Said there lately:", ...(spoken.length > 0 ? spoken : ["(nothing)"])].join("\n"));
				}
				if (args.action === "change") {
					const name = line(args.new_name, TITLE);
					const change = { ...(name ? { title: name } : {}), ...(about ? { about } : {}) };
					const changed = await desk.changeTopic(topic.id, change);
					return changed
						? textResult(`Now: ${changed.title}: ${changed.about}`)
						: textResult("There is a channel with that name already.", true);
				}
				if (args.action === "close") {
					await desk.closeTopic(topic.id);
					return textResult("Closed. What still waited in it is in the main conversation now.");
				}
				if (args.action === "reopen") {
					await desk.reopenTopic(topic.id);
					return textResult("Open again.");
				}
				return textResult("There is no such action.", true);
			},
		},
		{
			name: "post_in_channel",
			label: say().tools.postInChannel,
			service: "core",
			access: "direct",
			anytime: true,
			description:
				"Shows a text to the owner in one of their channels, where it belongs better than in this conversation. Nobody else sees it.",
			parameters: {
				type: "object",
				properties: {
					channel: { type: "string", description: "The name of the channel" },
					text: { type: "string", description: "What the owner should know, in their language, understood on its own" },
				},
				required: ["channel", "text"],
				additionalProperties: false,
			},
			execute: async (_id, args: { channel: string; text: string }) => {
				const topic = known(args.channel);
				if (topic?.state !== "open") return textResult(`There is no such channel. ${names(store)}`, true);
				const text = String(args.text ?? "").trim();
				if (!text) return textResult("The text is missing.", true);
				await o.notify(topic.thread_id!, text.slice(0, 4000).toWellFormed());
				return textResult("The owner sees it there. Do not repeat it here.");
			},
		},
	];
}
