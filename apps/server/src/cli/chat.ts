/** Talk to the same engine from a terminal, without Telegram. */
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { createApp } from "../app.ts";
import type { Channel } from "../channel.ts";
import { say } from "../i18n/say.ts";
import { openDatabase } from "../open.ts";
import { me } from "../profile.ts";
import type { Approval } from "../store.ts";

const HOME = "terminal";
const db = await openDatabase(() => {
	console.error("database lock lost");
	process.exit(1);
});
const cards: Approval[] = [];
const channel: Channel = {
	deliver: async (_id, text) => console.log(`\n${me().assistant}: ${text}\n`),
	live: () => ({ update() {}, end: async () => {} }),
	askApproval: async (_home, approval) => {
		cards.push(approval);
		console.log(`\n${say().cli.card(approval.preview)}\n`);
		return approval.id;
	},
	closeApproval: async (_home, approval, outcome) => {
		const at = cards.findIndex((c) => c.id === approval.id);
		if (at >= 0) cards.splice(at, 1);
		console.log(outcome);
	},
};
const app = await createApp(db, channel, HOME);
await app.start();
const thread = await app.engine.threadAt(HOME);
const { chat, yes, no } = say().cli;
console.log(chat(me().assistant));
const input = createInterface({ input: process.stdin });
for await (const line of input) {
	const text = line.trim();
	const card = cards[0];
	if (!text) continue;
	if (text === "/stop") await app.engine.stop(thread);
	else if (text === "/new") await app.engine.reset(thread);
	else if (card && (text === yes || text === no)) {
		cards.shift();
		await app.engine.decide(card.id, text === yes);
	} else await app.engine.receive(thread, randomUUID(), text);
}
await app.engine.idle();
await app.close();
process.exit(0);
