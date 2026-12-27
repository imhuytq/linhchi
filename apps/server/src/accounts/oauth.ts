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
import { bearerFetch, SignInRequired } from "../plugin.ts";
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
	timeoutMs?: number;
	fetch?: typeof fetch;
}

/** A sign-in that waits for the owner in the browser. */
export interface OpenSignIn {
	/** To open in a browser. */
	url: string;
	/** Rejects when it was refused, took too long, or was given up. */
	grant: Promise<Grant>;
	/**
	 * For a browser on another machine, which cannot come back to this one: the address it ended up at. False when that
	 * is not an answer to this sign-in.
	 */
	answer(address: string): boolean;
	cancel(): void;
}

/** Signs in through the browser, with PKCE and a callback on this machine only. */
export async function signIn(options: SignInOptions): Promise<OpenSignIn> {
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

	const { promise: code, resolve, reject } = Promise.withResolvers<string>();
	const finish = (then: () => void) => {
		clearTimeout(timer);
		server.close();
		then();
	};
	/** Undefined: not meant for this sign-in, so it keeps waiting. */
	const take = (address: string): boolean | undefined => {
		const url = URL.parse(address.trim(), redirectUrl);
		const issuer = url?.searchParams.get("iss");
		if (!url || url.searchParams.get("state") !== state || (issuer && metadata && issuer !== metadata.issuer))
			return undefined;
		const answer = url.searchParams.get("code");
		finish(() => (answer ? resolve(answer) : reject(new Error(say().oauth.refused))));
		return answer !== null;
	};
	const server = createServer((request, response) => {
		if (!/^\/callback(\?|$)/.test(request.url ?? "")) return void response.writeHead(404).end();
		const ok = take(request.url!);
		response.writeHead(ok ? 200 : 400, { "content-type": "text/plain; charset=utf-8", connection: "close" });
		response.end(ok ? say().oauth.signedIn : say().oauth.notSignedIn);
	});
	const timer = setTimeout(() => finish(() => reject(new Error(say().oauth.timeout))), options.timeoutMs ?? 300_000);
	await new Promise<void>((listening, failed) => {
		server.once("error", (error) => {
			clearTimeout(timer);
			failed(error);
		});
		server.listen(options.port, "127.0.0.1", listening);
	});

	const grant = code.then(async (authorizationCode): Promise<Grant> => {
		const tokens = await exchangeAuthorization(authServer, {
			...common,
			authorizationCode,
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
	});
	grant.catch(() => {}); // whoever waits for it hears of it
	return {
		url: authorizationUrl.href,
		grant,
		answer: (address) => take(address) !== undefined,
		cancel: () => finish(() => reject(new Error(say().oauth.timeout))),
	};
}
