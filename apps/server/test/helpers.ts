import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, type Message } from "@earendil-works/pi-ai";
import { type FauxResponseStep, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { type Connection, connect, migrate } from "../src/db.ts";
import type { Answers, Decider, Mode, Outcome, Questions } from "../src/engine/decider.ts";
import { Engine, type EngineOptions } from "../src/engine/engine.ts";
import type { ApprovalCard, Channel } from "../src/plugin.ts";
import { Store } from "../src/store.ts";
import { type Access, type CatalogTool, textResult } from "../src/tools.ts";

/** A database of its own for one test, dropped afterwards. `sql`: to look at it and change it in plain SQL. */
export async function database(): Promise<{
	db: Connection;
	store: Store;
	file: string;
	sql: (text: string, ...values: unknown[]) => any[];
	drop: () => Promise<void>;
}> {
	const folder = mkdtempSync(join(tmpdir(), "linhchi-"));
	const file = join(folder, "test.db");
	const db = connect(file);
	migrate(db);
	return {
		db,
		store: new Store(db),
		file,
		sql: (text, ...values) => {
			const statement = db.$client.prepare(text);
			return statement.reader ? statement.all(...values) : (statement.run(...values), []);
		},
		drop: async () => {
			db.$client.close();
			rmSync(folder, { recursive: true });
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

/** A decision model. `says`: how likely yes is, or the option; what is not named here is in doubt. */
export class FakeDecider implements Decider {
	mode: Mode = "off";
	says: Record<string, number | string> | Error = {};
	readonly asked: { state: any; questions: Questions }[] = [];
	readonly recorded: Outcome[] = [];
	async decide(_purpose: string, state: object, questions: Questions): Promise<Answers> {
		this.asked.push({ state, questions });
		const { says } = this;
		if (says instanceof Error) throw says;
		return Object.fromEntries(
			Object.entries(questions).map(([id, q]) => {
				const said = says[id];
				if (q.type === "bool") return [id, { type: "bool", probability: typeof said === "number" ? said : 0.5 }];
				const options = Object.keys((q as { criteria: Record<string, string> }).criteria);
				const choice = typeof said === "string" ? said : options[0]!;
				const probabilities = Object.fromEntries(
					options.map((o) => [o, o === choice && typeof said === "string" ? 1 : 0.1]),
				);
				return [id, { type: "choice", choice, probabilities, confidence: 1 }];
			}),
		);
	}
	async record(_purpose: string, outcomes: Outcome[]) {
		this.recorded.push(...outcomes);
	}
}
