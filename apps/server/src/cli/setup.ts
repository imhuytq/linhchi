/**
 * Asks the owner who they are and which accounts they have: npm run setup
 * Or takes the answers from a file: npm run setup -- profile.json
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { optionalSecret, secretPath } from "../config.ts";
import { say } from "../i18n/say.ts";
import { openPool } from "../open.ts";
import {
	changeProfile,
	DEFAULT,
	type GoogleAccount,
	loadProfile,
	me,
	type Profile,
	saveProfile,
	setProfile,
} from "../profile.ts";
import { Schedules } from "../schedules/schedules.ts";

function keep(name: string, value: string): void {
	const path = secretPath(name);
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	// Never replaces a key that is there.
	writeFileSync(path, `${value}\n`, { mode: 0o600, flag: "wx" });
}

function fromFile(file: string, base: Profile): Profile {
	let input: unknown;
	try {
		input = JSON.parse(readFileSync(file, "utf8"));
	} catch {}
	if (typeof input !== "object" || input === null || Array.isArray(input)) {
		console.error(say().setup.badFile(file));
		process.exit(1);
	}
	const changed = changeProfile(input as Record<string, unknown>, base);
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
	const yes = async (question: string) =>
		(await read(`${question} (${say().setup.yesNo}): `)).toLowerCase().startsWith(say().setup.yes);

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
	for (const a of draft.google) console.log(`${a.name}: ${a.email}`);
	while (await yes(words.googleMore)) {
		const account = {
			name: await read(`${words.googleName}: `),
			email: await read(`${words.googleEmail}: `),
			groups: (await read(`${words.googleGroups}: `)).split(/[\s,]+/) as GoogleAccount["groups"],
		};
		const changed = changeProfile({ google: [...draft.google, account] }, draft);
		if ("profile" in changed) draft = changed.profile;
		else console.log(say().profile[changed.wrong]);
	}

	console.log(words.secrets);
	for (const [name, question, right, secret] of [
		["anthropic-api-key", words.anthropic, /^sk-ant-\S+$/, true],
		["telegram-bot-token", words.telegram, /^\d+:[\w-]{30,}$/, true],
		["telegram-owner-id", words.telegramId, /^[1-9]\d*$/, false],
	] as const) {
		if (optionalSecret(name)) {
			console.log(words.kept(name));
			continue;
		}
		let value = await read(`${question}: `, secret);
		while (value && !right.test(value)) {
			console.log(words.badKey);
			value = await read(`${question}: `, secret);
		}
		if (value) keep(name, value);
	}
	input.close();
	return draft;
}

const { pool, store } = await openPool();
const base = (await loadProfile(store)) ? me() : DEFAULT;
const file = process.argv[2];
await saveProfile(store, file ? fromFile(file, base) : await interview(base));

const words = say().setup;
console.log(words.saved(me().owner));
const schedules = new Schedules(pool);
if (await schedules.seed()) console.log(words.seeded);
else await schedules.replan();
if (!optionalSecret("api-token")) keep("api-token", randomBytes(32).toString("hex"));

const unsigned = me().google.map((a) => `google-${a.name}`);
const signedIn = (account: string) => optionalSecret(`oauth/${account}.json`) !== undefined;
const steps = [words.web, words.start, words.restart];
const missing = unsigned.filter((account) => !signedIn(account));
if (missing.length > 0) steps.unshift(words.signIn(missing));
for (const name of ["telegram-owner-id", "telegram-bot-token", "anthropic-api-key"])
	if (!optionalSecret(name)) steps.unshift(words.later(name));
console.log(`\n${words.next}`);
for (const step of steps) console.log(`- ${step}`);
await pool.end();
