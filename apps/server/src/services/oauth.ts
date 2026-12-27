import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import {
	discoverOAuthServerInfo,
	exchangeAuthorization,
	refreshAuthorization,
	registerClient,
	startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type {
	AuthorizationServerMetadata,
	OAuthClientInformationMixed,
	OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { say } from "../i18n/say.ts";
import { log } from "../log.ts";
import { me } from "../profile.ts";

export interface Grant {
	authServer: string;
	metadata?: AuthorizationServerMetadata;
	client: OAuthClientInformationMixed;
	resource?: string;
	accessToken: string;
	refreshToken?: string;
	expiresAt: number;
	/** What was granted, when the service says so. */
	scope?: string;
}

/** One file per sign-in, readable by this user only and replaced atomically. */
export class GrantFile {
	readonly path: string;
	constructor(directory: string, account: string) {
		if (!/^[a-z][a-z0-9-]*$/.test(account)) throw new Error("Invalid account name");
		this.path = join(directory, `${account}.json`);
	}
	async read(): Promise<Grant | undefined> {
		try {
			return JSON.parse(await readFile(this.path, "utf8"));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			throw error;
		}
	}
	async write(grant: Grant): Promise<void> {
		await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
		await chmod(dirname(this.path), 0o700);
		const temporary = `${this.path}.${randomBytes(6).toString("hex")}`;
		await writeFile(temporary, JSON.stringify(grant), { mode: 0o600, flag: "wx" });
		await rename(temporary, this.path);
	}
}

export class SignInRequired extends Error {
	constructor(account: string) {
		super(say().oauth.again(account));
		this.name = "SignInRequired";
	}
}

/** Current token; `rejected` is one the service just refused, so a newer one is needed. */
export type Tokens = (rejected?: string) => Promise<string>;

/** fetch that sends the token to `serverUrl`'s origin only, and retries once when the service refuses it. */
export function bearerFetch(serverUrl: string, tokens: Tokens, fetchFn: typeof fetch = fetch): typeof fetch {
	const { origin } = new URL(serverUrl);
	return async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (url.origin !== origin) throw new Error("A token may not go to another address");
		const send = (token: string) => {
			const headers = new Headers(init?.headers);
			headers.set("authorization", `Bearer ${token}`);
			// The token never follows a redirect; a caller may only ask to see where it points.
			return fetchFn(url, { ...init, headers, redirect: init?.redirect === "manual" ? "manual" : "error" });
		};
		const token = await tokens();
		const response = await send(token);
		if (response.status !== 401) return response;
		await response.body?.cancel();
		return send(await tokens(token));
	};
}

/** A key that the owner created by hand. When the service refuses it, only a new key helps. */
export const fixedToken =
	(name: string, key: string): Tokens =>
	async (rejected) => {
		if (rejected) throw new SignInRequired(name);
		return key;
	};

/** Token of the service account attached to the Google Cloud VM this runs on; nothing is stored on disk. */
export function vmToken(account: string, fetchFn: typeof fetch = fetch): Tokens {
	const get = async (path: string) => {
		const response = await fetchFn(
			`http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/${path}`,
			{
				headers: { "metadata-flavor": "Google" },
				signal: AbortSignal.timeout(5000),
			},
		);
		if (!response.ok) throw new Error("Metadata server error");
		return response;
	};
	let held: { token: string; until: number } | undefined;
	return async (rejected) => {
		if (held && held.token !== rejected && held.until > Date.now()) return held.token;
		if ((await (await get("email")).text()).trim() !== account)
			throw new Error("The VM runs as another service account");
		const { access_token, expires_in } = await (await get("token")).json();
		held = { token: access_token, until: Date.now() + (expires_in - 60) * 1000 };
		return access_token;
	};
}

/** GitHub reports a refused token request with status 200 and codes of its own. */
const GITHUB_ERRORS: Record<string, string> = {
	bad_refresh_token: "invalid_grant",
	bad_verification_code: "invalid_grant",
	incorrect_client_credentials: "invalid_client",
};
const tokenFetch =
	(fetchFn: typeof fetch): typeof fetch =>
	async (url, init) => {
		const response = await fetchFn(url, { ...init, signal: AbortSignal.timeout(20_000) });
		if (!response.ok) return response;
		const { error } = await response
			.clone()
			.json()
			.catch(() => ({}));
		return error ? Response.json({ error: GITHUB_ERRORS[error] ?? error }, { status: 400 }) : response;
	};

const expiry = (tokens: OAuthTokens) => Date.now() + (tokens.expires_in ?? 3600) * 1000;

/**
 * Access tokens of one sign-in. Several services can share it. Refreshes never overlap: Notion and GitHub replace the
 * refresh token each time, and using the old one twice can revoke the whole sign-in.
 */
export class TokenSource {
	readonly account: string;
	readonly #file: GrantFile;
	readonly #fetch: typeof fetch;
	#grant: Grant | undefined;
	#refreshing: Promise<string> | undefined;

	constructor(account: string, file: GrantFile, fetchFn: typeof fetch = fetch) {
		this.account = account;
		this.#file = file;
		this.#fetch = fetchFn;
	}

	/** `rejected`: a token the service just refused, so a newer one is needed even if it has not expired. */
	async token(rejected?: string): Promise<string> {
		if (this.#refreshing) return this.#refreshing;
		this.#refreshing = this.#current(rejected).finally(() => {
			this.#refreshing = undefined;
		});
		return this.#refreshing;
	}

	async #current(rejected?: string): Promise<string> {
		this.#grant ??= await this.#file.read();
		const grant = this.#grant;
		if (!grant) throw new SignInRequired(this.account);
		if (grant.accessToken !== rejected && grant.expiresAt - Date.now() > 60_000) return grant.accessToken;
		if (!grant.refreshToken) throw new SignInRequired(this.account);
		let tokens: OAuthTokens;
		try {
			tokens = await refreshAuthorization(grant.authServer, {
				...(grant.metadata ? { metadata: grant.metadata } : {}),
				clientInformation: grant.client,
				refreshToken: grant.refreshToken,
				...(grant.resource ? { resource: new URL(grant.resource) } : {}),
				fetchFn: tokenFetch(this.#fetch),
			});
		} catch (error) {
			// The SDK gives these a stable errorCode; anything else may be temporary.
			const code = (error as { errorCode?: string }).errorCode;
			if (code === "invalid_grant" || code === "invalid_client" || code === "unauthorized_client") {
				log("oauth.sign_in_required", { account: this.account, code });
				throw new SignInRequired(this.account);
			}
			throw error;
		}
		this.#grant = {
			...grant,
			accessToken: tokens.access_token,
			refreshToken: tokens.refresh_token ?? grant.refreshToken,
			expiresAt: expiry(tokens),
		};
		await this.#file.write(this.#grant);
		log("oauth.refreshed", { account: this.account });
		return this.#grant.accessToken;
	}

	fetchFor(serverUrl: string): typeof fetch {
		return bearerFetch(serverUrl, (rejected) => this.token(rejected), this.#fetch);
	}
}

