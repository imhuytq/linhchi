import { createApp } from "./app.ts";
import { serveHttp } from "./channels/http.ts";
import * as config from "./config.ts";
import { log } from "./log.ts";
import { openDatabase } from "./open.ts";

const db = await openDatabase(() => {
	log("fatal", { reason: "database lock lost" });
	process.exit(1);
});
const app = await createApp(db);
const server = await serveHttp(config.http(), app);

let stopping = false;
async function shutdown() {
	if (stopping) return;
	stopping = true;
	await server.close();
	await app.close();
	process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await app.start();
