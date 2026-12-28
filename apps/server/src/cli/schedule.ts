/** Lists the schedules, turns them on or off, removes one or runs it now. New ones are made by asking the assistant. */
import { DeskStore } from "../desk/desk-store.ts";
import { say } from "../i18n/say.ts";
import { openDatabase } from "../open.ts";
import { describe, Schedules } from "../schedules/schedules.ts";

const [command = "list", name = ""] = process.argv.slice(2);
const id = Number(name.replace(/^L/i, ""));
const { db, close } = await openDatabase();
const schedules = new Schedules(db);
const channels = new DeskStore(db);
const commands = {
	resume: () => schedules.setPaused(id, false),
	pause: () => schedules.setPaused(id, true),
	run: () => schedules.runOnce(id),
	remove: () => schedules.remove(id),
};
if (command !== "list") {
	const known = Object.hasOwn(commands, command) && Number.isSafeInteger(id);
	if (!known || !(await commands[command as keyof typeof commands]())) {
		console.error(say().cli.scheduleUsage);
		process.exit(1);
	}
}
for (const s of await schedules.all()) {
	const channel = s.topic_id === null ? undefined : channels.topic(s.topic_id);
	const name = channel?.state === "open" ? channel.title : undefined;
	console.log(describe({ ...s, text: `${s.text.slice(0, 80)}…` }, name));
}
await close();
