import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../db.ts";
import { en } from "../i18n/en.ts";
import { say } from "../i18n/say.ts";
import { vi } from "../i18n/vi.ts";
import { errorKind, log } from "../log.ts";
import { notes } from "../schema.ts";
import { type CatalogTool, textResult } from "../tools.ts";

// Rules carried over from integrations/memory_guard.py. They reduce, not eliminate, the chance of storing secrets.
export const MAX_LEN = 175;
const CATEGORIES = ["personal", "work"] as const;
type Category = (typeof CATEGORIES)[number];
/** Labels of every language count, so notes stay valid when the owner changes theirs. */
const LABELS = [en, vi({ self: "", owner: "" })].flatMap(({ memory }) =>
	CATEGORIES.flatMap((category) => memory.labels[category].map((label) => ({ category, label }))),
);

const W = "[\\p{L}\\p{N}_]"; // Python's \w; JavaScript's \b and \w are ASCII only
const word = (body: string, flags = "u") => new RegExp(`(?<!${W})(?:${body})(?!${W})`, flags);

const WORK_TERMS = word(
	"cong ty|cong viec|du an|slack|work|deadline|team|nhom|phong ban|dong nghiep|project|company|" +
		"nha cung cap|bao cao noi bo|hop|lich hop|trien khai|doanh nghiep|nhan vien|doi tac|khach|giam doc|" +
		"repository|production|may chu",
);
const SENSITIVE = [
	word(
		"tuyet mat|han che pho bien|khong chia se|restricted|proprietary|access code|passcode|" +
			"api[ -]?key|apikey|signature|webhook secret|credential|thong tin lien he|ho so nhan su|" +
			"bang luong|loi nhuan|bien loi nhuan|gia tri hop dong",
	),
	word(
		`secret|confidential|private|internal|password|passphrase|credential${W}*|key|token|auth${W}*|` +
			"bearer|otp|pin|cookie|session|salary|client|customer|nda|contract|mat khau|mat ma|khoa|bi mat|" +
			"bao mat|noi bo|nhay cam|tai khoan|khach hang|doi tac|thu nhap|hop dong|ngan sach|doanh thu|" +
			"tai chinh|chi phi|don gia|gia ban|gia mua|sdt|dien thoai|dia chi|email|ma nguon|ma truy cap|" +
			"du lieu ca nhan|cmnd|cccd|ho chieu|so the|stk",
	),
	word(
		"account (?:number|details)|bank account|credit card|debit card|card number|social security|ssn|passport|" +
			"phone|address|wages?|income|budget|revenue|profit|price|source code|customers|clients",
	),
	new RegExp(`\\p{Nd}{5}|${W}{15}|_|//|${W}\\.${W}|(?:\\p{Nd}[ .-]*){9}|[A-Za-z0-9+/]{24,}`, "u"),
];

const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");

