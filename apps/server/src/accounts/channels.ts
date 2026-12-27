import type { Desk } from "../desk/desk.ts";
import type { Engine } from "../engine/engine.ts";
import {
	type ApprovalCard,
	type Assistant,
	type Board,
	type BoardCard,
	type Channel,
	type ChannelPart,
	HomeGone,
	type Live,
} from "../plugin.ts";
import { me } from "../profile.ts";

const SILENT: Live = { update() {}, end: async () => {} };

/** The home of a conversation, for all of the app: the account that shows it, and what that calls the place. */
const splitHome = (home: string): [account: string, place: string] => {
	const at = home.indexOf(":");
	return at < 0 ? [home, ""] : [home.slice(0, at), home.slice(at + 1)];
};

/** All channels as one: what is shown goes to the account that the home names. */
export class Channels implements Channel, Board {
	readonly #open: () => readonly (readonly [account: string, channel: ChannelPart])[];

	constructor(open: () => readonly (readonly [account: string, channel: ChannelPart])[]) {
		this.#open = open;
	}

	/** Rejects while the account is closed; whoever wants to show something tries again later. */
	#at(home: string): [ChannelPart, string] {
		const [account, place] = splitHome(home);
		const channel = this.#open().find(([id]) => id === account)?.[1];
		if (!channel) throw new Error("The channel is not open");
		return [channel, place];
	}

	/** The first channel's own place for notices; undefined without channels. */
	get home(): string | undefined {
		const [first] = this.#open();
		return first && `${first[0]}:${first[1].home}`;
	}

	/** Whether requests can be laid out anywhere but on the web. */
	get hasBoard(): boolean {
		return this.#open().some(([, c]) => c.board);
	}

	async deliver(home: string, text: string): Promise<void> {
		const [channel, place] = this.#at(home);
		await channel.deliver(place, text);
	}

	live(home: string): Live {
		try {
			const [channel, place] = this.#at(home);
			return channel.live(place);
		} catch {
			return SILENT;
		}
	}

	async askApproval(home: string, approval: ApprovalCard): Promise<string> {
		const [channel, place] = this.#at(home);
		return channel.askApproval(place, approval);
	}

	async closeApproval(home: string, approval: ApprovalCard, outcome: string): Promise<void> {
		const [channel, place] = this.#at(home);
		await channel.closeApproval(place, approval, outcome);
	}

	/** In the first channel that has topics. */
	async createTopic(title: string): Promise<string> {
		const found = this.#open().find(([, c]) => c.board);
		if (!found) throw new Error("No channel has topics");
		return `${found[0]}:${await found[1].board!.createTopic(title)}`;
	}

	#board(home: string): [Board, string] {
		const [channel, place] = this.#at(home);
		if (!channel.board) throw new HomeGone();
		return [channel.board, place];
	}

	async post(home: string, card: BoardCard, silent: boolean): Promise<string> {
		const [board, place] = this.#board(home);
		return board.post(place, card, silent);
	}

	async edit(home: string, ref: string, card: BoardCard): Promise<void> {
		const [board, place] = this.#board(home);
		await board.edit(place, ref, card);
	}
}

/** What the channel of one account may ask of the assistant. */
export function assistantFor(
	account: string,
	engine: () => Engine,
	desk: () => Desk,
	setNotices: (threadId: string) => Promise<void>,
): Assistant {
	const at = (home: string) => `${account}:${home}`;
	const thread = (home: string) => engine().threadAt(at(home));
	return {
		name: () => me().assistant,
		async receive(home, key, text, card) {
			const request = card === undefined ? undefined : await desk().requestAt(at(home), card);
			await engine().receive(await thread(home), `${account}:${key}`, request ? `[↩ R${request}] ${text}` : text);
		},
		stop: async (home) => engine().stop(await thread(home)),
		reset: async (home) => engine().reset(await thread(home)),
		setNotices: async (home) => setNotices(await thread(home)),
		decide: (approval, approve) => engine().decide(approval, approve),
		press: (data) => desk().button(data),
		renameTopic: (home, title) => desk().rename(at(home), title),
		closeTopic: (home) => desk().closeTopic(at(home)),
	};
}
