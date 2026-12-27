import { createApp } from "./app.ts";
import { serveHttp } from "./channels/http.ts";
import { homeAt, Telegram } from "./channels/telegram.ts";
import * as config from "./config.ts";
import { errorKind, log } from "./log.ts";
import { openDatabase } from "./open.ts";

const fatal = (reason: string, details = {}) => {
	log("fatal", { reason, ...details });
	process.exit(1);
};
const db = await openDatabase(() => fatal("database lock lost"));
const settings = config.telegram();
const channel = new Telegram(settings);
const app = await createApp(db, channel, homeAt(settings.ownerId), channel);
channel.connect(app.engine, app.setNotices, app.desk);
const http = config.http();
const server = http && (await serveHttp(http, app));

let stopping = false;
async function shutdown() {
	if (stopping) return;
	stopping = true;
	await Promise.all([channel.bot.stop().catch(() => {}), server?.close()]);
	await app.close();
	process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await app.start();
channel.start().catch((error) => fatal("telegram", { error: errorKind(error) }));