export interface SignInOptions {
	serverUrl: string;
	/** A client registered by hand. Without one the app registers itself with the service. */
	client?: OAuthClientInformationMixed;
	/** Set for a service that does not publish where to sign in. */
	authServer?: { url: string; metadata: AuthorizationServerMetadata };
	scope?: string;
	extraParams?: Record<string, string>;
	port: number;
	/** Name of this machine in the callback address, as registered with the service. */
	host?: "127.0.0.1" | "localhost";
	/** Shows the address to open in a browser. */
	open: (url: string) => void;
	timeoutMs?: number;
	fetch?: typeof fetch;
}

/** Signs in through the browser, with PKCE and a callback on this machine only. */
export async function signIn(options: SignInOptions): Promise<Grant> {
	const fetchFn = options.fetch ?? fetch;
	const info = options.authServer
		? {
				authorizationServerUrl: options.authServer.url,
				authorizationServerMetadata: options.authServer.metadata,
				resourceMetadata: undefined,
			}
		: await discoverOAuthServerInfo(options.serverUrl, { fetchFn });
	const authServer = info.authorizationServerUrl;
	const metadata = info.authorizationServerMetadata;
	const resource = info.resourceMetadata?.resource;
	// The token would work for whatever this names, so it must be the service we are connecting.
	if (resource && !options.serverUrl.startsWith(resource.replace(/\/$/, "")))
		throw new Error("The service gives a wrong address for itself");
	const redirectUrl = `http://${options.host ?? "127.0.0.1"}:${options.port}/callback`;
	const client =
		options.client ??
		(await registerClient(authServer, {
			...(metadata ? { metadata } : {}),
			clientMetadata: {
				client_name: me().assistant,
				redirect_uris: [redirectUrl],
				grant_types: ["authorization_code", "refresh_token"],
				response_types: ["code"],
				token_endpoint_auth_method: "none",
			},
			fetchFn,
		}));
	const state = randomBytes(24).toString("base64url");
	const scope = options.scope ?? info.resourceMetadata?.scopes_supported?.join(" ");
	const common = {
		...(metadata ? { metadata } : {}),
		clientInformation: client,
		...(resource ? { resource: new URL(resource) } : {}),
	};
	const { authorizationUrl, codeVerifier } = await startAuthorization(authServer, {
		...common,
		redirectUrl,
		state,
		...(scope ? { scope } : {}),
	});
	for (const [key, value] of Object.entries(options.extraParams ?? {})) authorizationUrl.searchParams.set(key, value);

	const code = await new Promise<string>((resolve, reject) => {
		const server = createServer((request, response) => {
			const url = new URL(request.url ?? "/", redirectUrl);
			if (url.pathname !== "/callback") return void response.writeHead(404).end();
			const issuer = url.searchParams.get("iss");
			const answer = url.searchParams.get("code");
			const valid = url.searchParams.get("state") === state && (!issuer || !metadata || issuer === metadata.issuer);
			response.writeHead(valid && answer ? 200 : 400, { "content-type": "text/plain; charset=utf-8" });
			response.end(valid && answer ? say().oauth.signedIn : say().oauth.notSignedIn);
			if (!valid) return; // someone else's request; keep waiting for ours
			finish(() => (answer ? resolve(answer) : reject(new Error(say().oauth.refused))));
		});
		const timer = setTimeout(() => finish(() => reject(new Error(say().oauth.timeout))), options.timeoutMs ?? 300_000);
		const finish = (then: () => void) => {
			clearTimeout(timer);
			server.close();
			then();
		};
		server.on("error", (error) => finish(() => reject(error)));
		server.listen(options.port, "127.0.0.1", () => options.open(authorizationUrl.href));
	});

	const tokens = await exchangeAuthorization(authServer, {
		...common,
		authorizationCode: code,
		codeVerifier,
		redirectUri: redirectUrl,
		fetchFn: tokenFetch(fetchFn),
	});
	return {
		authServer: String(authServer),
		...(metadata ? { metadata } : {}),
		client,
		...(resource ? { resource } : {}),
		accessToken: tokens.access_token,
		...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
		expiresAt: expiry(tokens),
		...(tokens.scope ? { scope: tokens.scope } : {}),
	};
}
