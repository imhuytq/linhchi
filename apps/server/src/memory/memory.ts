import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "../db.ts";
import { type Decider, NO_DECIDER } from "../engine/decider.ts";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import { heard, NOW, notes, nul } from "../schema.ts";
import { local } from "../time.ts";
import { type CatalogTool, callContext, textResult } from "../tools.ts";
import { checkDetail, classify, hideValues, MAX_DETAIL, MAX_LEN, SensitiveValue } from "./guard.ts";
import { secretsIn } from "./secrets.ts";

export type Note = Pick<typeof notes.$inferSelect, "id" | "content" | "detail" | "thread_id" | "created_at">;
const NOTE = {
	id: notes.id,
	content: notes.content,
	detail: notes.detail,
	thread_id: notes.thread_id,
	created_at: notes.created_at,
};
interface NewNote {
	content: string;
	/** Left out: that of the note it replaces. */
	detail?: string | undefined;
	aliases?: string | undefined;
	replaces?: number | undefined;
	thread?: string | undefined;
}
/** What became of a note. */
export type NoteChange = { what: "stored" | "replaced" | "forgotten"; note: Pick<Note, "id" | "content" | "detail"> };
/** Put next to a message. More than this is left to search. */
const MAX_SHOWN = 4000;

/** Lasting facts about the owner and their work, one line each. */
export class Memory {
	readonly #db: Db;
	readonly #listeners = new Set<(change: NoteChange, thread: string | undefined) => void>();
	readonly #decider: Decider;
	/** `decider`: looks for passwords that no rule finds. */
	constructor(db: Db, decider: Decider = NO_DECIDER) {
		this.#db = db;
		this.#decider = decider;
	}

	/** Calls `listener` when a note changes, with the conversation where that happened. */
	subscribe(listener: (change: NoteChange, thread: string | undefined) => void): void {
		this.#listeners.add(listener);
	}

	#tell(change: NoteChange, thread?: string): void {
		for (const listener of this.#listeners) listener(change, thread);
	}

	/** What is true now, the latest first. */
	notes(): Promise<Note[]> {
		return this.#db.select(NOTE).from(notes).where(isNull(notes.replaced_at)).orderBy(desc(notes.id));
	}

	/** Every note while there are few, so that none is missed. A failure must not block the conversation. */
	async forConversation(): Promise<string> {
		try {
			const all = await this.notes();
			const lines: string[] = [];
			let length = 0;
			for (const n of all) {
				length += n.content.length + 16;
				if (length > MAX_SHOWN) break;
				lines.push(`[N${n.id}${n.detail ? ", more" : ""}] ${n.content}`);
			}
			const left = all.length - lines.length;
			return [...lines, ...(left > 0 ? [`(${left} older notes; find them with search_memory)`] : [])].join("\n");
		} catch (error) {
			log("memory.failed", { error: errorKind(error) });
			return "";
		}
	}

