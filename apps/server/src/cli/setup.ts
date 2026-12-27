/**
 * Asks the owner who they are: npm run setup
 * Or takes the answers from a file: npm run setup -- profile.json. Its field accounts lists accounts to add, as
 * {"plugin", "name"?, "title"?, "following"?, "fields"}; keys may be left out when their files are in secrets/ already.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { follow } from "../accounts/following.ts";
import { optionalSecret, secretPath } from "../config.ts";
import { say } from "../i18n/say.ts";
import { errorKind } from "../log.ts";
import { openAccounts, openStore } from "../open.ts";
import { changeProfile, DEFAULT, loadProfile, me, type Profile, saveProfile, setProfile } from "../profile.ts";
import { Schedules } from "../schedules/schedules.ts";

function keep(name: string, value: string): void {
	const path = secretPath(name);
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	// Never replaces a key that is there.
	writeFileSync(path, `${value}\n`, { mode: 0o600, flag: "wx" });
}

function readAnswers(file: string): Record<string, unknown> {
	let input: unknown;
	try {
		input = JSON.parse(readFileSync(file, "utf8"));
	} catch {}
	if (typeof input !== "object" || input === null || Array.isArray(input)) {
		console.error(say().setup.badFile(file));
		process.exit(1);
	}
	return input as Record<string, unknown>;
}

function profileFrom(answers: Record<string, unknown>, base: Profile): Profile {
	const changed = changeProfile(answers, base);
	if ("wrong" in changed) {
		console.error(say().profile[changed.wrong]);
		process.exit(1);
	}
	return changed.profile;
}

async function interview(base: Profile): Promise<Profile> {
	let hidden = false;
	const output = new Writable({
		write(chunk, _encoding, done) {
			if (!hidden) process.stdout.write(chunk);
			done();
		},
	});
	const terminal = process.stdin.isTTY === true;
	const input = createInterface({ input: process.stdin, output, terminal });
	const lines = input[Symbol.asyncIterator]();
	const read = async (prompt: string, secret = false): Promise<string> => {
		if (secret) process.stdout.write(prompt);
		hidden = secret;
		input.setPrompt(secret ? "" : prompt);
		input.prompt();
		const { value, done } = await lines.next();
		hidden = false;
		if (secret && terminal) process.stdout.write("\n");
		if (done) process.exit(1);
		return value.trim();
	};

	let draft = base;
	/** Asks until the answer can be used. Enter keeps what is there. */
	const ask = async (question: string, shown: string, change: (answer: string) => Partial<Profile>): Promise<void> => {
		for (;;) {
			const answer = await read(`${question}${shown ? ` [${shown}]` : ""}: `);
			if (!answer && shown) return;
			const patch = change(answer);
			// The owner's name is not known at the first questions.
			const changed = changeProfile(patch, { ...draft, owner: draft.owner || "x" });
			if ("profile" in changed) {
				draft = { ...changed.profile, owner: patch.owner === undefined ? draft.owner : changed.profile.owner };
				setProfile(draft);
				return;
			}
			console.log(say().profile[changed.wrong]);
		}
	};
	await ask("Language / Ngôn ngữ (en, vi)", draft.language, (a) => ({ language: a as Profile["language"] }));
	const words = say().setup;
	console.log(words.intro);
	await ask(words.assistant, draft.assistant, (a) => ({ assistant: a }));
	await ask(words.owner, draft.owner, (a) => ({ owner: a }));
	if (draft.language === "vi") {
		await ask(words.self, draft.calls.self, (a) => ({ calls: { ...draft.calls, self: a } }));
		await ask(words.calls, draft.calls.owner, (a) => ({ calls: { ...draft.calls, owner: a } }));
	}
	await ask(words.timeZone, draft.timeZone, (a) => ({ timeZone: a }));
	// Both at once: a new start may be after the old end.
	for (;;) {
		const opens = (await read(`${words.opens} [${draft.opens}]: `)) || draft.opens;
		const closes = (await read(`${words.closes} [${draft.closes}]: `)) || draft.closes;
		const changed = changeProfile({ opens, closes }, draft);
		if ("profile" in changed) {
			draft = changed.profile;
			break;
		}
		console.log(say().profile[changed.wrong]);
	}
	console.log(words.secrets);
	const name = "anthropic-api-key";
	if (optionalSecret(name)) console.log(words.kept(name));
	else {
		let value = await read(`${words.anthropic}: `, true);
		while (value && !/^sk-ant-\S+$/.test(value)) {
			console.log(words.badKey);
			value = await read(`${words.anthropic}: `, true);
		}
		if (value) keep(name, value);
	}
	input.close();
	return draft;
}

const { db, store, close } = await openStore();
const base = (await loadProfile(store)) ? me() : DEFAULT;
const file = process.argv[2];
const answers = file ? readAnswers(file) : {};
await saveProfile(store, file ? profileFrom(answers, base) : await interview(base));

const words = say().setup;
console.log(words.saved(me().owner));
const schedules = new Schedules(db);
if (await schedules.seed()) console.log(words.seeded);
else await schedules.replan();
if (!optionalSecret("api-token")) keep("api-token", randomBytes(32).toString("hex"));

if (Array.isArray(answers.accounts)) {
	const { accounts, accountStore } = await openAccounts(db);
	for (const a of answers.accounts) {
		const id = a.name ? `${a.plugin}-${a.name}` : String(a.plugin);
		try {
			await accounts.declare(id, String(a.plugin), String(a.title ?? ""), a.fields ?? {});
			if (typeof a.following === "boolean") await follow(accountStore, id, a.following);
			console.log(words.account(id));
		} catch (error) {
			console.error(`${id}: ${error instanceof Error ? error.message : errorKind(error)}`);
			process.exitCode = 1;
		}
	}
}

const steps = [words.web, words.start, words.connections, words.restart];
if (!optionalSecret("anthropic-api-key")) steps.unshift(words.later("anthropic-api-key"));
console.log(`\n${words.next}`);
for (const step of steps) console.log(`- ${step}`);
await close();
