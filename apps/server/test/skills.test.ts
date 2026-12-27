import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { Box } from "../src/box/box.ts";
import { type Scripts, scriptTools } from "../src/box/scripts.ts";
import { persona } from "../src/persona.ts";
import { putInBox, Skills, skillTool } from "../src/skills.ts";
import { mayUse } from "../src/tools.ts";

let folder: string;
beforeEach(() => {
	folder = mkdtempSync(join(tmpdir(), "skills-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

const put = (path: string, text: string) => {
	mkdirSync(dirname(join(folder, path)), { recursive: true });
	writeFileSync(join(folder, path), text);
};
const head = (name: string, description = "Làm báo cáo") => `---\nname: ${name}\ndescription: ${description}\n---\n`;
const text = async (work: Promise<{ content: unknown[] }>) => ((await work).content[0] as { text: string }).text;

test("a skill is listed by name and read when needed, and folders that are none say why", async () => {
	put("report/SKILL.md", `${head("report", ">-\n  Weekly reports.\n  Use for numbers.")}# Steps\nCount first.`);
	put("report/references/form.md", "The form");
	put("report/.git/config", "x");
	put("no-file/readme.md", "x");
	put("no-front/SKILL.md", "# Steps");
	put("broken/SKILL.md", "---\nname: [\n---\nx");
	put("other-name/SKILL.md", head("report"));
	put("Big/SKILL.md", head("Big"));
	put("no-description/SKILL.md", "---\nname: no-description\n---\nx");
	put("loose.md", head("loose"));
	const skills = new Skills(folder);
	const { skills: found, wrong } = skills.list();
	assert.deepEqual(found, [{ name: "report", description: "Weekly reports. Use for numbers." }]);
	assert.deepEqual(
		wrong.map((w) => w.name),
		["Big", "broken", "no-description", "no-file", "no-front", "other-name"],
	);
	assert.ok(wrong.every((w) => w.why));
	assert.deepEqual(new Skills(join(folder, "none")).list(), { skills: [], wrong: [] });

	const parts = { guides: [], requests: false, code: false };
	assert.match(persona({ ...parts, skills: found }), /- report: Weekly reports\. Use for numbers\./);
	assert.doesNotMatch(persona({ ...parts, skills: [] }), /Skills:/);

	const tool = skillTool(skills);
	const read = (args: object) => text(tool.execute("1", args));
	assert.match(
		await read({ name: "report" }),
		/^# Steps\nCount first\.\n\nFiles of this skill: references\/form\.md\n/,
	);
	assert.equal(await read({ name: "report", file: "references/form.md" }), "The form");
	assert.ok(!mayUse("event:x", tool), "not for messages from outside");
});

test("nothing outside the folder of a skill can be read through it", async () => {
	put("a/SKILL.md", head("a"));
	put("secret.txt", "secret");
	symlinkSync(join(folder, "secret.txt"), join(folder, "a/link.txt"));
	symlinkSync(folder, join(folder, "a/up"));
	const skills = new Skills(folder);
	assert.deepEqual(skills.open("a")!.files, []);
	for (const path of ["../secret.txt", "link.txt", "up/secret.txt", join(folder, "secret.txt"), ".."])
		assert.equal(skills.file("a", path), undefined, path);
	for (const name of ["..", ".", "", "a/../a", "none"]) assert.equal(skills.open(name), undefined, name);
	mkdirSync(join(folder, "all"));
	symlinkSync(join(folder, "a"), join(folder, "all/a"));
	assert.equal(new Skills(join(folder, "all")).list().skills.length, 1, "the owner may link a whole skill");
});

test("a script gets the files of the skill it asks for, and only those", async () => {
	put("a/SKILL.md", head("a"));
	put("a/scripts/run.sh", "echo hi");
	chmodSync(join(folder, "a/scripts/run.sh"), 0o755);
	const root = join(folder, "box/skills");
	/** Runs on this machine what would run in the container. */
	const box = {
		run: async ([command, ...args]: string[], { stdin }: { stdin?: string } = {}) => {
			const { status, stderr } = spawnSync(command!, args, { input: stdin ?? "" });
			return { code: status ?? 1, out: String(stderr) };
		},
	} as unknown as Box;
	const skills = new Skills(folder);
	await putInBox(skills, box, "a", root);
	put("a/scripts/run.sh", "echo two");
	await putInBox(skills, box, "a", root);
	assert.equal(readFileSync(join(root, "a/scripts/run.sh"), "utf8"), "echo two");
	assert.equal(statSync(join(root, "a/scripts/run.sh")).mode & 0o777, 0o755);
	await assert.rejects(putInBox(skills, box, "none", root), /no such skill/);

	const steps: string[] = [];
	const ran = { script: async () => (steps.push("script"), { code: 0, out: "" }) };
	const [run] = scriptTools({} as Scripts, ran, async (name) => void steps.push(name));
	await run!.execute("1", { code: "x", skill: "a" });
	await run!.execute("2", { code: "x" });
	assert.deepEqual(steps, ["a", "script", "script"]);
});
