/** Signs in to one account in the browser: npm run connect -- notion | github | google-NAME of an account in the profile */
import { readFileSync } from "node:fs";
import { paths } from "../config.ts";
import { say } from "../i18n/say.ts";
import { errorKind } from "../log.ts";
import { openDatabase } from "../open.ts";
import { GrantFile, type SignInOptions, signIn } from "../services/oauth.ts";
import { allServices, googleScope } from "../services/services.ts";

const { pool } = await openDatabase();
await pool.end();
const words = say().cli;
const account = process.argv[2] ?? "";
const urls = new Map(
	allServices().flatMap((s) => ("account" in s.connect ? [[s.connect.account, s.connect.url] as const] : [])),
);
const serverUrl = urls.get(account);
if (!serverUrl) {
	console.error(words.accounts([...urls.keys()].join(", ")));
	process.exit(2);
}

const options: SignInOptions = {
	serverUrl,
	port: 27895,
	open: (url) => console.log(words.openUrl(url)),
};
const metadata = (issuer: string, authorization_endpoint: string, token_endpoint: string) => ({
	url: issuer,
	metadata: {
		issuer,
		authorization_endpoint,
		token_endpoint,
		response_types_supported: ["code"],
		code_challenge_methods_supported: ["S256"],
		token_endpoint_auth_methods_supported: ["client_secret_post"],
	},
});
const client = ({ client_id, client_secret }: { client_id: string; client_secret: string }) => ({
	client_id,
	client_secret,
});
const google = googleScope(account);
if (google) {
	options.client = client(JSON.parse(readFileSync(paths.googleClient, "utf8")).installed);
	options.scope = google.scope;
	options.authServer = metadata(
		"https://accounts.google.com",
		"https://accounts.google.com/o/oauth2/v2/auth",
		"https://oauth2.googleapis.com/token",
	);
	options.extraParams = { access_type: "offline", prompt: "consent", login_hint: google.email };
	console.log(words.pickGoogle(google.email));
} else if (account === "github") {
	options.client = client(JSON.parse(readFileSync(paths.githubApp, "utf8")));
	const github = "https://github.com/login/oauth";
	options.authServer = metadata(github, `${github}/authorize`, `${github}/access_token`);
	options.host = "localhost"; // the callback registered with the GitHub App
	options.port = 27890;
}

/** A wrong account would be labelled as the right one from then on, so ask Google whose data this is. */
async function checkGoogle(token: string, granted: string, want: { email: string; scope: string }): Promise<void> {
	const have = new Set(granted.split(" "));
	if (want.scope.split(" ").some((s) => !have.has(s))) throw new Error(words.notAllTicked);
	const [url, pick]: [string, (body: Record<string, string>) => string | undefined] = want.scope.includes(
		"gmail.readonly",
	)
		? ["https://gmail.googleapis.com/gmail/v1/users/me/profile", (b) => b.emailAddress]
		: ["https://www.googleapis.com/calendar/v3/calendars/primary", (b) => b.id];
	const response = await fetch(url, {
		headers: { authorization: `Bearer ${token}` },
		signal: AbortSignal.timeout(20_000),
	});
	if (!response.ok) throw new Error(words.cannotCheck(response.status));
	if (pick(await response.json()) !== want.email) throw new Error(words.wrongAccount(want.email));
}

try {
	const grant = await signIn(options);
	if (!grant.refreshToken) throw new Error(words.noRefresh);
	if (google) await checkGoogle(grant.accessToken, grant.scope ?? "", google);
	await new GrantFile(paths.grants, account).write(grant);
	console.log(words.signedIn(account));
	process.exit(0);
} catch (error) {
	console.error(
		words.notSignedIn(
			`${errorKind(error)}${error instanceof Error && error.constructor === Error ? `: ${error.message}` : ""}`,
		),
	);
	process.exit(1);
}
