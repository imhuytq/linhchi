import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { say } from "./i18n/say.ts";

const root = resolve(import.meta.dirname, "../../..");
/** Keys and sign-ins, in secrets/ of the repository unless told otherwise. Git ignores it. */
const secrets = process.env.LINHCHI_SECRETS ?? join(root, "secrets");

export const paths = {
	grants: join(secrets, "oauth"),
	googleClient: join(secrets, "google-oauth.json"),
	githubApp: join(secrets, "github-app.json"),
};
export const databaseUrl = process.env.DATABASE_URL ?? "postgres://postgres@127.0.0.1:55433/linhchi";
export const modelId = process.env.LINHCHI_MODEL ?? "claude-sonnet-5-6";

/** Google Cloud services work only on the VM, whose service account they use. */
export const onVm = process.env.LINHCHI_VM === "1";

export const secretPath = (name: string) => join(secrets, name);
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
	/** Stands in for Access on the Mac. Ignored where Access is configured. */
	apiToken: string | undefined;
	bankSecret: string | undefined;
}

/**
 * The HTTP server, when anything needs it. The owner's identity comes from Cloudflare Access; on the Mac, where there is no
 * Access, a token in secrets/api-token takes its place.
 */
export function http(): HttpConfig | undefined {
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
		apiToken: optionalSecret("api-token"),
		bankSecret: optionalSecret("bank-webhook-secret"),
	};
	for (const [value, file] of [
		[config.apiToken, "api-token"],
		[config.bankSecret, "bank-webhook-secret"],
	] as const)
		if (value !== undefined && value.length < 32) stop(say().config.short(file));
	return config.access || config.apiToken || config.bankSecret ? config : undefined;
}

/** Lets Slack tell at once what is new. Without it the app only searches, once a minute. */
export function slackAppToken(): string | undefined {
	const token = optionalSecret("slack-app-token");
	if (token && !token.startsWith("xapp-")) stop(say().config.slackApp);
	return token;
}

export const anthropicKey = () => secret("anthropic-api-key");
export function telegram(): { token: string; ownerId: number } {
	const token = secret("telegram-bot-token");
	const ownerId = Number(secret("telegram-owner-id"));
	if (!Number.isSafeInteger(ownerId) || ownerId <= 0) stop(say().config.ownerId);
	return { token, ownerId };
}