	/**
	 * Returns the id, or undefined when the note it should replace is not there. What is left out stays as it was in the
	 * note it replaces, or in the one that says the same already.
	 */
	async add({ content, detail, aliases, replaces, thread }: NewNote): Promise<number | undefined> {
		const inUse = isNull(notes.replaced_at);
		const changes: NoteChange[] = [];
		const id = this.#db.transaction((tx) => {
			const find = (which: ReturnType<typeof eq>) =>
				tx
					.select({ ...NOTE, aliases: notes.aliases })
					.from(notes)
					.where(and(which, inUse))
					.get();
			const same = find(eq(notes.content, content));
			const old = replaces === undefined ? undefined : find(eq(notes.id, replaces));
			if (replaces !== undefined && !old) return undefined;
			const now = {
				content,
				detail: nul(detail ?? same?.detail ?? old?.detail ?? ""),
				aliases: nul(aliases ?? same?.aliases ?? old?.aliases ?? ""),
			};
			const { id } =
				same ??
				tx
					.insert(notes)
					.values({ ...now, thread_id: thread ?? null })
					.returning(NOTE)
					.get();
			if (same) tx.update(notes).set(now).where(eq(notes.id, id)).run();
			if (!same || same.detail !== now.detail) changes.push({ what: "stored", note: { id, ...now } });
			if (old && old.id !== id) {
				tx.update(notes).set({ replaced_by: id, replaced_at: NOW }).where(eq(notes.id, old.id)).run();
				changes.unshift({ what: "replaced", note: old });
			}
			return id;
		});
		for (const change of changes) this.#tell(change, thread);
		return id;
	}

	/** Gone for good, unlike a note that was replaced. */
	async forget(id: number): Promise<string | undefined> {
		const gone = this.#db.transaction((tx) => {
			tx.update(notes).set({ replaced_by: null }).where(eq(notes.replaced_by, id)).run();
			return tx.delete(notes).where(eq(notes.id, id)).returning(NOTE).get();
		});
		if (gone) this.#tell({ what: "forgotten", note: gone });
		return gone?.content;
	}

	/** The same for something others said. */
	async forgetHeard(id: number): Promise<string | undefined> {
		return this.#db.delete(heard).where(eq(heard.id, id)).returning({ content: heard.content }).get()?.content;
	}

	async #read(ids: number[]) {
		return this.#db
			.select({ ...NOTE, replaced_at: notes.replaced_at })
			.from(notes)
			.where(inArray(notes.id, ids))
			.orderBy(notes.id);
	}

	tools(): CatalogTool[] {
		const { labels } = say().memory;
		return [
			{
				name: "remember",
				label: say().tools.remember,
				service: "core",
				access: "direct", // guarded by classify(); notes need no approval, by the owner's choice
				ownerOnly: true,
				description:
					`Stores a lasting note in the owner's language. content: one line, at most ${MAX_LEN} characters, starting with a label and ": ". ` +
					`Private matters: ${labels.personal.join(", ")}. Work: ${labels.work.join(", ")}. ` +
					"detail: the background, reasons and steps, when there is more to know than the line says. " +
					"Nothing passing. Words such as password or token are fine; the values themselves are not, unless owner_asked. When a note is no longer true or can be made better, " +
					"use replaces instead of adding another; give its detail again as far as that is still true.",
				parameters: {
					type: "object",
					properties: {
						content: { type: "string" },
						detail: { type: "string", description: `At most ${MAX_DETAIL} characters, may have several lines` },
						aliases: {
							type: "string",
							description:
								"4 to 8 other names for it, in the owner's language and in English, to find it later, separated by commas",
						},
						owner_asked: {
							type: "boolean",
							description:
								"Only when the owner told you to remember this very password, number or other sensitive value. " +
								"Put the value into detail and say in content what it is for.",
						},
						replaces: { type: "integer", description: "The number of the old note, such as 3 for [N3]" },
					},
					required: ["content"],
					additionalProperties: false,
				},
				execute: async (
					_id,
					args: { content: string; detail?: string; aliases?: string; replaces?: number; owner_asked?: boolean },
				) => {
					let content: string;
					let detail = "";
					let aliases = "";
					try {
						({ content } = classify(args.content));
						detail = checkDetail(args.detail ?? "", args.owner_asked === true);
						// Checked like the line itself.
						if (args.aliases?.trim())
							aliases = classify(`Project: ${args.aliases.trim().slice(0, 160)}`).content.slice("Project: ".length);
						const all = [content, detail, aliases].filter(Boolean).join("\n");
						if (!args.owner_asked && (await secretsIn(this.#decider, [all]))[0])
							throw new SensitiveValue(say().memory.value);
					} catch (error) {
						return textResult(
							`Not stored: ${(error as Error).message}.${
								error instanceof SensitiveValue
									? " Store the rest without that value, if it is worth it, and tell the owner in one line that you did not remember " +
										"the value and will if they ask you to. If they did ask for it, use owner_asked and put it into detail only."
									: ""
							}`,
							true,
						);
					}
					const { replaces } = args;
					const [old] = replaces === undefined ? [] : await this.#read([replaces]);
					const thread = callContext.getStore()?.thread;
					const id = await this.add({ content, detail, replaces, thread, ...(aliases ? { aliases } : {}) });
					if (id === undefined) return textResult(`There is no note N${replaces} in use.`, true);
					const lost =
						old?.detail && !detail ? ` Its longer part is gone with the old note: ${hideValues(old.detail)}` : "";
					return textResult(`Stored as [N${id}].${lost}`);
				},
			},
			{
				name: "read_note",
				label: say().tools.readNote,
				service: "core",
				access: "read",
				ownerOnly: true,
				description: "Opens notes in full, with the longer part of those marked “more”.",
				parameters: {
					type: "object",
					properties: {
						ids: { type: "array", items: { type: "integer" }, description: "Such as [3, 8] for N3 and N8" },
					},
					required: ["ids"],
					additionalProperties: false,
				},
				execute: async (_id, args: { ids: number[] }) => {
					const found = await this.#read(args.ids.slice(0, 20));
					const lines = found.map(
						(n) =>
							`[N${n.id}] ${n.content} (${local(n.created_at).day}${n.replaced_at ? ", NO LONGER TRUE" : ""})${n.detail && `\n${n.detail}`}`,
					);
					return textResult(lines.join("\n\n") || "There is no such note.", found.length === 0);
				},
			},
			{
				name: "forget_note",
				label: say().tools.forget,
				service: "core",
				access: "direct",
				ownerOnly: true,
				description:
					"Deletes a note (N), or something that others said (H), for good, when the owner says to forget it. " +
					"For something that changed, use remember with replaces.",
				parameters: {
					type: "object",
					properties: { id: { type: "string", pattern: "^[NH]\\d{1,9}$", description: "Such as N3 or H12" } },
					required: ["id"],
					additionalProperties: false,
				},
				execute: async (_id, args: { id: string }) => {
					const number = Number(args.id.slice(1));
					const content = await (args.id.startsWith("H") ? this.forgetHeard(number) : this.forget(number));
					return content ? textResult(`Deleted: ${content}`) : textResult("There is no such note.", true);
				},
			},
		];
	}
}
