import { say } from "../i18n/say.ts";
import { mayKeep } from "../memory/guard.ts";
import type { DeskStore, Place } from "./desk-store.ts";
import { at, type Line } from "./reader.ts";
import type { Fact } from "./triage.ts";

/**
 * Records what others said that will matter later. The model only words it: who said it, where and when comes from the
 * messages themselves, so nobody can put words into somebody else's mouth. Returns how many were new.
 */
export function keep(
	desk: DeskStore,
	{ place, label, me, lines, facts }: { place: Place; label: string; me: string; lines: Line[]; facts: Fact[] },
): number {
	/** People choose what they are called, also the name of the owner. */
	const name = ({ author, message }: Line) =>
		!message.mine && author.trim().toLowerCase() === me.trim().toLowerCase() ? say().filing.notOwner(author) : author;
	let kept = 0;
	for (const { text, messages, aliases } of facts) {
		const said = messages.flatMap((n) => lines[n - 1] ?? []).filter((l) => !l.message.bot);
		const source = said.find((l) => l.isNew);
		if (!source || !mayKeep(`${text} ${aliases}`)) continue;
		const added = desk.addHeard({
			content: text,
			aliases,
			said_by: [...new Set(said.map(name))].slice(0, 3).join(", "),
			place_key: place.key,
			place_label: label,
			account: place.account,
			channel: place.channel,
			thread_ts: place.thread_ts,
			message_ts: source.message.ts,
			said_at: at(source.message.ts),
		});
		if (added) kept++;
	}
	return kept;
}
