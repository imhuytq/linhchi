/** Who the tests are about, loaded before each of them. Their expected texts are in Vietnamese. */
import { DEFAULT, type Profile, setProfile } from "../src/profile.ts";

export const TESTER: Profile = {
	...DEFAULT,
	assistant: "Linh Chi",
	owner: "Minh",
	language: "vi",
	calls: { self: "em", owner: "anh" },
	timeZone: "Asia/Ho_Chi_Minh",
	reviewBots: "@claude @codex review",
	google: [
		{ name: "work", email: "work@example.com", groups: ["gmail", "calendar", "files"] },
		{ name: "personal", email: "me@example.com", groups: ["gmail"] },
	],
};
setProfile(TESTER);
