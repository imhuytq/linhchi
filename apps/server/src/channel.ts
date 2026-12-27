import type { ServerEvent } from "@linhchi/api";
import type { Approval } from "./store.ts";

export interface Live {
	update(text: string): void;
	/** After this nothing more is shown. May be called twice. */
	end(): Promise<void>;
}

/** Shows conversations at their home, such as a Telegram topic. Every method may be repeated after a crash. */
export interface Channel {
	deliver(home: string, text: string): Promise<void>;
	/** Shows what a run is doing until end(). Only a preview: nothing depends on it, and it leaves nothing behind. */
	live(home: string): Live;
	/** Returns a reference to the card. */
	askApproval(home: string, approval: Approval): Promise<string>;
	closeApproval(home: string, approval: Approval, outcome: string): Promise<void>;
}

/** Something changed in a conversation. Carries no content except the text being written; readers fetch the rest. */
export type EngineEvent = Exclude<ServerEvent, { type: "desk" }>;

/** A card with buttons. `links` open a page; `buttons` come back as presses. */
export interface BoardCard {
	text: string;
	links?: { label: string; url: string }[];
	buttons?: { label: string; data: string }[][];
}

/** The place of a post is gone, for example because the owner deleted the topic. */
export class HomeGone extends Error {}

/** Where topics and requests are laid out. */
export interface Board {
	/** Returns its home. */
	createTopic(title: string): Promise<string>;
	/** Returns a reference to the card. Throws HomeGone. */
	post(home: string, card: BoardCard, silent: boolean): Promise<string>;
	edit(home: string, ref: string, card: BoardCard): Promise<void>;
}
