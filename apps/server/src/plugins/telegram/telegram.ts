import { Bot, GrammyError, InlineKeyboard } from "grammy";
import {
	type ApprovalCard,
	type Assistant,
	type BoardCard,
	type ChannelPart,
	errorKind,
	HomeGone,
	type Live,
	log,
	SignInRequired,
} from "../../plugin.ts";
import { words } from "./words.ts";

const MAX_TEXT = 4096;

/** Home of a conversation: one topic of the private chat; topic 0 is the chat itself. */
export const homeAt = (chat: number, topic?: number) => `${chat}:${topic ?? 0}`;
const homeOf = (m: { chat: { id: number }; is_topic_message?: boolean; message_thread_id?: number }) =>
	homeAt(m.chat.id, m.is_topic_message ? m.message_thread_id : undefined);
function target(home: string): { chat: number; topic: { message_thread_id?: number } } {
	const [chat, topic] = home.split(":");
	return { chat: Number(chat), topic: Number(topic) ? { message_thread_id: Number(topic) } : {} };
}

/** Cuts at a paragraph, line or space where possible. */
export function split(text: string, max = MAX_TEXT): string[] {
	const parts: string[] = [];
	let rest = text.trim();
	while (rest.length > max) {
		const window = rest.slice(0, max);
		const at = [window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf(" ")].find((i) => i > max / 2);
		let end = at ?? max;
		if (at === undefined && /[\uD800-\uDBFF]/.test(rest[end - 1]!)) end--; // keep a surrogate pair together
		parts.push(rest.slice(0, end).trimEnd());
		rest = rest.slice(end).trimStart();
	}
	if (rest) parts.push(rest);
	return parts;
}

const refused = (error: unknown): error is GrammyError => error instanceof GrammyError && error.error_code === 400;

export interface TelegramOptions {
	token: string;
	ownerId: number;
	apiRoot?: string;
	/** How often a preview may change. */
	liveMs?: number;
}

/** The part of a card that Telegram takes besides its text. */
function keyboard(card: BoardCard) {
	const links = (card.links ?? []).map((l) => InlineKeyboard.url(l.label, l.url));
	const buttons = (card.buttons ?? []).map((row) => row.map((b) => InlineKeyboard.text(b.label, b.data)));
	return {
		link_preview_options: { is_disabled: true },
		reply_markup: { inline_keyboard: [...(links.length > 0 ? [links] : []), ...buttons] },
	};
}

/** Refused for good: the token was revoked or never was one. */
const isUnknown = (error: unknown) => error instanceof GrammyError && [401, 404].includes(error.error_code);

export class Telegram implements ChannelPart {
	readonly bot: Bot;
	readonly #owner: number;
	readonly #liveMs: number;
	readonly home: string;
	/** Topics belong to the same chat. */
	readonly board = this;
	#draftId = Date.now() % 1_000_000_000;

	constructor(options: TelegramOptions) {
		this.#owner = options.ownerId;
		this.home = homeAt(options.ownerId);
		this.#liveMs = options.liveMs ?? 1000;
		this.bot = new Bot(options.token, options.apiRoot ? { client: { apiRoot: options.apiRoot } } : {});
		// Wait out short rate limits; previews are skipped instead.
		this.bot.api.config.use(async (call, method, payload, signal) => {
			for (let attempt = 0; ; attempt++) {
				const response = await call(method, payload, signal);
				const wait = response.ok ? undefined : response.parameters?.retry_after;
				if (wait === undefined || wait > 60 || attempt === 3 || method === "sendMessageDraft") return response;
				await new Promise((resolve) => setTimeout(resolve, wait * 1000));
			}
		});
	}

	async deliver(home: string, text: string): Promise<void> {
		const { chat, topic } = target(home);
		for (const part of split(text)) {
			try {
				await this.bot.api.sendRichMessage(chat, { markdown: part }, topic);
			} catch (error) {
				if (!refused(error)) throw error;
				await this.#plain(chat, topic, part);
			}
		}
	}

