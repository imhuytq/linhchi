/** Shows which sources are followed all the time, and turns them on or off. The running app notices within seconds. */
import { say } from "../i18n/say.ts";
import { openDatabase } from "../open.ts";
import { follow, SOURCES } from "../schedules/watchers.ts";

const [command = "list", name = ""] = process.argv.slice(2);
const { pool, store } = await openDatabase();
if (command !== "list") {
	const source = SOURCES.find((s) => s.name === name);
	if (!["on", "off"].includes(command) || !source) {
		console.error(say().cli.watchUsage(SOURCES.map((s) => s.name).join(", ")));
		process.exit(1);
	}
	await follow(store, source.name, command === "on");
}
const on = await store.watching();
const words = say();
for (const s of SOURCES)
	console.log(`${s.name.padEnd(8)} ${on.has(s.name) ? words.cli.on : words.cli.off}  ${words.sources[s.name]}`);
await pool.end();
