/** Lists the topics, what waits for the owner, and their habits; and tries whether an account tells at once what is new. */
import { readFileSync } from "node:fs";
import { DeskStore } from "../desk/desk-store.ts";
import { habitLine } from "../desk/habits.ts";
import { say } from "../i18n/say.ts";
import { openAccounts, openDatabase } from "../open.ts";

const { pool } = await openDatabase();
const text = say().cli;
const [command = "status", ...words] = process.argv.slice(2);
if (!["status", "habits", "listen"].includes(command)) {
	console.error(text.requestsUsage);
	process.exit(1);
}
if (command === "listen") await listen(words[0] ?? "");

/** Shows for five minutes which kinds of messages the service tells about, never what they say. */
async function listen(id: string): Promise<never> {
	const { accounts } = await openAccounts(pool);
	await accounts.start();
	const live = accounts.having("inbox").find(([account]) => account === id)?.[1].live;
	if (!live) {
		console.error(text.noLive);
		process.exit(1);
	}
	const counts = { dm: 0, group: 0, channel: 0 };
	const end = async () => {
		await accounts.close();
		const kinds = Object.entries(counts).map(([k, n]) => `${text.kinds[k as keyof typeof counts]} ${n}`);
		console.log(text.heardAll(kinds.join(", ")));
		process.exit(0);
	};
	process.on("SIGINT", end);
	setTimeout(end, 5 * 60_000);
	console.log(text.listening);
	live.start((m) => {
		counts[m.kind]++;
		const late = Math.max(0, Math.round(Date.now() / 1000 - Number(m.ts)));
		console.log(text.heard(text.kinds[m.kind], m.bot, late));
	});
	return new Promise(() => {});
}
const desk = new DeskStore(pool);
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

const open = await desk.openRequests();
const topics = await desk.workTopics(100);
console.log(text.topics(topics.map((t) => t.title).join("; ") || say().none));
console.log(text.waiting(open.length));
for (const i of open) console.log(`  R${i.id} ${i.summary} (${i.asked_by}, ${i.place_label})`);
await pool.end();
