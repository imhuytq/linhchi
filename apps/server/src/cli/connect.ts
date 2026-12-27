/** Signs in to an account in the browser: npm run connect -- google-work. The same can be done on the web page. */
import { needsSignIn } from "../accounts/accounts.ts";
import { say } from "../i18n/say.ts";
import { errorKind } from "../log.ts";
import { openAccounts, openDatabase } from "../open.ts";

const { db, close } = await openDatabase();
const { accounts, accountStore } = await openAccounts(db);
const words = say().cli;
const id = process.argv[2] ?? "";
const rows = (await accountStore.all()).filter((r) => {
	const plugin = accounts.plugin(r.plugin);
	return plugin && needsSignIn(plugin, r.settings);
});
if (!rows.some((r) => r.id === id)) {
	console.error(rows.length > 0 ? words.connectUsage(rows.map((r) => r.id).join(", ")) : words.noAccounts);
	process.exit(2);
}
let code = 0;
try {
	const { url, hint, done } = await accounts.signIn(id);
	if (hint) console.log(hint);
	console.log(words.openUrl(url));
	await done;
	console.log(words.signedIn(id)); // a running app notices the new file by itself
} catch (error) {
	console.error(
		words.notSignedIn(accounts.signInProblem(id) ?? (error instanceof Error ? error.message : errorKind(error))),
	);
	code = 1;
}
await accounts.close();
await close();
process.exit(code);
