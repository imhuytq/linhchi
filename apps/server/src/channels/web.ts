import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { say } from "../i18n/say.ts";

export const WEB = fileURLToPath(new URL("../../../web/dist", import.meta.url));

/**
 * Only our own script runs and only our own server is spoken to, whatever a message from outside manages to put on the
 * page. Styles may be inline: components add some, and with nothing loaded from elsewhere they can leak nothing.
 */
const POLICY = [
	"default-src 'none'",
	"script-src 'self'",
	"style-src 'self' 'unsafe-inline'",
	"font-src 'self'",
	"img-src 'self' data:",
	"connect-src 'self'",
	"manifest-src 'self'",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-ancestors 'none'",
].join("; ");

/** The page. It holds nothing private; what it shows comes from /api. */
export function webPage(root = WEB): Hono {
	const web = new Hono();
	web.use(async (c, next) => {
		await next();
		c.header("content-security-policy", POLICY);
		c.header("referrer-policy", "no-referrer");
		c.header("cross-origin-opener-policy", "same-origin");
	});
	// Their names change with their content.
	web.use("/assets/*", serveStatic({ root }));
	web.get("/assets/*", (c) => c.notFound());
	web.use("/icon.svg", serveStatic({ root }));
	web.get("*", (c) => {
		const page = `${root}/index.html`;
		if (!existsSync(page)) return c.text(say().config.noWeb, 404);
		return c.html(readFileSync(page, "utf8"));
	});
	return web;
}
