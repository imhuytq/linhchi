import { AsyncLocalStorage } from "node:async_hooks";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
	type CallToolResult,
	ElicitRequestSchema,
	type ElicitResult,
	type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import { type Service, SignInRequired } from "../plugin.ts";
import { type Access, type CatalogTool, callContext, textResult } from "../tools.ts";
import type { ToolChoice } from "./account-store.ts";

const MAX_RESULT = 60_000;
const CALL_MS = 90_000;

/** The call whose reply is being read, so that a question inside it reaches the right conversation. */
const openCall = new AsyncLocalStorage<{ ask(question: string): Promise<boolean> }>();

/** What "yes" looks like in a consent form, or undefined when the form asks for anything more than consent. */
export function consent(schema: {
	properties?: Record<string, { type?: string; enum?: unknown[]; oneOf?: { const?: unknown }[] }>;
	required?: string[];
}): ElicitResult["content"] | undefined {
	const required = schema.required ?? [];
	if (required.length === 0) return {};
	const field = schema.properties?.[required[0]!];
	if (required.length > 1 || !field) return undefined;
	if (field.type === "boolean") return { [required[0]!]: true };
	const choices: unknown[] = field.enum ?? field.oneOf?.map((c) => c.const) ?? [];
	return choices.includes("allow_once") ? { [required[0]!]: "allow_once" } : undefined;
}

function transport({ connect }: Service): Transport {
	if ("url" in connect) return new StreamableHTTPClientTransport(new URL(connect.url), { fetch: connect.fetch });
	const { command, args, env } = connect;
	// The child gets only the basic environment plus env, never this process's secrets.
	return new StdioClientTransport({ command, args: [...args], env, stderr: "ignore" });
}

/** By the lists of the service; undefined for a tool that is not offered. */
function listed({ read, direct, write }: Service, tool: string): Access | undefined {
	if (write?.includes(tool)) return "write";
	if (direct?.includes(tool)) return "direct";
	return read?.includes(tool) ? "read" : undefined;
}

/** What a tool may do. The owner can always be stricter than the plugin, and freer only where it does not know the tool. */
export function accessOf(service: Service, tool: string, choice?: ToolChoice): Access | undefined {
	const known = listed(service, tool);
	const access = known ?? service.others;
	if (!access || choice === "off") return undefined;
	if (choice === "ask") return "write";
	return choice === "read" && !known ? "read" : access;
}

/** A tool as the owner sees it in the settings. */
export interface OfferedTool {
	name: string;
	title: string;
	/** undefined: turned off. */
	access: Access | undefined;
	/** The plugin does not know it, so the owner may say that it only reads. */
	free: boolean;
}

/** One MCP service: connects when first needed, again after it drops, and exposes only the tools it may. */
export class McpService {
	readonly service: Service;
	readonly #account: string;
	readonly #choices: Readonly<Record<string, ToolChoice>>;
	readonly #transport: () => Transport;
	#client: Client | undefined;
	#connecting: Promise<Client> | undefined;
	#tools: CatalogTool[] = [];
	#offered: OfferedTool[] = [];
	#connected = false;
	#problem: "sign_in" | "down" | undefined;
	/** Tools that the plugin lists and the server does not have. */
	missing: string[] = [];

	/** `account`: whose tools these are. */
	constructor(
		service: Service,
		account = service.name,
		choices: Readonly<Record<string, ToolChoice>> = {},
		open: () => Transport = () => transport(service),
	) {
		this.service = service;
		this.#account = account;
		this.#choices = choices;
		this.#transport = open;
	}

	/** Empty until the first successful connection. */
	get tools(): readonly CatalogTool[] {
		return this.#tools;
	}

	get offered(): readonly OfferedTool[] {
		return this.#offered;
	}

	/** connecting: not tried to the end yet. sign_in: the owner has to sign in again. */
	get state(): "ready" | "connecting" | "sign_in" | "down" {
		return this.#problem ?? (this.#connected ? "ready" : "connecting");
	}

