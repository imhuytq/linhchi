import type pg from "pg";
import { lineDiff } from "../diff.ts";
import { say } from "../i18n/say.ts";
import { log } from "../log.ts";
import type { CodeHost, FileChange, Git } from "../plugin.ts";
import { me } from "../profile.ts";
import { looksSecret } from "../text.ts";
import { type CatalogTool, Refusal, textResult } from "../tools.ts";
import type { Box } from "./box.ts";
import { boxed } from "./scripts.ts";

const MAX_FILES = 60;
const MAX_BYTES = 3_000_000;
/** A longer diff is left off the card, which then says so. */
const MAX_DIFF = 7_000;
const PUSH = "box__push_code";
const SHA = /^[0-9a-f]{40}$/;

interface Push {
	id: number;
	repo: string;
	branch: string;
	is_new: boolean;
	parent: string;
	message: string;
	files: FileChange[];
	summary: string;
	pushed: string | null;
}

/** Unpacks a repository in the box, as one commit to compare with. Keeps changes that were not pushed, unless told. */
const UNPACK = `set -e
dir="/work/repos/$1"
if [ -d "$dir" ] && [ "$3" != replace ]; then
	cd "$dir"
	git add -A
	if ! git diff --cached --quiet box-base; then echo KEEP; exit 3; fi
	cd /
fi
rm -rf "$dir"
mkdir -p "$dir"
tar xz --no-same-owner --strip-components=1 -C "$dir"
cd "$dir"
git init -q
git add -A -f
git -c user.name=box -c user.email=box@localhost commit -q --allow-empty -m "$2"
git tag box-base
ls -A | head -50`;

/** Everything that differs from what was unpacked. Runs in the box, so its answer is checked like any other input. */
const COLLECT = `
import { execFileSync } from "node:child_process";
const git = (...args) => execFileSync("git", ["-C", process.argv[2], ...args], { maxBuffer: 1e8, stdio: ["ignore", "pipe", "ignore"] });
git("add", "-A");
const base = git("log", "-1", "--format=%s", "box-base").toString().trim();
const raw = git("diff", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev", "box-base").toString().split("\\0");
const files = [];
let size = 0;
for (let i = 0; i + 1 < raw.length; i += 2) {
	const [, mode, , sha] = raw[i].split(" ");
	const path = raw[i + 1];
	if (mode === "000000") files.push({ path });
	else {
		const content = mode === "160000" ? "" : git("cat-file", "blob", sha).toString("base64");
		size += content.length;
		files.push({ path, mode, content });
	}
	if (files.length > ${MAX_FILES} || size > ${MAX_BYTES * 2}) break;
}
console.log("\\n" + JSON.stringify({ base, files }));`;

function repoOf(value: unknown): string {
	const repo = String(value);
	if (!/^[\w-]+\/[\w.-]+$/.test(repo) || /\/\.{1,2}$/.test(repo)) throw new Refusal("repo must look like owner/name.");
	return repo;
}
function branchOf(value: unknown): string {
	const branch = String(value);
	if (!/^[\w][\w./-]{0,120}$/.test(branch) || /\.\.|\/\/|\/\.|\.lock(\/|$)|[./]$/.test(branch))
		throw new Refusal("The branch name is not valid.");
	return branch;
}

/** What the box says it changed. The box may run anybody's code, so nothing in it is taken for granted. */
function changesOf(out: string): { base: string; files: FileChange[] } {
	let found: { base?: unknown; files?: unknown };
	try {
		found = JSON.parse(out.trim().split("\n").at(-1)!);
	} catch {
		throw new Refusal("The changes in the box could not be read. Fetch the code again with get_code.");
	}
	const { base, files } = found;
	if (typeof base !== "string" || !SHA.test(base) || !Array.isArray(files))
		throw new Refusal("It is not clear which commit the code in the box came from. Fetch it again with get_code.");
	if (files.length > MAX_FILES)
		throw new Refusal(`More than ${MAX_FILES} files changed. Split the change, or add generated files to .gitignore.`);
	const seen = new Set<string>();
	let size = 0;
	for (const f of files) {
		const parts = typeof f?.path === "string" ? f.path.split("/") : [""];
		// No invisible characters: a name must look on the card like what it is.
		if (parts.some((p: string) => !p || p === "." || p === ".." || /^\.git$/i.test(p) || /[\p{Cc}\p{Cf}]/u.test(p)))
			throw new Refusal("A file has a name that is not allowed.");
		if (seen.has(f.path)) throw new Refusal("A file is listed twice.");
		seen.add(f.path);
		if (f.mode === undefined) continue;
		if (!["100644", "100755", "120000"].includes(f.mode) || typeof f.content !== "string")
			throw new Refusal(`${f.path} cannot be pushed: it is a submodule or an unknown kind of file.`);
		size += f.content.length * 0.75;
	}
	if (size > MAX_BYTES) throw new Refusal("The changed files are larger than 3 MB.");
	return { base, files: files.map(({ path, mode, content }) => (mode ? { path, mode, content } : { path })) };
}

