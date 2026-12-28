import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { say } from "./i18n/say.ts";

/**
 * read: only looks, so it may be repeated.
 * direct: changes something without asking, by the owner's choice.
 * write: runs only after the owner approves an exact preview.
 */
export type Access = "read" | "direct" | "write";
/** Who a message is from: the owner, one of the schedules, or a webhook of an account, which anyone could have worded. */
export type Origin = "owner" | "schedule" | `event:${string}`;

// biome-ignore lint/suspicious/noExplicitAny: each tool has its own argument type; the loop checks them against its schema.
export interface CatalogTool extends AgentTool<any> {
	access: Access;
	service: string;
	/** The account it belongs to; left out for the assistant's own tools. */
	account?: string;
	/** Only when the owner asks for it in person. */
	ownerOnly?: boolean;
	/** Only shows the owner something, so work that they did not start may use it too. */
	anytime?: boolean;
	/** Text of the approval card, instead of the plain list of arguments. Throws Refusal for a call that must not run. */
	preview?: (args: Record<string, unknown>) => Promise<string>;
}
/** What work started by a message may do, whatever the model decides. An event has only the tools of its own account. */
export function mayUse(origin: Origin, tool: CatalogTool): boolean {
	if (origin === "owner") return true;
	if (tool.ownerOnly) return false;
	if (tool.anytime) return true;
	if (origin === "schedule") return tool.access === "read";
	return tool.name === "find_tools" || (tool.account !== undefined && origin === `event:${tool.account}`);
}

/** Where tools come from. Read each time, so a service that reconnects shows up in the next request. */
export type ToolSource = () => readonly CatalogTool[];

/** A call that is not allowed. The message is shown to the model. */
export class Refusal extends Error {}

/** Set while a tool runs. `confirm`: lets a service ask the owner something in the middle of a call. */
export const callContext = new AsyncLocalStorage<{
	/** The conversation that the work belongs to. */
	thread: string;
	confirm(tool: string, question: string): Promise<boolean>;
}>();

export const textResult = (text: string, isError = false): AgentToolResult => ({
	content: [{ type: "text", text }],
	details: undefined,
	...(isError ? { isError } : {}),
});

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase();

export function searchTools(tools: readonly CatalogTool[], query: string, limit = 8): CatalogTool[] {
	const words = [
		...new Set(
			plain(query)
				.split(/[^a-z0-9]+/)
				.filter((w) => w.length > 1),
		),
	];
	return tools
		.map((tool) => {
			const name = plain(tool.name);
			const description = plain(tool.description);
			const score = words.reduce((sum, w) => sum + (name.includes(w) ? 3 : 0) + (description.includes(w) ? 1 : 0), 0);
			return { tool, score };
		})
		.filter((t) => t.score > 0)
		.sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
		.slice(0, limit)
		.map((t) => t.tool);
}

/** Lets the model load service tools when needed instead of carrying every definition in each request. */
export function findToolsTool(catalog: ToolSource, load: (names: string[]) => void): CatalogTool {
	return {
		name: "find_tools",
		label: say().tools.findTools,
		service: "core",
		access: "read",
		description:
			"Finds and loads tools of the connected services (mail, calendar, files, notes...). Describe what you need with the name " +
			"of the service, in English, such as 'gmail search threads' or 'notion fetch page'. What it finds can be called in the next step.",
		parameters: {
			type: "object",
			properties: { query: { type: "string", description: "The service and what to do" } },
			required: ["query"],
			additionalProperties: false,
		},
		async execute(_id, args: { query: string }) {
			const all = catalog();
			const found = searchTools(all, args.query);
			const services = [...new Set(all.map((t) => t.service))].join(", ") || "none";
			if (found.length === 0) return textResult(`No matching tool. Connected services: ${services}.`);
			load(found.map((t) => t.name));
			const lines = found.map(
				(t) => `- ${t.name}${t.access === "write" ? " (writes, needs approval)" : ""}: ${t.description.slice(0, 200)}`,
			);
			return textResult(`Loaded:\n${lines.join("\n")}\nConnected services: ${services}.`);
		},
	};
}

/** Longer writes are refused: a card must show everything that will be written. */
export const MAX_PREVIEW = 12_000;

export async function previewCall(tool: CatalogTool, args: Record<string, unknown>): Promise<string> {
	const lines = Object.entries(args).map(
		([key, value]) => `- ${key}: ${typeof value === "string" ? value : JSON.stringify(value, null, 1)}`,
	);
	const preview = tool.preview
		? await tool.preview(args)
		: [say().approvals.asYou(tool.label), ...(lines.length > 0 ? lines : [say().approvals.noArguments])].join("\n");
	if (preview.length > MAX_PREVIEW)
		throw new Refusal("Too long to be shown in full for approval, so it was blocked. Split it and try again.");
	return preview;
}