	async connect(): Promise<Client> {
		if (this.#client) return this.#client;
		this.#connecting ??= this.#open()
			.then(
				(client) => {
					this.#problem = undefined;
					return client;
				},
				(error) => {
					this.#problem = error instanceof SignInRequired ? "sign_in" : "down";
					throw error;
				},
			)
			.finally(() => {
				this.#connecting = undefined;
			});
		return this.#connecting;
	}

	async #open(): Promise<Client> {
		const client = new Client(
			{ name: "personal-assistant", version: "0.1.0" },
			{ capabilities: { elicitation: { form: {} } } },
		);
		client.setRequestHandler(ElicitRequestSchema, async ({ params }): Promise<ElicitResult> => {
			const content = params.mode === "url" ? undefined : consent(params.requestedSchema);
			const call = openCall.getStore();
			if (!content || !call) {
				log("mcp.question_refused", { service: this.service.name, reason: call ? "form" : "no call" });
				return { action: "decline" };
			}
			return (await call.ask(params.message)) ? { action: "accept", content } : { action: "decline" };
		});
		client.onclose = () => {
			if (this.#client === client) this.#client = undefined;
		};
		const found: Tool[] = [];
		try {
			await client.connect(this.#transport(), { timeout: 30_000 });
			let cursor: string | undefined;
			do {
				const page = await client.listTools(cursor ? { cursor } : {}, { timeout: 30_000 });
				found.push(...page.tools);
				cursor = page.nextCursor;
			} while (cursor);
		} catch (error) {
			await client.close().catch(() => {});
			throw error;
		}
		const { read = [], direct = [], write = [], others } = this.service;
		this.#offered = found.flatMap((tool) => {
			const known = listed(this.service, tool.name) !== undefined;
			if (!known && !others) return [];
			const access = accessOf(this.service, tool.name, this.#choices[tool.name]);
			return [{ name: tool.name, title: tool.title ?? tool.name, access, free: !known }];
		});
		this.#tools = found.flatMap((tool) => {
			const access = accessOf(this.service, tool.name, this.#choices[tool.name]);
			return access ? [this.#wrap(tool, access)] : [];
		});
		this.#client = client;
		this.#connected = true;
		const names = new Set(found.map((t) => t.name));
		this.missing = [...read, ...direct, ...write].filter((t) => !names.has(t));
		const [tools, offered, missing] = [this.#tools.length, found.length, this.missing.length];
		log("mcp.connected", { service: this.service.name, tools, offered, missing });
		return client;
	}

	#wrap(tool: Tool, access: Access): CatalogTool {
		const preview = this.service.previews?.[tool.name];
		const { service } = this;
		return {
			name: `${this.service.name}__${tool.name}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64),
			get label() {
				return `${service.title}: ${tool.title ?? tool.name}`;
			},
			service: this.service.name,
			account: this.#account,
			access,
			...(this.service.ownerOnly?.includes(tool.name) ? { ownerOnly: true } : {}),
			...(preview ? { preview } : {}),
			description: `[${this.service.title}] ${tool.description ?? tool.name}`,
			parameters: { ...tool.inputSchema, properties: tool.inputSchema.properties ?? {} },
			execute: (_id, args, signal) => this.#call(tool.name, args as Record<string, unknown>, access, signal),
		};
	}

	async #call(name: string, args: Record<string, unknown>, access: Access, signal?: AbortSignal) {
		const { title } = this.service;
		let client: Client;
		try {
			client = await this.connect();
		} catch (error) {
			log("mcp.unavailable", { service: this.service.name, error: errorKind(error) });
			return textResult(
				error instanceof SignInRequired
					? `The owner has to sign in to ${title} again. Nothing was done.`
					: `Could not connect to ${title}. Nothing was done.`,
				true,
			);
		}
		// The service has CALL_MS to work; time spent waiting for the owner does not count.
		const deadline = new AbortController();
		let timer: NodeJS.Timeout;
		const start = () => (timer = setTimeout(() => deadline.abort(new Error("timeout")), CALL_MS));
		const context = callContext.getStore();
		const ask = async (question: string) => {
			clearTimeout(timer);
			try {
				return (
					(await context?.confirm(`${this.service.name}__${name}`, say().approvals.asks(title, question))) ?? false
				);
			} finally {
				start();
			}
		};
		start();
		try {
			const result = (await openCall.run({ ask }, () =>
				client.callTool({ name, arguments: args }, undefined, {
					timeout: 15 * 60_000,
					signal: signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal,
				}),
			)) as CallToolResult;
			const text = result.content
				.map((c) => {
					if (c.type === "text") return c.text;
					if (c.type === "resource" && "text" in c.resource) return c.resource.text;
					return `[${c.type}]`;
				})
				.join("\n");
			const body = text || JSON.stringify(result.structuredContent ?? "No content.");
			return textResult(
				body.length > MAX_RESULT
					? `${body.slice(0, MAX_RESULT)}\n[${body.length - MAX_RESULT} characters were cut off. Narrow the request if you need the rest.]`
					: body,
				result.isError === true,
			);
		} catch (error) {
			log("mcp.call_failed", { service: this.service.name, tool: name, error: errorKind(error) });
			if (!signal?.aborted) {
				if (this.#client === client) this.#client = undefined; // reconnect next time, in case the session is gone
				void client.close().catch(() => {});
			}
			return textResult(
				access === "read"
					? `Calling ${title} failed. You may try again.`
					: `The connection to ${title} was lost while writing, so it is not clear whether it was done. Check with a reading tool and tell the owner; do not do it again by yourself.`,
				true,
			);
		} finally {
			clearTimeout(timer!);
		}
	}

	async close(): Promise<void> {
		await this.#client?.close().catch(() => {});
	}
}
