/** Lists the topics, what waits for the owner, their habits, and which people or channels are left alone. */
import { readFileSync } from "node:fs";
import * as config from "../config.ts";
import { say } from "../i18n/say.ts";
import { openDatabase } from "../open.ts";
import { DeskStore } from "../slack/desk-store.ts";
import { habitLine } from "../slack/habits.ts";
import { SKIPPED, skip } from "../slack/intake.ts";
import { SlackLive } from "../slack/slack-live.ts";

const { pool, store } = await openDatabase();
const text = say().cli;
const [command = "status", ...words] = process.argv.slice(2);
const name = words.join(" ").trim().toLowerCase();
if (!["status", "skip", "unskip", "habits", "listen"].includes(command) || (/skip/.test(command) && !name)) {
	console.error(text.slackUsage);
	process.exit(1);
}
if (command === "listen") await listen();

/** Shows for five minutes which kinds of messages Slack tells about, never what they say. */
async function listen(): Promise<never> {
	const token = config.slackAppToken();
	if (!token) {
		console.error(say().config.missing("slack-app-token"));
		process.exit(1);
	}
	const counts = { dm: 0, group: 0, channel: 0 };
	const live = new SlackLive(token, (m) => {
		counts[m.kind]++;
		const late = Math.max(0, Math.round(Date.now() / 1000 - Number(m.ts)));
		console.log(text.heard(text.kinds[m.kind], m.bot, late));
	});
	const end = async () => {
		await live.stop();
		console.log(
			text.heardAll(
				Object.entries(counts)
					.map(([k, n]) => `${text.kinds[k as keyof typeof counts]} ${n}`)
					.join(", "),
			),
		);
		process.exit(0);
	};
	process.on("SIGINT", end);
	setTimeout(end, 5 * 60_000);
	console.log(text.listening);
	live.start();
	return new Promise(() => {});
}
const desk = new DeskStore(pool);
const skipped = /skip/.test(command)
	? await skip(store, name, command === "skip")
	: ((await store.setting<string[]>(SKIPPED)) ?? []);
if (command === "habits") {
	// Proposals only: the app asks the owner about each of them.
	const file = words.join(" ");
	// Files written before the app had more than one language say ve and dieu.
	const found: Record<string, string | undefined>[] = file ? JSON.parse(readFileSync(file, "utf8")) : [];
	const known = new Set((await desk.habits()).map(habitLine));
	for (const h of found) {
		const [subject, rule] = [h.subject ?? h.ve ?? "", h.rule ?? h.dieu ?? ""];
		if (rule && !known.has(habitLine({ subject, rule }))) await desk.addHabit(subject, rule, "proposed");
	}
	for (const h of await desk.habits()) console.log(`[${h.id}] ${habitLine(h)} (${text.habitStates[h.state]})`);
	await pool.end();
	process.exit(0);
}

const on = (await store.watching()).has("slack");
const open = await desk.openRequests();
const topics = await desk.workTopics(100);
console.log(text.following(on));
console.log(text.notRead(skipped.join(", ") || say().none));
console.log(text.topics(topics.map((t) => t.title).join("; ") || say().none));
console.log(text.waiting(open.length));
for (const i of open) console.log(`  R${i.id} ${i.summary} (${i.asked_by}, ${i.place_label})`);
await pool.end();