const linesOf = (file?: Buffer): string[] => {
	if (!file?.length) return [];
	const text = file.toString("utf8");
	return text.endsWith("\n") ? text.slice(0, -1).split("\n") : `${text} ${say().code.noNewline}`.split("\n");
};

/** The part of the card about the files: compared with the host itself, not with what the box says was there. */
async function summarize(git: Git, repo: string, base: string, files: FileChange[]) {
	const words = say().code;
	const kept: FileChange[] = [];
	const lines: string[] = [];
	const diffs: string[] = [];
	const warnings: string[] = [];
	let [added, removed] = [0, 0];
	for (const f of files) {
		const old = await git.file(repo, base, f.path);
		const now = f.mode ? Buffer.from(f.content!, "base64") : undefined;
		if (!old && !now) continue;
		kept.push(f);
		const what = !old ? words.added : !now ? words.removed : words.changed;
		const extra = f.mode === "100755" ? words.executable : f.mode === "120000" ? words.link : "";
		if (/^\.github\//i.test(f.path)) warnings.push(words.ci(f.path));
		if (now && looksSecret(now.toString("utf8"))) warnings.push(words.secret(f.path));
		if (/(^|\/)\.env(\.(?!example|sample|template)|$)|\.(pem|key|p12)$/i.test(f.path) && now)
			warnings.push(words.secretFile(f.path));
		if (old?.includes(0) || now?.includes(0)) {
			lines.push(`- ${what} ${f.path} (${words.binary}${extra})`);
			diffs.push(words.binaryFile(f.path, now?.length ?? 0));
			continue;
		}
		const changed = lineDiff(linesOf(old), linesOf(now), 2);
		const plus = changed.filter((l) => l.startsWith("+")).length;
		const minus = changed.filter((l) => l.startsWith("-")).length;
		added += plus;
		removed += minus;
		lines.push(`- ${what} ${f.path} (+${plus} −${minus}${extra})`);
		diffs.push([`── ${f.path}`, ...changed].join("\n"));
	}
	const diff = diffs.join("\n");
	const text = [
		words.files(kept.length, added, removed),
		...lines,
		...warnings.map((w) => `⚠️ ${w}`),
		diff.length > MAX_DIFF ? words.tooLong(diff.length) : diff,
	].join("\n");
	return { files: kept, text, diff };
}

/** The whole change behind an approval card; undefined when the card shows all of it or is about something else. */
export async function longDiff(pool: pg.Pool, a: { tool: string; args: Record<string, unknown> }) {
	if (a.tool !== PUSH) return undefined;
	const { rows } = await pool.query("select diff from pushes where id = $1", [Number(a.args.id)]);
	const diff: string = rows[0]?.diff ?? "";
	return diff.length > MAX_DIFF ? diff : undefined;
}

/** Branches of an assistant called Linh Chi start with linhchi/. */
export const branchPrefix = (assistant: string) =>
	assistant
		.normalize("NFD")
		.replace(/đ/gi, "d")
		.replace(/[^a-z0-9]/gi, "")
		.toLowerCase() || "assistant";

/** `hostOf`: the account that can see a repository. */
export function codeTools(
	pool: pg.Pool,
	box: Pick<Box, "run">,
	hostOf: (repo: string) => Promise<CodeHost | undefined>,
): CatalogTool[] {
	const host = async (repo: string): Promise<CodeHost> => {
		const found = await hostOf(repo);
		if (!found) throw new Refusal("No connected account can see this repository.");
		return found;
	};
	const pushOf = async (id: unknown): Promise<Push | undefined> =>
		(await pool.query("select * from pushes where id = $1", [Number(id)])).rows[0];
	const card = (p: Push) => {
		const words = say().code;
		return [
			words.title,
			words.repo(p.repo),
			words.branch(p.branch, p.is_new, p.parent.slice(0, 7)),
			words.message(p.message),
			p.summary,
		].join("\n");
	};
	const prefix = branchPrefix(me().assistant);
	return [
		{
			name: "box__get_code",
			label: say().tools.getCode,
			service: "box",
			access: "direct",
			ownerOnly: true,
			description:
				"Download a repository into the box to read, change and test it (clone, checkout). The code goes to /work/repos/<owner>/<repo>, " +
				"without its history. To add to an existing branch or pull request, ref must be that branch. Then change and test it with run_script.",
			parameters: {
				type: "object",
				properties: {
					repo: { type: "string", description: "owner/name" },
					ref: { type: "string", description: "Branch, tag or commit. The default branch if left out" },
					replace: {
						type: "boolean",
						description: "Drops changes in the box that were not pushed. Only when the owner agrees",
					},
				},
				required: ["repo"],
				additionalProperties: false,
			},
			execute: (_id, args: Record<string, unknown>, signal) =>
				boxed(async () => {
					const repo = repoOf(args.repo);
					const { git } = await host(repo);
					const { ref, sha } = await git.at(repo, args.ref ? String(args.ref) : undefined);
					const { code, out } = await box.run(["sh", "-c", UNPACK, "sh", repo, sha, args.replace ? "replace" : ""], {
						stdin: await git.archive(repo, sha),
						seconds: 300,
						...(signal ? { signal } : {}),
					});
					log("code.fetched", { code });
					if (code === 3 && out.includes("KEEP"))
						return textResult(
							"The box holds changes to this repository that were not pushed. Push them or ask the owner first, then call again with replace.",
							true,
						);
					if (code !== 0) return textResult(`The code could not be unpacked: ${out.slice(-500)}`, true);
					return textResult(
						`Fetched ${repo} at ${ref} (${sha.slice(0, 7)}) into /work/repos/${repo}. It contains:\n${out}`,
					);
				}),
		},
		{
			name: "box__prepare_push",
			label: say().tools.preparePush,
			service: "box",
			access: "direct",
			ownerOnly: true,
			description:
				"Collect the changes made in the box into one commit, ready for push_code. Nothing leaves the box yet. It takes the files as they are now; " +
				"call it again after further changes. Files in .gitignore are left out.",
			parameters: {
				type: "object",
				properties: {
					repo: { type: "string", description: "owner/name" },
					branch: {
						type: "string",
						description: `A new branch, such as ${prefix}/fix-login, or the branch the code came from. Never the default branch`,
					},
					message: { type: "string", description: "Commit message, in the style of that repository" },
				},
				required: ["repo", "branch", "message"],
				additionalProperties: false,
			},
			execute: (_id, args: Record<string, unknown>, signal) =>
				boxed(async () => {
					const [repo, branch] = [repoOf(args.repo), branchOf(args.branch)];
					const message = String(args.message).trim();
					if (!message || message.length > 2000)
						throw new Refusal("A commit message of at most 2000 characters is needed.");
					const { code, out } = await box.run(
						["node", "--input-type=module", "-e", COLLECT, "--", "-", `/work/repos/${repo}`],
						{
							keep: MAX_BYTES * 6,
							...(signal ? { signal } : {}),
						},
					);
					if (code !== 0) throw new Refusal("The box has no code of this repository. Call get_code first.");
					const { base, files } = changesOf(out);
					const { git } = await host(repo);
					const { main } = await git.at(repo, base);
					if (branch === main)
						throw new Refusal(`${main} is the default branch. Use a new branch and open a pull request.`);
					const head = await git.head(repo, branch);
					if (head && head !== base)
						throw new Refusal(
							`The branch ${branch} exists and does not end at the commit that the code in the box is based on. Fetch the code again with that branch as ref, or choose another name.`,
						);
					const { files: kept, text, diff } = await summarize(git, repo, base, files);
					if (kept.length === 0) throw new Refusal("There is nothing to push.");
					const { rows } = await pool.query(
						`insert into pushes (repo, branch, is_new, parent, message, files, summary, diff)
						 values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
						[repo, branch, !head, base, message, JSON.stringify(kept), text, diff],
					);
					return textResult(
						`Prepared as ${rows[0].id}. Call push_code with this id for the owner to approve.\n${text}`,
					);
				}),
		},
		{
			name: PUSH,
			label: say().tools.pushCode,
			service: "box",
			access: "write",
			ownerOnly: true,
			description:
				"Push the prepared commit to a branch of the repository. It is pushed once the owner approves the card. Never to the default branch, and never rewriting history. " +
				"Afterwards open a pull request with the tools of that service if the owner wants one.",
			parameters: {
				type: "object",
				properties: { id: { type: "integer", description: "The id returned by prepare_push" } },
				required: ["id"],
				additionalProperties: false,
			},
			async preview(args) {
				const p = await pushOf(args.id);
				if (!p) throw new Refusal("There is no such id. Call prepare_push first.");
				if (p.pushed) throw new Refusal("This was pushed already.");
				return card(p);
			},
			execute: (_id, args: { id: number }) =>
				boxed(async () => {
					const p = await pushOf(args.id);
					if (!p || p.pushed) throw new Refusal("This id can no longer be used.");
					const { git, branchUrl } = await host(p.repo);
					// The default branch may have been renamed since.
					if ((await git.at(p.repo, p.parent)).main === p.branch)
						throw new Refusal("This is the default branch, so it was not pushed.");
					const sha = await git.push(p);
					await pool.query("update pushes set pushed = $2, files = '[]' where id = $1", [p.id, sha]);
					log("code.pushed", { files: p.files.length });
					return textResult(
						`Pushed ${sha.slice(0, 7)} to ${p.branch}: ${branchUrl(p.repo, p.branch)}. ` +
							"For further changes on this branch, call get_code again with that branch as ref and replace.",
					);
				}),
		},
	];
}
