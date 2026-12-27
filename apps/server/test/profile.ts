/** Who the tests are about, loaded before each of them. Their expected texts are in Vietnamese. */
import { BUILT_IN } from "../src/plugins/index.ts";
import { DEFAULT, type Profile, setProfile } from "../src/profile.ts";
import { useRefs } from "../src/refs.ts";

export const TESTER: Profile = {
	...DEFAULT,
	assistant: "Linh Chi",
	owner: "Minh",
	language: "vi",
	calls: { self: "em", owner: "anh" },
	timeZone: "Asia/Ho_Chi_Minh",
	reviewBots: "@claude @codex review",
};
setProfile(TESTER);
useRefs(BUILT_IN);
