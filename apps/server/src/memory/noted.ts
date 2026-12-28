import { Copies } from "../copies.ts";
import { say } from "../i18n/say.ts";
import { errorKind, log } from "../log.ts";
import { type Board, type BoardCard, type Channel, HomeGone } from "../plugin.ts";
import type { Store } from "../store.ts";
import { line } from "../text.ts";
import { hideValues } from "./guard.ts";
import type { Memory, NoteChange } from "./memory.ts";

const key = (id: number) => `note:${id}`;

/** Tells the owner in the chat app what was remembered there, with a button to forget it. The web shows it by itself. */
export class Noted {
	readonly #store: Store;
	readonly #channel: Board & Pick<Channel, "deliver">;
	readonly #cards: Copies;
	#busy: Promise<void> = Promise.resolve();

	constructor(memory: Memory, store: Store, channel: Board & Pick<Channel, "deliver">) {
		this.#store = store;
		this.#channel = channel;
		this.#cards = new Copies(store.db);
		// One after the other, so that a card is there before it is changed. Showing it is best effort.
		memory.subscribe((change, thread) => {
			this.#busy = this.#busy
				.then(() => (change.what === "stored" ? this.#show(change, thread) : this.#close(change)))
				.catch((error) => log("memory.card_failed", { error: errorKind(error) }));
		});
	}

	async idle(): Promise<void> {
		await this.#busy;
	}

	async #show(change: NoteChange, thread: string | undefined): Promise<void> {
		await this.#close({ ...change, what: "replaced" }); // an earlier card of a note that got a longer part
		const home = thread && (await this.#store.thread(thread))?.home;
		if (!home) return;
		const { id } = change.note;
		const text = textOf(change);
		const card: BoardCard = { text, buttons: [[{ label: say().memory.forget, data: `note:forget:${id}` }]] };
		try {
			this.#cards.set(key(id), { home, ref: await this.#channel.post(home, card, true) });
		} catch (error) {
			if (!(error instanceof HomeGone)) throw error;
			await this.#channel.deliver(home, text); // it has no cards
		}
	}

	async #close(change: NoteChange): Promise<void> {
		const card = this.#cards.take(key(change.note.id));
		if (card) await this.#channel.edit(card.home, card.ref, { text: textOf(change) });
	}
}

function textOf({ what, note }: NoteChange): string {
	const words = say().memory;
	const text = `🧠 ${words.noted(note.content)}${note.detail && `\n${line(hideValues(note.detail), 500)}`}`;
	if (what === "stored") return text;
	return `${text}\n\n${what === "replaced" ? words.replaced : words.forgotten}`;
}
