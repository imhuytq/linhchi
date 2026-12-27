import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createModels, type Message } from "@earendil-works/pi-ai";
import { type FauxResponseStep, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import pg from "pg";
import { type Connection, connect, migrate } from "../src/db.ts";
import { Engine, type EngineOptions } from "../src/engine/engine.ts";
import type { ApprovalCard, Channel } from "../src/plugin.ts";
import { Store } from "../src/store.ts";
import { type Access, type CatalogTool, textResult } from "../src/tools.ts";

const admin = process.env.TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1:55433/postgres";

/** A database of its own for one test, dropped afterwards. `pool`: to look at it in plain SQL. */
export async function database(): Promise<{
	db: Connection;
	store: Store;
	pool: pg.Pool;
	drop: () => Promise<void>;
}> {
	const name = `test_${randomBytes(6).toString("hex")}`;
	const run = async (sql: string) => {
		const client = new pg.Client(admin);
		await client.connect();
		await client.query(sql);
		await client.end();
	};
	await run(`create database ${name}`);
	const url = new URL(admin);
	url.pathname = name;
	const db = connect(url.href);
	await migrate(db);
	return {
		db,
		store: new Store(db),
		pool: db.$client,
		drop: async () => {
			await db.$client.end();
			await run(`drop database ${name} with (force)`);
		},
	};
}

export class FakeChannel implements Channel {
	readonly said: { thread: string; text: string }[] = [];
	readonly cards: ApprovalCard[] = [];
	readonly closed: string[] = [];
	readonly live_: string[] = [];
	offline = false;
	async deliver(thread: string, text: string) {
		if (this.offline) throw new Error("offline");
		this.said.push({ thread, text });
	}
	live() {
		return { update: (text: string) => void this.live_.push(text), end: async () => {} };
	}
	async askApproval(_home: string, a: ApprovalCard) {
		if (this.offline) throw new Error("offline");
		this.cards.push(a);
		return `card-${this.cards.length}`;
	}
	async closeApproval(_home: string, _a: ApprovalCard, outcome: string) {
		this.closed.push(outcome);
	}
	texts() {
		return this.said.map((s) => s.text);
	}
}

export const tool = (
	name: string,
	access: Access,
	run: (args: any, signal?: AbortSignal) => unknown = () => "xong",
): CatalogTool => ({
	name,
	label: name,
	service: name.split("__")[0]!,
	account: name.split("__")[0]!,
	access,
	description: `${name} tool`,
	parameters: { type: "object", properties: { text: { type: "string" } } },
	execute: async (_id, args, signal) => textResult(String(await run(args, signal))),
});

/** What the API requires: each tool call is answered once, right after its message. */
function assertPaired(messages: Message[]) {
	for (let i = 0; i < messages.length; i++) {
		const m = messages[i]!;
		if (m.role !== "assistant" || m.stopReason === "aborted" || m.stopReason === "error") continue;
		const calls = m.content.flatMap((c) => (c.type === "toolCall" ? [c.id] : []));
		const answers: string[] = [];
		for (let j = i + 1; messages[j]?.role === "toolResult"; j++)
			answers.push((messages[j] as { toolCallId: string }).toolCallId);
		assert.deepEqual(answers.sort(), calls.sort(), "tool calls and results do not match");
	}
}

export function setup(
	store: Store,
	options: Partial<Omit<EngineOptions, "coreTools">> & {
		responses?: FauxResponseStep[];
		coreTools?: CatalogTool[];
	} = {},
) {
	const faux = fauxProvider({ models: [{ id: "m", reasoning: true, contextWindow: 1_000_000 }] });
	const models = createModels();
	models.setProvider(faux.provider);
	const requests: Message[][] = [];
	faux.setResponses(options.responses ?? []);
	const channel = (options.channel as FakeChannel | undefined) ?? new FakeChannel();
	const engine = new Engine({
		store,
		model: faux.getModel(),
		streamFn: (m, context, o) => {
			requests.push(structuredClone(context.messages) as Message[]);
			assertPaired(context.messages as Message[]);
			return models.streamSimple(m, context, o);
		},
		persona: () => "Bạn là Linh Chi.",
		...options,
		coreTools: () => options.coreTools ?? [],
		channel,
	});
	return { engine, channel, faux, requests };
}

export async function until(check: () => boolean | Promise<boolean>, what = "condition") {
	for (let i = 0; i < 400; i++) {
		if (await check()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}`);
}
