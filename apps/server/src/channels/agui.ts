/**
 * The AG-UI protocol (https://docs.ag-ui.com), so that ready-made chat interfaces work with the assistant as they are.
 * One request is one run: it brings new messages or answers to approvals, and gets back what happens until the assistant
 * is done or needs an answer. The conversation itself is kept here; of what a client sends along only the news count.
 */
import { randomUUID } from "node:crypto";
import type { Message, Event as ProtocolEvent } from "@ag-ui/core";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { App } from "../app.ts";
import type { EngineEvent } from "../engine/outbox.ts";
import { failed, messageText, toolCalls } from "../engine/transcript.ts";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import type { Approval, Said } from "../store.ts";
import { body } from "./body.ts";

type Plain<E> = E extends { type: infer T extends string } ? Omit<E, "type"> & { type: `${T}` } : never;
export type AgEvent = Plain<ProtocolEvent>;

interface Answer {
	id: string;
	/** undefined: neither yes nor no. */
	approve: boolean | undefined;
}
interface Input {
	threadId: string;
	runId: string;
	/** What the person wrote since the last answer. */
	said: { key: string; text: string }[];
	answers: Answer[];
}

const ID = /^[\w.:-]{1,200}$/;
const UUID = /^[0-9a-f-]{36}$/;
const KEPT = 200;
const keyPrefix = (threadId: string) => `agui:${threadId}:`;

/** Ends the run with an error for the person to read; `code` is for programs. */
class RunError extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
	}
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

/** undefined when it is no AG-UI request, or asks for what does not work here, such as pictures. */
function read(input: Json): Input | undefined {
	const { threadId, runId, messages, resume } = input;
	if (!isId(threadId) || !isId(runId) || !Array.isArray(messages)) return undefined;
	const news = messages.slice(messages.findLastIndex((m) => !isObject(m) || m.role !== "user") + 1);
	const said = news.map(({ id, content }) => {
		const parts = Array.isArray(content) ? content : [{ type: "text", text: content }];
		const isText = parts.every((p) => isObject(p) && p.type === "text" && typeof p.text === "string");
		const text = isText ? parts.map((p) => p.text).join("\n") : "";
		return { key: isId(id) && text.trim() ? keyPrefix(threadId) + id : "", text };
	});
	const answers = (Array.isArray(resume) ? resume : []).map((r) => {
		const { interruptId, status, payload } = isObject(r) ? r : ({} as Json);
		const approved = isObject(payload) ? payload.approved : undefined;
		return {
			id: typeof interruptId === "string" ? interruptId : "",
			approve: status === "cancelled" ? false : typeof approved === "boolean" ? approved : undefined,
		};
	});
	return said.every((m) => m.key) ? { threadId, runId, said, answers } : undefined;
}

const interrupt = (a: Approval, expires: Date) => ({
	id: a.id,
	reason: "tool_approval",
	message: a.preview,
	// A question from a service comes in the middle of a call and is none itself.
	...(a.kind === "write" ? { toolCallId: a.tool_call_id } : {}),
	responseSchema: { type: "object", properties: { approved: { type: "boolean" } }, required: ["approved"] },
	expiresAt: expires.toISOString(),
	metadata: { "ag-ui:tool-execution": "server", tool: a.tool },
});

/** A kept message as the protocol has it. Those of the system are not shown. */
function message({ id, payload, text, source_key }: Said, threadId: string): Message[] {
	const prefix = keyPrefix(threadId);
	const key = source_key?.startsWith(prefix) ? source_key.slice(prefix.length) : `m${id}`;
	const content = text ?? messageText(payload);
	if (payload.role === "user") return [{ id: key, role: "user", content }];
	if (payload.role === "toolResult") return [{ id: key, role: "tool", toolCallId: payload.toolCallId, content }];
	if (payload.role !== "assistant") return [];
	const calls = failed(payload) ? [] : toolCalls(payload);
	if (!content.trim() && calls.length === 0) return [];
	const asked = calls.map((c) => ({
		id: c.id,
		type: "function" as const,
		function: { name: c.name, arguments: JSON.stringify(c.arguments) },
	}));
	return [{ id: key, role: "assistant", content, ...(asked.length > 0 ? { toolCalls: asked } : {}) }];
}

