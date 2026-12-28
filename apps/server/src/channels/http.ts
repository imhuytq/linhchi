import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import type { ApprovalInfo, DeskInfo, MessageList, ServerEvent, SessionInfo, ThreadList } from "@linhchi/api";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { createRemoteJWKSet, type JWTPayload, type JWTVerifyGetKey, jwtVerify } from "jose";
import type { App } from "../app.ts";
import { longDiff } from "../box/code.ts";
import type { HttpConfig } from "../config.ts";
import { errorKind, log } from "../log.ts";
import { me } from "../profile.ts";
import type { Approval } from "../store.ts";
import { agUi } from "./agui.ts";
import { body } from "./body.ts";
import { manageApi } from "./manage.ts";
import { COOKIE, openSession, SESSION_SECONDS, same, validSession } from "./session.ts";
import { webPage } from "./web.ts";

const UUID = /^[0-9a-f-]{36}$/;

export function createHttp(
	config: HttpConfig,
	app: Pick<App, "engine" | "store" | "mainThread"> &
		Partial<Pick<App, "accounts" | "desk" | "managed" | "onAccounts">>,
	keys?: JWTVerifyGetKey,
): Hono {
	const { engine, store, desk } = app;
	const http = new Hono();
	const { access } = config;
	const issuer = access && `https://${access.team}.cloudflareaccess.com`;
	const jwks = keys ?? (issuer ? createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)) : undefined);

	/** Cloudflare has checked this already; checking again covers a request that did not come through it. */
	const accessToken = async (c: Context, audience: string): Promise<JWTPayload | undefined> => {
		const token = c.req.header("cf-access-jwt-assertion");
		if (!token || !issuer || !jwks) return undefined;
		try {
			return (await jwtVerify(token, jwks, { issuer, audience, algorithms: ["RS256"], requiredClaims: ["exp"] }))
				.payload;
		} catch (error) {
			log("http.refused", { error: errorKind(error) });
			return undefined;
		}
	};

	http.onError((error, c) => {
		if (error instanceof HTTPException) return error.getResponse();
		log("http.failed", { error: errorKind(error) });
		return c.json({ error: "internal" }, 500);
	});
	http.use(async (c, next) => {
		await next();
		const kept = c.req.path.startsWith("/assets/") && c.res.ok;
		c.header("cache-control", kept ? "public, max-age=31536000, immutable" : "no-store");
		c.header("x-content-type-options", "nosniff");
	});
	http.get("/health", (c) => c.text("ok"));

	const recent = new Map<string, number[]>();
	/** Everything that is wrong looks the same from outside: there is nothing here. */
	http.post("/webhooks/:account/:name", bodyLimit({ maxSize: 64_000 }), async (c) => {
		if (access && !(await accessToken(c, access.webhookAudience))) return c.notFound();
		const id = c.req.param("account");
		const hooks = app.accounts?.open().find((a) => a.id === id)?.parts.webhooks ?? {};
		const hook = Object.hasOwn(hooks, c.req.param("name")) ? hooks[c.req.param("name")] : undefined;
		const key = c.req.header("x-gitlab-token") ?? c.req.header("authorization")?.replace(/^Bearer /i, "");
		if (!hook || hook.secret.length < 32 || !same(key, hook.secret)) return c.notFound();
		const now = Date.now();
		const last = (recent.get(id) ?? []).filter((t) => now - t < 60_000);
		if (last.length >= 20) return c.json({ error: "rate" }, 429);
		recent.set(id, [...last, now]);
		const message = hook.read(await body(c), new Date(now));
		if (!message) return c.json({ error: "body" }, 400);
		await engine.receive(await app.mainThread(), `${id}:${message.key}`, message.text, `event:${id}`);
		return c.json({ ok: true }, 202);
	});

	if (!access && !config.apiToken) return http;
	const isOwner = async (c: Context): Promise<boolean> => {
		if (!access)
			return (
				same(c.req.header("authorization")?.replace(/^Bearer /i, ""), config.apiToken!) ||
				validSession(config.apiToken!, getCookie(c, COOKIE))
			);
		const email = (await accessToken(c, access.audience))?.email;
		return typeof email === "string" && email.toLowerCase() === access.email.toLowerCase();
	};
	const owner: MiddlewareHandler = async (c, next) => {
		if (!(await isOwner(c))) return c.json({ error: "forbidden" }, 403);
		if (!fromHere(c) && !config.origins.includes(c.req.header("origin")!)) return c.json({ error: "origin" }, 403);
		// Another website cannot send this type without a CORS check, which it never passes.
		if (c.req.method !== "GET" && !c.req.header("content-type")?.startsWith("application/json"))
			return c.json({ error: "type" }, 415);
		await next();
	};
	const api = new Hono();
	// These pages send the key themselves. They get no answer to what a browser sends with the cookie.
	if (config.origins.length > 0)
		api.use(cors({ origin: config.origins, allowHeaders: ["authorization", "content-type"], maxAge: 600 }));
	api.get("/session", async (c) => {
		const signedIn = await isOwner(c);
		const { language, assistant, owner: name, calls, timeZone } = me();
		return c.json({
			signedIn,
			by: access ? "access" : "token",
			language,
			// Who it is for is no business of anyone who has not signed in.
			profile: signedIn ? { assistant, owner: name, calls, timeZone } : null,
		} satisfies SessionInfo);
	});
	if (!access) {
		let wrong: number[] = [];
		/** Trades the key for a cookie that scripts cannot read, so the page never keeps the key. */
		api.post("/session", bodyLimit({ maxSize: 1000 }), async (c) => {
			if (!fromHere(c)) return c.json({ error: "origin" }, 403);
			wrong = wrong.filter((t) => Date.now() - t < 60_000);
			if (wrong.length >= 10) return c.json({ error: "rate" }, 429);
			const { token } = await body(c);
			if (typeof token !== "string" || !same(token.trim(), config.apiToken!)) {
				wrong.push(Date.now());
				return c.json({ error: "forbidden" }, 403);
			}
			// Not Secure: this is http on the machine itself, and Safari would drop it.
			setCookie(c, COOKIE, openSession(config.apiToken!), {
				httpOnly: true,
				sameSite: "Strict",
				path: "/api",
				maxAge: SESSION_SECONDS,
			});
			return c.json({ ok: true });
		});
	}
	// Its clients send the whole conversation along each time.
	api.post("/agent", owner, bodyLimit({ maxSize: 10_000_000 }), (c) => agUi(c, app));
	api.use(owner, bodyLimit({ maxSize: 200_000 }));

	/** What the owner calls the account that shows a conversation, as far as it is open. */
	const channelOf = (home: string | null) => {
		const id = home?.split(":")[0];
		return id === undefined ? null : (app.accounts?.open().find((a) => a.id === id)?.row.title ?? id);
	};
	api.get("/threads", async (c) =>
		c.json({
			threads: (await store.listThreads(200)).map(({ home, lastAt, ...t }) => ({
				...t,
				channel: channelOf(home),
				lastAt: lastAt?.toISOString() ?? null,
			})),
			main: await app.mainThread(),
		} satisfies ThreadList),
	);
	api.post("/threads", async (c) => {
		const { title } = await body(c);
		return c.json({ id: await store.createThread(typeof title === "string" ? title.slice(0, 200) : null) }, 201);
	});
	api.use("/threads/:id/*", async (c, next) =>
		(await store.thread(c.req.param("id")!)) ? next() : c.json({ error: "not_found" }, 404),
	);
	api.get("/threads/:id/messages", async (c) => {
		const before = Number(c.req.query("before") ?? Number.MAX_SAFE_INTEGER);
		const limit = Number(c.req.query("limit") ?? 50);
		if (!Number.isSafeInteger(before) || !Number.isInteger(limit) || limit < 1 || limit > 200)
			return c.json({ error: "query" }, 400);
		const id = c.req.param("id");
		// Asked first: one taken up in between is then shown twice for a moment rather than not at all.
		const queued = (await store.queued(id)).filter((i) => i.origin === "owner");
		const messages = (await store.history(id, before, limit)).reverse();
		return c.json({
			messages: messages.map((m) => ({ ...m, at: m.at.toISOString() })),
			queued: queued.map((i) => ({ id: i.id, text: i.text })),
			running: engine.running(id),
		} satisfies MessageList);
	});
	api.post("/threads/:id/messages", async (c) => {
		const { text, key, request } = await body(c);
		if (typeof text !== "string" || !text.trim() || typeof key !== "string" || !UUID.test(key))
			return c.json({ error: "body" }, 400);
		if (request !== undefined && !Number.isSafeInteger(request)) return c.json({ error: "body" }, 400);
		await desk?.entered(c.req.param("id"), false, "");
		// The same words as for a reply to the card in a channel.
		await engine.receive(c.req.param("id"), `web:${key}`, request ? `[↩ R${request}] ${text}` : text);
		return c.json({ ok: true }, 202);
	});
	api.post("/threads/:id/stop", async (c) => {
		await engine.stop(c.req.param("id"));
		return c.json({ ok: true });
	});
	api.post("/threads/:id/seen", async (c) => {
		await store.markSeen(c.req.param("id"));
		return c.json({ ok: true });
	});
	const approvalInfo = async (a: Approval): Promise<ApprovalInfo> => ({
		id: a.id,
		thread: a.thread_id,
		kind: a.kind,
		tool: a.tool,
		preview: a.preview,
		longDiff: (await longDiff(store.db, a)) !== undefined,
		// A question is over once it is answered; the call it belongs to goes on by itself.
		state:
			a.state === "executing" || (a.state === "approved" && a.kind === "write")
				? "doing"
				: a.state === "approved"
					? "done"
					: a.state,
		at: a.created_at.toISOString(),
		answeredAt: a.decided_at?.toISOString() ?? null,
	});
	api.get("/approvals", async (c) =>
		c.json({ approvals: await Promise.all((await store.pendingApprovals()).map(approvalInfo)) }),
	);
	/** What became of the latest ones; with ?thread= those of one conversation. */
	api.get("/approvals/answered", async (c) =>
		c.json({
			approvals: await Promise.all((await store.answeredApprovals(c.req.query("thread"), 50)).map(approvalInfo)),
		}),
	);
	api.get("/approvals/:id/diff", async (c) => {
		const id = c.req.param("id");
		const approval = UUID.test(id) ? await store.approval(id) : undefined;
		const diff = approval && (await longDiff(store.db, approval));
		return diff === undefined ? c.json({ error: "not_found" }, 404) : c.json({ diff });
	});
	api.post("/approvals/:id", async (c) => {
		const { approve } = await body(c);
		if (typeof approve !== "boolean" || !UUID.test(c.req.param("id"))) return c.json({ error: "body" }, 400);
		const outcome = await engine.decide(c.req.param("id"), approve);
		return c.json({ outcome }, outcome === "ok" ? 200 : 409);
	});

	api.get("/desk", async (c) =>
		c.json(desk ? await desk.overview() : ({ on: false, requests: [] } satisfies DeskInfo)),
	);
	if (desk) {
		const number = (c: Context) => (/^\d{1,9}$/.test(c.req.param("id") ?? "") ? Number(c.req.param("id")) : 0);
		const text = (value: unknown, max: number) =>
			typeof value === "string" && value.trim().length <= max ? value.trim().replace(/\s+/g, " ") : undefined;
		api.get("/topics", async (c) => c.json(await desk.topics()));
		/** 0: the main conversation. */
		api.get("/topics/:id/recent", async (c) => c.json({ recent: await desk.recent(number(c)) }));
		api.post("/topics", async (c) => {
			const given = await body(c);
			const [title, about] = [text(given.title, 60), text(given.about ?? "", 300)];
			if (!title || about === undefined) return c.json({ error: "body" }, 400);
			const topic = await desk.createTopic(title, about);
			return topic ? c.json({ id: topic.id }, 201) : c.json({ error: "taken" }, 409);
		});
		/** Changes what is given. */
		api.post("/topics/:id", async (c) => {
			const { title, about, closed } = await body(c);
			const [name, what] = [text(title ?? "", 60), text(about ?? "", 300)];
			if (name === undefined || what === undefined || (title !== undefined && !name))
				return c.json({ error: "body" }, 400);
			const change = { ...(name ? { title: name } : {}), ...(about === undefined ? {} : { about: what }) };
			if (closed !== undefined && typeof closed !== "boolean") return c.json({ error: "body" }, 400);
			const id = number(c);
			if (Object.keys(change).length > 0 && !(await desk.changeTopic(id, change)))
				return c.json({ error: "taken" }, 409);
			if (closed === true) await desk.closeTopic(id);
			if (closed === false) await desk.reopenTopic(id);
			return c.json({ ok: true });
		});
		api.get("/requests/:id/choices", async (c) => c.json({ choices: await desk.choices(number(c)) }));
		/** The buttons of the cards in a channel, by the same data. `said`: what to tell the owner. */
		api.post("/desk/press", async (c) => {
			const { data } = await body(c);
			if (typeof data !== "string") return c.json({ error: "body" }, 400);
			return c.json({ said: await desk.button(data) });
		});
		api.post("/drafts/:id/send", async (c) => {
			const { text } = await body(c);
			if (typeof text !== "string" || !text.trim() || text.length > 4000) return c.json({ error: "body" }, 400);
			return c.json({ said: await desk.sendDraft(number(c), text.trim()) });
		});
	}
	if (app.managed) api.route("/", manageApi(app.managed));
	/** Says what changed; the reader fetches it. Missed events do not matter: on reconnect it fetches everything again. */
	api.get("/events", (c) =>
		streamSSE(c, async (stream) => {
			const queue: ServerEvent[] = [];
			let wake = () => {};
			const add = (event: ServerEvent) => {
				// Text being written replaces its earlier versions, so a slow reader gets the latest one.
				const last =
					event.type === "live" ? queue.findLastIndex((e) => "thread" in e && e.thread === event.thread) : -1;
				if (last >= 0 && queue[last]!.type === "live") queue[last] = event;
				else queue.push(event);
				wake();
			};
			const leave = [
				engine.subscribe(add),
				desk?.subscribe(() => add({ type: "desk" })),
				app.onAccounts?.(() => add({ type: "accounts" })),
			];
			stream.onAbort(() => wake());
			try {
				await stream.writeSSE({ event: "ready", data: "{}" });
				while (!stream.aborted && !stream.closed) {
					const batch = queue.splice(0);
					for (const event of batch) await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
					if (batch.length > 0) await stream.sleep(100);
					if (queue.length > 0 || stream.aborted) continue;
					let timer: NodeJS.Timeout | undefined;
					const news = await new Promise<boolean>((resolve) => {
						wake = () => resolve(true);
						timer = setTimeout(() => resolve(false), 25_000);
					});
					clearTimeout(timer);
					if (!news) await stream.writeSSE({ event: "ping", data: "{}" }); // proxies close silent connections
				}
			} finally {
				for (const stop of leave) stop?.();
			}
		}),
	);
	api.all("*", (c) => c.json({ error: "not_found" }, 404));
	http.route("/api", api);
	http.route("/", webPage());
	return http;
}

/** False for what another website, also one on another port of this machine, makes the browser send. */
function fromHere(c: Context): boolean {
	const origin = c.req.header("origin");
	return !origin || URL.parse(origin)?.host === c.req.header("host");
}

export async function serveHttp(config: HttpConfig, app: App): Promise<{ port: number; close(): Promise<void> }> {
	const http = createHttp(config, app);
	return new Promise((resolve, reject) => {
		const server = serve({ fetch: http.fetch, hostname: config.host, port: config.port }, ({ port }) => {
			log("http.started", { port });
			resolve({
				port,
				close: () =>
					new Promise<void>((done) => {
						server.close(() => done());
						(server as Server).closeAllConnections(); // event streams never end by themselves
					}),
			});
		});
		server.once("error", reject);
	});
}
