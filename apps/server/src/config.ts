import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { say } from "./i18n/say.ts";

const root = resolve(import.meta.dirname, "../../..");
/** Keys and sign-ins, in secrets/ of the repository unless told otherwise. Git ignores it. */
export const secretsPath = process.env.LINHCHI_SECRETS ?? join(root, "secrets");

/** Folders with a SKILL.md, each a skill. */
export const skillsPath = process.env.LINHCHI_SKILLS ?? join(root, "skills");

/** Conversations, notes and everything else that is remembered, in one file. Git ignores the folder. */
export const databasePath = resolve(process.env.LINHCHI_DATABASE ?? join(root, "data/linhchi.db"));
export const modelId = process.env.LINHCHI_MODEL ?? "claude-sonnet-5-6";

export const secretPath = (name: string) => join(secretsPath, name);
export function optionalSecret(name: string): string | undefined {
	try {
		return readFileSync(secretPath(name), "utf8").trim() || undefined;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

/** What is missing is for the owner to fix, so it is said plainly, without a stack trace. */
function stop(reason: string): never {
	console.error(reason);
	process.exit(1);
}

function secret(name: string): string {
	return optionalSecret(name) ?? stop(say().config.missing(name));
}

export interface HttpConfig {
	host: string;
	port: number;
	/** Cloudflare Access: its team name, the audience tags of the two applications, and the owner's address. */
	access: { team: string; audience: string; webhookAudience: string; email: string } | undefined;
	/** Other websites that may use the API from a browser, such as a page of the owner's own. */
	origins: string[];
	/** Stands in for Access where there is none. */
	apiToken: string | undefined;
}

/**
 * The owner's identity comes from Cloudflare Access; where there is none, a key in secrets/api-token takes its place. It
 * is made when it is missing, as without it nobody could sign in.
 */
export function http(): HttpConfig {
	const {
		ACCESS_TEAM: team,
		ACCESS_AUD: audience,
		ACCESS_WEBHOOK_AUD: webhookAudience,
		OWNER_EMAIL: email,
	} = process.env;
	const all = [team, audience, webhookAudience, email];
	if (all.some(Boolean) && !all.every(Boolean)) stop(say().config.access);
	const config: HttpConfig = {
		host: process.env.HTTP_HOST ?? "127.0.0.1",
		port: Number(process.env.HTTP_PORT ?? 8787),
		access: team && audience && webhookAudience && email ? { team, audience, webhookAudience, email } : undefined,
		origins: (process.env.HTTP_ORIGINS ?? "").split(",").flatMap((o) => o.trim().replace(/\/$/, "") || []),
		apiToken: undefined,
	};
	if (config.access) return config;
	config.apiToken = optionalSecret("api-token") ?? newApiToken();
	if (config.apiToken.length < 32) stop(say().config.short("api-token"));
	return config;
}

function newApiToken(): string {
	const token = randomBytes(32).toString("hex");
	mkdirSync(secretsPath, { recursive: true, mode: 0o700 });
	writeFileSync(secretPath("api-token"), `${token}\n`, { mode: 0o600 });
	return token;
}

export const anthropicKey = () => secret("anthropic-api-key");
