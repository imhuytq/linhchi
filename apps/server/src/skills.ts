/**
 * Skills in the common SKILL.md format (https://agentskills.io): a folder with instructions for one kind of task, and
 * the files these need. The model sees the name and description of each, and reads the rest when a task calls for it.
 *
 * Only the owner puts folders there, so what they say counts as instructions. They give no rights: a tool that needs
 * approval still does, and their programs run in the box like any other.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { Box } from "./box/box.ts";
import { say } from "./i18n/say.ts";
import { type CatalogTool, Refusal, textResult } from "./tools.ts";

const NAME = /^(?=.{1,64}$)[a-z0-9]+(-[a-z0-9]+)*$/;
const FRONT = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;
const MAX_TEXT = 60_000;
const MAX_FILES = 300;
const MAX_BYTES = 10_000_000;
const SKIPPED = new Set(["node_modules", "__pycache__"]);

export interface Skill {
	name: string;
	description: string;
}

export class Skills {
	readonly folder: string;
	constructor(folder: string) {
		this.folder = folder;
	}

	/** Read anew each time, so a folder put there counts from the next message on. `wrong`: folders left out, and why. */
	list(): { skills: Skill[]; wrong: { name: string; why: string }[] } {
		const skills: Skill[] = [];
		const wrong: { name: string; why: string }[] = [];
		for (const name of folders(this.folder)) {
			const read = this.#read(name);
			if ("why" in read) wrong.push({ name, why: read.why });
			else skills.push({ name, description: read.description });
		}
		return { skills, wrong };
	}

	#read(name: string): { description: string; text: string } | { why: string } {
		const words = say().skills;
		let source: string;
		try {
			source = readFileSync(join(this.folder, name, "SKILL.md"), "utf8");
		} catch {
			return { why: words.noFile };
		}
		const [, front, text] = FRONT.exec(source) ?? [];
		if (front === undefined || text === undefined) return { why: words.noFront };
		let head: Record<string, unknown>;
		try {
			head = Object(parse(front));
		} catch {
			return { why: words.noFront };
		}
		if (!NAME.test(name) || head.name !== name) return { why: words.name };
		const { description } = head;
		if (typeof description !== "string" || !description.trim() || description.length > 1024)
			return { why: words.description };
		return { description: description.trim().replace(/\s+/g, " "), text: text.trim() };
	}

	/** The instructions, and the other files there are. */
	open(name: string): { text: string; files: string[] } | undefined {
		if (!folders(this.folder).includes(name)) return undefined;
		const read = this.#read(name);
		return "why" in read
			? undefined
			: { text: read.text, files: filesIn(join(this.folder, name)).filter((f) => f !== "SKILL.md") };
	}

	/** One of the files that open() lists. */
	file(name: string, path: string): Buffer | undefined {
		return this.open(name)?.files.includes(path) ? readFileSync(join(this.folder, name, path)) : undefined;
	}
}

/** Skill folders may be links, for example into a repository of skills. Files in them may not. */
function folders(folder: string): string[] {
	try {
		return readdirSync(folder, { withFileTypes: true })
			.filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith("."))
			.map((e) => e.name)
			.sort();
	} catch {
		return []; // no such folder: no skills
	}
}

function filesIn(folder: string, under = ""): string[] {
	const found: string[] = [];
	for (const e of readdirSync(join(folder, under), { withFileTypes: true })) {
		if (e.name.startsWith(".") || SKIPPED.has(e.name)) continue;
		const path = under ? `${under}/${e.name}` : e.name;
		if (e.isDirectory()) found.push(...filesIn(folder, path));
		else if (e.isFile()) found.push(path);
		if (found.length > MAX_FILES) break;
	}
	return found.sort();
}

export function skillTool(skills: Skills): CatalogTool {
	return {
		name: "skill",
		label: say().tools.skill,
		service: "core",
		access: "read",
		description:
			"Reads a skill: instructions the owner installed for one kind of task. Call it with the name before you begin such a task, " +
			"then follow what it says. With file it reads one of the skill's other files.",
		parameters: {
			type: "object",
			properties: { name: { type: "string" }, file: { type: "string", description: "Such as references/forms.md" } },
			required: ["name"],
			additionalProperties: false,
		},
		async execute(_id, { name, file }: { name: string; file?: string }) {
			if (file && file !== "SKILL.md") {
				const content = skills.file(name, file);
				if (!content) return textResult("There is no such file in this skill.", true);
				if (content.includes(0)) return textResult("This is not a text file. Use it with a script in the box.", true);
				return textResult(cut(content.toString("utf8")));
			}
			const skill = skills.open(name);
			if (!skill) return textResult("There is no such skill.", true);
			const files =
				skill.files.length > 0
					? `\n\nFiles of this skill: ${skill.files.join(", ")}\nRead one with this tool. To run one, call box__run_script with skill "${name}": its files are then in /work/skills/${name}.`
					: "";
			return textResult(cut(skill.text) + files);
		},
	};
}

const cut = (text: string) =>
	text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n[… the rest was left out …]` : text;

/** Puts files in place in one step, so another script never sees half of them. */
const PUT = `const { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const [root, name] = process.argv.slice(1);
let sent = "";
process.stdin.on("data", (d) => { sent += d; }).on("end", () => {
	mkdirSync(root, { recursive: true });
	const made = mkdtempSync(join(root, ".new-"));
	for (const { path, content, run } of JSON.parse(sent)) {
		mkdirSync(dirname(join(made, path)), { recursive: true });
		writeFileSync(join(made, path), Buffer.from(content, "base64"), { mode: run ? 0o755 : 0o644 });
	}
	rmSync(join(root, name), { recursive: true, force: true });
	renameSync(made, join(root, name));
});`;

/** Copies a skill to where scripts can use it. */
export async function putInBox(skills: Skills, box: Pick<Box, "run">, name: string, root = "/work/skills") {
	const skill = skills.open(name);
	if (!skill) throw new Refusal("There is no such skill.");
	let size = 0;
	if (skill.files.length > MAX_FILES) throw new Refusal(`The skill has more than ${MAX_FILES} files.`);
	const files = ["SKILL.md", ...skill.files].map((path) => {
		const full = join(skills.folder, name, path);
		const { mode, size: bytes } = lstatSync(full);
		size += bytes;
		if (size > MAX_BYTES) throw new Refusal("The files of the skill are larger than 10 MB.");
		return { path, content: readFileSync(full).toString("base64"), run: (mode & 0o100) !== 0 };
	});
	const { code } = await box.run(["node", "-e", PUT, root, name], { stdin: JSON.stringify(files) });
	if (code !== 0) throw new Refusal("The files of the skill could not be put into the box.");
}