/** Turns what happens in a conversation into events. */
class Teller {
	/** The message being written. */
	#open: { id: string; sent: string } | undefined;
	/** How the last message of the assistant ended. */
	stop: string | undefined;
	/** Why the work broke off, when it did. */
	failure: RunError | undefined;

	writing(text: string): AgEvent[] {
		const events: AgEvent[] = [];
		// Never seen in practice, but what was sent cannot be taken back.
		if (this.#open && !text.startsWith(this.#open.sent)) events.push(...this.close());
		if (!this.#open) {
			this.#open = { id: randomUUID(), sent: "" };
			events.push({ type: "TEXT_MESSAGE_START", messageId: this.#open.id, role: "assistant" });
		}
		const delta = text.slice(this.#open.sent.length);
		this.#open.sent = text;
		if (delta) events.push({ type: "TEXT_MESSAGE_CONTENT", messageId: this.#open.id, delta });
		return events;
	}

	close(): AgEvent[] {
		const messageId = this.#open?.id;
		this.#open = undefined;
		return messageId ? [{ type: "TEXT_MESSAGE_END", messageId }] : [];
	}

	added({ id, payload, origin }: Said): AgEvent[] {
		const text = messageText(payload);
		if (payload.role === "toolResult")
			return [
				{
					type: "TOOL_CALL_RESULT",
					...{ messageId: `m${id}`, toolCallId: payload.toolCallId, content: text, role: "tool" as const },
				},
			];
		if (payload.role !== "assistant" || origin === "summary") return [];
		if (origin === "notice") {
			const { modelFailed, broken } = say().engine;
			// Told at the end of the run instead.
			if (text === modelFailed || text === broken) {
				this.failure = new RunError(text === broken ? "broken" : "model", text);
				return [];
			}
			const messageId = `m${id}`; // apart from the message being written
			return [
				{ type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
				{ type: "TEXT_MESSAGE_CONTENT", messageId, delta: text },
				{ type: "TEXT_MESSAGE_END", messageId },
			];
		}
		this.stop = payload.stopReason;
		const events = text.trim() ? this.writing(text) : [];
		const parentMessageId = this.#open?.id ?? `m${id}`;
		events.push(...this.close());
		if (failed(payload)) return events;
		for (const { id: toolCallId, name, arguments: args } of toolCalls(payload))
			events.push(
				{ type: "TOOL_CALL_START", toolCallId, toolCallName: name, parentMessageId },
				{ type: "TOOL_CALL_ARGS", toolCallId, delta: JSON.stringify(args) },
				{ type: "TOOL_CALL_END", toolCallId },
			);
		return events;
	}
}

/** Events in the order they happened, for one reader. */
class Mailbox {
	readonly #waiting: EngineEvent[] = [];
	#closed = false;
	#wake = () => {};

	add(event: EngineEvent): void {
		this.#waiting.push(event);
		this.#wake();
	}

	/** What is there already can still be taken. */
	close(): void {
		this.#closed = true;
		this.#wake();
	}

	/** Leaves out what a reader who has seen these messages knows. */
	skip(seen: Set<number>): void {
		const last = this.#waiting.findLastIndex((e) => e.type === "message" && seen.has(e.id));
		this.#waiting.splice(0, last + 1);
	}

	async *read(): AsyncGenerator<EngineEvent> {
		while (true) {
			const event = this.#waiting.shift();
			if (event) yield event;
			else if (this.#closed) return;
			else
				await new Promise<void>((resolve) => {
					this.#wake = resolve;
				});
		}
	}
}

const WAS_YES = ["approved", "executing", "done", "failed"];

/** Passes on the answers. True when one of them was news. */
async function decide({ engine, store }: Parts, { threadId, answers }: Input, open: Approval[]): Promise<boolean> {
	const words = say().agui;
	if (open.some((a) => !answers.some((r) => r.id === a.id))) throw new RunError("interrupt_open", words.open);
	const asked: { approval: Approval; approve: boolean }[] = [];
	for (const { id, approve } of answers) {
		const approval = UUID.test(id) ? await store.approval(id) : undefined;
		if (approval?.thread_id !== threadId) throw new RunError("interrupt_unknown", words.unknown);
		if (approve === undefined) throw new RunError("interrupt_payload", words.payload);
		asked.push({ approval, approve });
	}
	let news = false;
	for (const { approval, approve } of asked) {
		const outcome = await engine.decide(approval.id, approve);
		if (outcome === "expired") throw new RunError("interrupt_expired", words.expired);
		if (outcome === "ok") news = true;
		// Answered before: the same request again is fine, but a yes must not pass for done when it was a no.
		else if (WAS_YES.includes((await store.approval(approval.id))!.state) !== approve)
			throw new RunError("interrupt_closed", words.closed);
	}
	return news;
}

type Parts = Pick<App, "engine" | "store">;

async function* run(app: Parts, input: Input, mailbox: Mailbox): AsyncGenerator<AgEvent> {
	const { engine, store } = app;
	const { threadId, runId } = input;
	const teller = new Teller();
	yield { type: "RUN_STARTED", threadId, runId, protocolVersion: "1.0" };
	await store.openThread(threadId);
	const known = await store.received(input.said.map((m) => m.key));
	const fresh = input.said.filter((m) => !known.has(m.key));
	const open = await store.pendingApprovals(threadId);
	let news = fresh.length > 0;
	if (input.answers.length > 0) news = (await decide(app, input, open)) || news;
	else if (open.length > 0 && news) throw new RunError("interrupt_open", say().agui.open);
	if (!news) {
		// A client that opens a conversation, or that lost the connection.
		const kept = await store.transcript(threadId, KEPT);
		const from = kept.findIndex((m) => m.payload.role !== "toolResult");
		mailbox.skip(new Set(kept.map((m) => m.id)));
		yield { type: "MESSAGES_SNAPSHOT", messages: kept.slice(from).flatMap((m) => message(m, threadId)) };
	}
	for (const { key, text } of fresh) await engine.receive(threadId, key, text);

	const waiting = async () => (await store.pendingApprovals(threadId)).map((a) => interrupt(a, engine.expires(a)));
	const isAsked = async (id: string) => {
		const a = await store.approval(id);
		return a?.kind === "confirm" && a.state === "pending";
	};
	// A service that asks in the middle of a call goes on in the same run, so for the protocol the run ends there.
	const asks = !news && (await waiting()).length > 0;
	void engine.idle(threadId).then(() => mailbox.close());
	if (!asks)
		for await (const event of mailbox.read()) {
			if (event.type === "approval" && (await isAsked(event.id))) break;
			if (event.type === "live" && event.text !== null && !event.tool) yield* teller.writing(event.text);
			else if (event.type === "message") {
				const said = await store.said(event.id);
				if (said) yield* teller.added(said);
			}
		}
	yield* teller.close();
	if (teller.failure) throw teller.failure;
	if (teller.stop === "error") throw new RunError("model", say().engine.modelFailed);
	const interrupts = await waiting();
	const end = { type: "RUN_FINISHED" as const, threadId, runId };
	if (interrupts.length > 0) yield { ...end, outcome: { type: "interrupt", interrupts } };
	else if ((await store.thread(threadId))?.halted) yield { ...end, outcome: { type: "cancelled" } };
	else if (news && (teller.stop === undefined || teller.stop === "toolUse"))
		throw new RunError("broken", say().engine.broken);
	else yield { ...end, outcome: { type: "success" } };
}

/** Answers one AG-UI request. When the reader leaves, the work goes on; the next request shows what came of it. */
export async function agUi(c: Context, app: Parts): Promise<Response> {
	const input = read(await body(c));
	if (!input) return c.json({ error: "body" }, 400);
	return streamSSE(c, async (stream) => {
		const mailbox = new Mailbox();
		const leave = app.engine.subscribe((event) => {
			if (event.thread === input.threadId) mailbox.add(event);
		});
		stream.onAbort(() => mailbox.close());
		// Proxies close silent connections.
		const ping = setInterval(() => void stream.write(": ping\n\n"), 25_000);
		const send = (event: AgEvent) => stream.writeSSE({ data: JSON.stringify(event) });
		try {
			for await (const event of run(app, input, mailbox)) {
				if (stream.aborted) break;
				await send(event);
			}
		} catch (error) {
			const known = error instanceof RunError;
			if (!known) log("agui.failed", { error: errorKind(error) });
			await send({
				type: "RUN_ERROR",
				message: known ? error.message : say().engine.broken,
				code: known ? error.code : "internal",
			});
		} finally {
			clearInterval(ping);
			leave();
		}
	});
}