/** The note's category and label; throws a reason that is safe to show. */
export function classify(input: string): { category: Category; label: string; content: string } {
	const words = say().memory;
	if (input.includes("\n") || [...input].length > MAX_LEN) throw new Error(words.tooLong(MAX_LEN));
	const content = input.trim().normalize("NFC");
	const match = LABELS.find(({ label }) => content.startsWith(`${label}: `));
	if (!match) throw new Error(words.label(CATEGORIES.flatMap((c) => words.labels[c]).join(", ")));
	const body = content.slice(match.label.length + 2).trim();
	if (!/^[\p{L}\p{N}_ ,./()+–:%#&'’-]{2,175}$/u.test(body)) throw new Error(words.characters);
	const lower = content.toLowerCase();
	if (word("lương|luong").test(lower) || word("mật").test(lower)) throw new Error(words.salary);
	let text = plain(content);
	if (match.category === "personal" && WORK_TERMS.test(text)) throw new Error(words.isWork);
	// Technology names, versions, times and dates are fine; other dotted names, addresses and long digit runs are not.
	text = text.replace(/\b(node|next|vue|react|express|nuxt)\.js\b/g, "$1js").replace(/(?<!\w)\.net\b/g, "dotnet");
	if (/\d+\.\d+\.\d+\.\d+/.test(text)) throw new Error(words.address);
	text = text
		.replace(/\bv?\d{1,3}(?:\.\d{1,3}){1,2}\b(?!\.\d)/g, "version")
		.replace(/\b\d{1,2}[:/]\d{1,2}(?:\/\d{2,4})?\b/g, "time");
	if (SENSITIVE.some((pattern) => pattern.test(text))) throw new Error(words.sensitive);
	return { ...match, content };
}

type Note = Pick<typeof notes.$inferSelect, "id" | "content" | "created_at">;
/** Put next to a message. More than this is left to search. */
const MAX_SHOWN = 4000;

/** Lasting facts about the owner and their work, one line each. */
export class Memory {
	readonly #db: Db;
	constructor(db: Db) {
		this.#db = db;
	}

	/** What is true now, the latest first. */
	notes(): Promise<Note[]> {
		return this.#db
			.select({ id: notes.id, content: notes.content, created_at: notes.created_at })
			.from(notes)
			.where(isNull(notes.replaced_at))
			.orderBy(desc(notes.id));
	}

	/** Every note while there are few, so that none is missed. A failure must not block the conversation. */
	async forConversation(): Promise<string> {
		try {
			const all = await this.notes();
			const lines: string[] = [];
			let length = 0;
			for (const n of all) {
				length += n.content.length + 10;
				if (length > MAX_SHOWN) break;
				lines.push(`[N${n.id}] ${n.content}`);
			}
			const left = all.length - lines.length;
			return [...lines, ...(left > 0 ? [`(${left} older notes; find them with search_memory)`] : [])].join("\n");
		} catch (error) {
			log("memory.failed", { error: errorKind(error) });
			return "";
		}
	}

	/**
	 * Returns the id, or undefined when the note it should replace is not there. Without `aliases` it keeps those of
	 * the note it replaces.
	 */
	async add(content: string, aliases?: string, replaces?: number): Promise<number | undefined> {
		return this.#db.transaction(async (tx) => {
			const inUse = isNull(notes.replaced_at);
			const [same] = await tx
				.select({ id: notes.id })
				.from(notes)
				.where(and(eq(notes.content, content), inUse));
			if (same && (replaces === undefined || replaces === same.id)) return same.id;
			let known = "";
			if (replaces !== undefined) {
				const [old] = await tx
					.select({ aliases: notes.aliases })
					.from(notes)
					.where(and(eq(notes.id, replaces), inUse))
					.for("update");
				if (!old) return undefined;
				known = old.aliases;
			}
			const added = same
				? []
				: await tx
						.insert(notes)
						.values({ content, aliases: aliases ?? known })
						.returning();
			const { id } = same ?? added[0]!;
			if (replaces !== undefined)
				await tx.update(notes).set({ replaced_by: id, replaced_at: sql`now()` }).where(eq(notes.id, replaces));
			return id;
		});
	}

	/** Gone for good, unlike a note that was replaced. */
	async forget(id: number): Promise<string | undefined> {
		return this.#db.transaction(async (tx) => {
			await tx.update(notes).set({ replaced_by: null }).where(eq(notes.replaced_by, id));
			const [gone] = await tx.delete(notes).where(eq(notes.id, id)).returning({ content: notes.content });
			return gone?.content;
		});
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
					`Stores a lasting note in the owner's language: one line, at most ${MAX_LEN} characters, starting with a label and ": ". ` +
					`Private matters: ${labels.personal.join(", ")}. Work: ${labels.work.join(", ")}. ` +
					"No secrets, finances, contact details or passing things. " +
					"When an old note is no longer true, use replaces instead of adding another.",
				parameters: {
					type: "object",
					properties: {
						content: { type: "string" },
						aliases: {
							type: "string",
							description:
								"4 to 8 other names for it, in the owner's language and in English, to find it later, separated by commas",
						},
						replaces: { type: "integer", description: "The number of the old note, such as 3 for [N3]" },
					},
					required: ["content"],
					additionalProperties: false,
				},
				execute: async (_id, args: { content: string; aliases?: string; replaces?: number }) => {
					let content: string;
					let aliases = "";
					try {
						({ content } = classify(args.content));
						// Under a work label, where only secrets and the like are refused.
						if (args.aliases?.trim())
							aliases = classify(`Project: ${args.aliases.trim().slice(0, 160)}`).content.slice("Project: ".length);
					} catch (error) {
						return textResult(
							`Not stored: ${(error as Error).message}. If it is sensitive, leave it; do not try another wording.`,
							true,
						);
					}
					const id = await this.add(content, aliases, args.replaces);
					if (id === undefined) return textResult(`There is no note N${args.replaces} in use.`, true);
					return textResult(`Stored as [N${id}].`);
				},
			},
			{
				name: "forget_note",
				label: say().tools.forget,
				service: "core",
				access: "direct",
				ownerOnly: true,
				description:
					"Deletes a note for good, when the owner says to forget it. For something that changed, use remember with replaces.",
				parameters: {
					type: "object",
					properties: { id: { type: "integer", description: "Such as 3 for [N3]" } },
					required: ["id"],
					additionalProperties: false,
				},
				execute: async (_id, args: { id: number }) => {
					const content = await this.forget(args.id);
					return content ? textResult(`Deleted: ${content}`) : textResult("There is no such note.", true);
				},
			},
		];
	}
}