	async #plain(chat: number, topic: { message_thread_id?: number }, text: string): Promise<void> {
		try {
			await this.bot.api.sendMessage(chat, text, topic);
		} catch (error) {
			// The topic may have been deleted: show it in the main chat rather than never.
			if (!refused(error) || !topic.message_thread_id) throw error;
			await this.bot.api.sendMessage(chat, text);
		}
	}

	live(home: string): Live {
		const { chat, topic } = target(home);
		const draft = ++this.#draftId;
		let shown: string | undefined;
		let wanted = ""; // Telegram shows an empty draft as "Thinking…"
		let sentAt = 0;
		let busy: Promise<void> | undefined;
		let ended = false;
		const show = async (text: string) => {
			await this.bot.api
				.sendMessageDraft(chat, draft, text, { ...topic, can_stop: true })
				.catch((error) => log("telegram.draft_failed", { error: errorKind(error) }));
			shown = text;
			sentAt = Date.now();
			busy = undefined;
		};
		const tick = () => {
			// A draft fades after 30 seconds, so an unchanged one is sent again before that.
			if (!ended && !busy && (wanted !== shown || Date.now() - sentAt > 20_000)) busy = show(wanted);
		};
		const timer = setInterval(tick, this.#liveMs);
		tick();
		return {
			update: (text) => {
				wanted = text.length > MAX_TEXT ? `…${text.slice(1 - MAX_TEXT)}` : text;
			},
			end: async () => {
				ended = true;
				clearInterval(timer);
				await busy;
			},
		};
	}

	/** The whole preview, in as many messages as it needs; the last one carries the buttons. */
	#card(a: ApprovalCard): string[] {
		return split(`${words().card}\n\n${a.preview}`, MAX_TEXT - 200);
	}

	async askApproval(home: string, a: ApprovalCard): Promise<string> {
		const { chat, topic } = target(home);
		const parts = this.#card(a);
		// Plain text, so the card shows exactly what will be sent.
		const plain = { ...topic, link_preview_options: { is_disabled: true } };
		for (const part of parts.slice(0, -1)) await this.bot.api.sendMessage(chat, part, plain);
		const { approve, deny } = words();
		const reply_markup = new InlineKeyboard().text(approve, `approve:${a.id}`).text(deny, `deny:${a.id}`);
		const sent = await this.bot.api.sendMessage(chat, parts.at(-1)!, { ...plain, reply_markup });
		return String(sent.message_id);
	}

	async closeApproval(home: string, a: ApprovalCard, outcome: string): Promise<void> {
		await this.bot.api.editMessageText(target(home).chat, Number(a.card_ref), `${this.#card(a).at(-1)}\n\n${outcome}`, {
			link_preview_options: { is_disabled: true },
		});
	}

	async createTopic(title: string): Promise<string> {
		const topic = await this.bot.api.createForumTopic(this.#owner, title.slice(0, 128).toWellFormed());
		return homeAt(this.#owner, topic.message_thread_id);
	}

	// Plain text: a card quotes what others wrote.
	async post(home: string, card: BoardCard, silent: boolean): Promise<string> {
		const { chat, topic } = target(home);
		try {
			const sent = await this.bot.api.sendMessage(chat, card.text.slice(0, MAX_TEXT).toWellFormed(), {
				...topic,
				...keyboard(card),
				disable_notification: silent,
			});
			return String(sent.message_id);
		} catch (error) {
			if (refused(error) && /thread not found|topic/i.test(error.description)) throw new HomeGone();
			throw error;
		}
	}

	async edit(home: string, ref: string, card: BoardCard): Promise<void> {
		const text = card.text.slice(0, MAX_TEXT).toWellFormed();
		await this.bot.api.editMessageText(target(home).chat, Number(ref), text, keyboard(card)).catch((error) => {
			if (!refused(error) || !/not modified/i.test(error.description)) throw error;
		});
	}

	/** Only the owner, only in the private chat. Everything else is ignored without an answer. */
	connect(assistant: Assistant, name: () => string): void {
		const { bot } = this;
		bot.use(async (ctx, next) => {
			const chat = ctx.update.stopped_message_generation?.chat ?? ctx.chat;
			const from = ctx.update.stopped_message_generation ? chat?.id : ctx.from?.id;
			if (from !== this.#owner || chat?.type !== "private" || chat.id !== this.#owner) return;
			await next();
		});
		bot.use(async (ctx, next) => {
			const stopped = ctx.update.stopped_message_generation;
			if (!stopped) return next();
			await assistant.stop(homeAt(stopped.chat.id, stopped.message_thread_id));
		});
		bot.command("start", (ctx) => ctx.reply(words().hello(name()), target(homeOf(ctx.msg)).topic));
		// The Vietnamese names came first and still work.
		bot.command(["stop", "dung"], (ctx) => assistant.stop(homeOf(ctx.msg)));
		bot.command(["new", "moi"], async (ctx) => {
			await assistant.reset(homeOf(ctx.msg));
			await ctx.reply(words().fresh, target(homeOf(ctx.msg)).topic);
		});
		bot.command(["close", "dong"], async (ctx) => {
			const home = homeOf(ctx.msg);
			await ctx.reply(await assistant.closeTopic(home), target(home).topic);
		});
		// Without a name of the owner's, the first message gives it one.
		bot.on("message:forum_topic_created", async (ctx) => {
			const { name: title, is_name_implicit: isMadeUp } = ctx.msg.forum_topic_created;
			if (!isMadeUp) await assistant.renameTopic(homeOf(ctx.msg), title);
		});
		bot.on("message:forum_topic_edited", async (ctx) => {
			const title = ctx.msg.forum_topic_edited.name;
			if (title) await assistant.renameTopic(homeOf(ctx.msg), title);
		});
		bot.on("message:text", async (ctx) => {
			const card = ctx.msg.reply_to_message?.message_id;
			const key = `${ctx.chat.id}:${ctx.msg.message_id}`;
			await assistant.receive(homeOf(ctx.msg), key, ctx.msg.text, card === undefined ? undefined : String(card));
		});
		bot.on(["message:photo", "message:document", "message:voice", "message:audio", "message:video"], (ctx) =>
			ctx.reply(words().onlyText, target(homeOf(ctx.msg)).topic),
		);
		bot.callbackQuery(/^(approve|deny):([0-9a-f-]{36})$/, async (ctx) => {
			const outcome = await assistant.decide(ctx.match[2]!, ctx.match[1] === "approve");
			const { received, expired, handled } = words();
			const text = { ok: received, expired, closed: handled }[outcome];
			// Fails when the click is old; the decision above still counts.
			await ctx.answerCallbackQuery({ text }).catch(() => {});
		});
		bot.on("callback_query:data", async (ctx) => {
			const text = await assistant.press(ctx.callbackQuery.data);
			await ctx.answerCallbackQuery(text ? { text: text.slice(0, 200) } : {}).catch(() => {});
		});
		bot.catch(async ({ error, ctx }) => {
			log("telegram.update_failed", { error: errorKind(error) });
			if (ctx.message) await ctx.reply(words().failed, target(homeOf(ctx.message)).topic).catch(() => {});
		});
	}

	/** Rejects when the token does not work. */
	async check(account: string): Promise<void> {
		await this.bot.init().catch((error) => {
			throw isUnknown(error) ? new SignInRequired(account) : error;
		});
	}

	async run(): Promise<void> {
		await this.bot.start({
			allowed_updates: ["message", "callback_query", "stopped_message_generation"],
			onStart: () => log("telegram.started"),
		});
	}

	async close(): Promise<void> {
		await this.bot.stop();
	}
}
