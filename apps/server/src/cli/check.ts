/** Opens every account and compares the tools of its services with what the plugin expects. Reads no data. */
import { say } from "../i18n/say.ts";
import { openAccounts, openDatabase } from "../open.ts";

const { pool } = await openDatabase();
const { accounts, accountStore } = await openAccounts(pool);
await accounts.start();
let ok = true;
const rows = await accountStore.all();
if (rows.length === 0) console.log(say().cli.noAccounts);
for (const { id } of rows) {
	const state = accounts.state(id);
	const services = accounts.open().find((a) => a.id === id)?.services ?? [];
	const missing = services.flatMap((s) => s.missing);
	const good = (state === "ready" && missing.length === 0) || state === "off";
	ok &&= good;
	const count = services.reduce((n, s) => n + s.tools.length, 0);
	const tools = services.length > 0 && state === "ready" ? `, ${say().cli.tools(count, missing.join(", "))}` : "";
	console.log(`${good ? "✅" : state === "ready" ? "⚠️" : "❌"} ${id}: ${say().accounts.states[state]}${tools}`);
}
await accounts.close();
await pool.end();
process.exit(ok ? 0 : 1);
