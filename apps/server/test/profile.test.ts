import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { say } from "../src/i18n/say.ts";
import { classify } from "../src/memory/memory.ts";
import { persona } from "../src/persona.ts";
import { changeProfile, type Profile, setProfile } from "../src/profile.ts";
import { nextRun } from "../src/schedules/schedules.ts";
import { allServices } from "../src/services/services.ts";
import { triagePrompt } from "../src/slack/triage.ts";
import { workTime } from "../src/slack/worktime.ts";
import { addDays, at, dayOf, offset, stamp, when } from "../src/time.ts";
import { TESTER } from "./profile.ts";

/** Someone else altogether: another language, a zone with summer time, other working days, no accounts. */
const ADA: Profile = {
	...TESTER,
	...{ assistant: "Max", owner: "Ada", language: "en", timeZone: "America/New_York" },
	...{ workdays: [0, 1, 2, 3, 4], opens: "10:00", closes: "16:00" },
	...{ google: [], ledger: null, cloud: null, reviewBots: "", about: "Teaches maths." },
};
afterEach(() => setProfile(TESTER));

test("takes only what can be used, and names the field that cannot", () => {
	const ok = changeProfile({ owner: "  Zoë O’Neil ", workdays: [5, 1, 1] }, TESTER);
	assert.ok("profile" in ok);
	assert.deepEqual([ok.profile.owner, ok.profile.workdays, ok.profile.assistant], ["Zoë O’Neil", [1, 5], "Linh Chi"]);
	const google = (over: object) => [{ name: "work", email: "a@b.c", groups: ["gmail"], ...over }];
	for (const [key, values] of Object.entries({
		assistant: ["", "a".repeat(41), "x</notes>", "a\nb", 5],
		owner: [""],
		language: ["fr"],
		calls: [{ self: "em" }, "em"],
		timeZone: ["Mars/Base", "", 7],
		workdays: [[], [7], "1"],
		opens: ["9:00", "24:00"],
		closes: ["08:00", "x"],
		about: ["a".repeat(4001)],
		google: [google({ name: "Work" }), google({ email: "a" }), google({ groups: [] }), [...google({}), ...google({})]],
		slackKey: ["../token", "a/x"],
		ledger: [
			{ url: "file:///etc/passwd", web: "https://a.b" },
			{ url: "https://u:p@a.b", web: "https://a.b" },
		],
		cloud: [{ project: "x; rm", serviceAccount: "a@b.iam.gserviceaccount.com" }],
	}))
		for (const value of values)
			assert.deepEqual(changeProfile({ [key]: value }, TESTER), { wrong: key }, `${key} ${JSON.stringify(value)}`);
	assert.ok("profile" in changeProfile({ unknown: 1 }, TESTER));
});

test("clocks follow the owner's zone, also across summer time", () => {
	setProfile(ADA);
	const iso = (day: string, time?: string) => at(day, time).toISOString();
	assert.equal(iso("2026-03-07", "09:00"), "2026-03-07T14:00:00.000Z");
	assert.equal(iso("2026-03-08", "09:00"), "2026-03-08T13:00:00.000Z");
	assert.equal(iso("2026-03-08", "02:30"), "2026-03-08T07:30:00.000Z", "a time that the change skips");
	assert.equal(iso("2026-11-01", "09:00"), "2026-11-01T14:00:00.000Z");
	assert.equal(dayOf(new Date("2026-07-02T03:59:00Z")), "2026-07-01");
	assert.equal(addDays("2026-10-31", 2), "2026-11-02");
	assert.equal(offset(new Date("2026-07-01T00:00:00Z")), "-04:00");
	assert.equal(stamp(new Date("2026-12-14T11:31:36Z")), "[Mon 2026-12-14 06:31:36 -05]");
	assert.equal(when(new Date("2026-12-14T11:31:36Z")), "06:31 14 Dec");
	assert.equal(
		nextRun({ cron: "0 8 * * *", once_at: null }, new Date("2026-03-07T14:00:00Z"))!.toISOString(),
		"2026-03-08T12:00:00.000Z",
	);
	setProfile({ ...ADA, timeZone: "Asia/Kolkata" });
	assert.equal(stamp(new Date("2026-12-14T11:31:36Z")), "[Mon 2026-12-14 17:01:36 +05:30]");
});

test("nobody is disturbed outside their own working days and hours", () => {
	setProfile(ADA);
	const from = (time: string) => workTime(new Date(`${time}-05:00`)).toISOString();
	assert.equal(from("2026-12-13T11:00:00"), "2026-12-13T16:00:00.000Z", "Sunday is a working day here");
	assert.equal(from("2026-12-10T17:00:00"), "2026-12-13T15:00:00.000Z", "from Thursday evening to Sunday");
});

test("the model hears of this owner only, and of what is connected", () => {
	setProfile(ADA);
	const bare = persona(new Set());
	assert.match(bare, /^You are Max, the personal assistant of Ada .*Write to the owner in English\./);
	assert.match(bare, /Teaches maths\./);
	assert.match(bare, /America\/New_York/);
	for (const text of [bare, triagePrompt()]) assert.doesNotMatch(text, /Minh|Linh Chi|Vietnam|\bem\b|undefined/);
	assert.doesNotMatch(bare, /slack_work|bank_notification|gcloud|calendar_|get_code/);
	assert.match(persona(new Set(["slack", "github"])), /<slack_work>[\s\S]*Never show tokens/);

	setProfile({ ...TESTER, ledger: { url: "http://l/mcp", web: "https://l.example" } });
	const full = persona(new Set(["gmail_work", "ezbookkeeping"]));
	assert.match(full, /Call yourself “em” and the owner “anh”/);
	assert.match(full, /work is work@example\.com \(mail\)/);
	assert.doesNotMatch(full, /me@example\.com/, "an account without a sign-in is not promised");
	assert.match(full, /<bank_notification>[\s\S]*https:\/\/l\.example/);
});

test("services follow the accounts of the profile", () => {
	const names = () => allServices().map((s) => s.name);
	assert.ok(names().includes("calendar_work") && names().includes("gmail_personal"));
	assert.ok(!names().includes("calendar_personal"));
	setProfile(ADA);
	assert.ok(!names().some((n) => /work|personal|ezbookkeeping|gcloud/.test(n)));
});

test("what a person reads is in their language, and labels of both stay valid", () => {
	assert.equal(say().approvals.approved, "✅ Anh đã đồng ý");
	setProfile({ ...TESTER, calls: { self: "mình", owner: "chị" } });
	assert.equal(say().approvals.approved, "✅ Chị đã đồng ý");
	setProfile(ADA);
	// The setup asks Vietnamese owners how they are addressed.
	const all = JSON.stringify({ ...say(), setup: "" }, (_, v) => (typeof v === "function" ? String(v) : v));
	assert.doesNotMatch(all, /[ăđơưạ-ỹ]/i);
	assert.equal(classify("Preference: doesn't like meetings before ten").category, "personal");
	assert.equal(classify("Sở thích: Anh thích trà").category, "personal");
	for (const bad of [
		"Preference: phone is on the desk",
		"Project: Atlas budget doubled",
		"Personal: bank account at X",
	])
		assert.throws(() => classify(bad), bad);
});
