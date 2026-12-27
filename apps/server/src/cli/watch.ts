/** Shows which accounts are followed all the time, and turns that on or off. The running app notices within seconds. */
import { AccountStore } from "../accounts/account-store.ts";
import { follow } from "../accounts/following.ts";
import { say } from "../i18n/say.ts";
import { openDatabase } from "../open.ts";

const [command = "list", id = ""] = process.argv.slice(2);
const { db, close } = await openDatabase();
const store = new AccountStore(db);
const words = say().cli;
if (command !== "list" && (!["on", "off"].includes(command) || !(await follow(store, id, command === "on")))) {
	console.error(words.watchUsage((await store.all()).map((r) => r.id).join(", ") || say().none));
	process.exit(1);
}
const rows = await store.all();
if (rows.length === 0) console.log(words.noAccounts);
for (const r of rows) console.log(`${r.id.padEnd(24)} ${r.following ? words.on : words.off}  ${r.title}`);
await close();
