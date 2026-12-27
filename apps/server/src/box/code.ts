import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import type pg from "pg";
import { lineDiff } from "../diff.ts";
import { say } from "../i18n/say.ts";
import { log } from "../log.ts";
import { me } from "../profile.ts";
import { looksSecret } from "../text.ts";
import { type CatalogTool, Refusal, textResult } from "../tools.ts";
import type { Box } from "./box.ts";
import { boxed } from "./scripts.ts";

const API = "https://api.github.com/";
const MAX_FILES = 60;
const MAX_BYTES = 3_000_000;
/** A longer diff is left off the card, which then says so. */
const MAX_DIFF = 7_000;
const PUSH = "box__push_code";
const SHA = /^[0-9a-f]{40}$/;

interface FileChange {
	path: string;
	/** Undefined: the file is removed. */
	mode?: "100644" | "100755" | "120000";
	/** Base64. */
	content?: string;
}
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

/** The part of GitHub needed to fetch code and add a commit. `fetchFn` adds the token, which never enters the box. */
export class GitHub {
	readonly #fetch: typeof fetch;
	readonly #plain: typeof fetch;
	constructor(fetchFn: typeof fetch, plain: typeof fetch = fetch) {
		this.#fetch = fetchFn;
		this.#plain = plain;
	}

	#send(path: string, init: RequestInit = {}): Promise<Response> {
		return this.#fetch(API + path, {
			signal: AbortSignal.timeout(60_000),
			...init,
			headers: { accept: "application/vnd.github+json", "user-agent": "personal-assistant", ...init.headers },
		});
	}

	/** Undefined when there is no such thing. */
	// biome-ignore lint/suspicious/noExplicitAny: the shape depends on the path.
	async #json(path: string, body?: object, method = "POST"): Promise<any> {
		const response = await this.#send(path, body ? { method, body: JSON.stringify(body) } : {});
		if (response.status === 404 && !body) return undefined;
		if (!response.ok) {
			await response.body?.cancel();
			throw new Refusal(
				response.status === 403 || response.status === 404
					? "GitHub refused: this sign-in may not write to the repository."
					: `GitHub refused (status ${response.status}).`,
			);
		}
		return response.json();
	}

	/** Its default branch, and the commit that `ref` stands for. */
	async at(repo: string, ref?: string): Promise<{ main: string; ref: string; sha: string }> {
		const about = await this.#json(`repos/${repo}`);
		if (!about) throw new Refusal("There is no such repository, or this sign-in cannot see it.");
		const main = about.default_branch as string;
		const commit = await this.#json(`repos/${repo}/commits/${encodeURIComponent(ref ?? main)}`).catch((error) => {
			if (error instanceof Refusal && error.message.includes("422")) return undefined;
			throw error;
		});
		if (!commit) throw new Refusal(`There is no branch or commit “${ref}”.`);
		return { main, ref: ref ?? main, sha: commit.sha };
	}

	/** The last commit of a branch; undefined when there is no such branch. */
	async head(repo: string, branch: string): Promise<string | undefined> {
		const found = await this.#json(`repos/${repo}/branches/${encodeURIComponent(branch)}`);
		if (found?.protected)
			throw new Refusal(`The branch ${branch} is protected. Use a new branch and open a pull request.`);
		return found?.commit.sha;
	}

	/** The files of a commit as a compressed tar. */
	async archive(repo: string, sha: string): Promise<Readable> {
		// GitHub answers with an address elsewhere that carries its own short-lived key; the token must not follow.
		const link = await this.#link(`repos/${repo}/tarball/${sha}`);
		const response = await this.#plain(link, { redirect: "error", signal: AbortSignal.timeout(300_000) });
		if (!response.ok || !response.body) throw new Refusal("The code could not be downloaded from GitHub.");
		return Readable.fromWeb(response.body as ReadableStream);
	}

	async #link(path: string): Promise<string> {
		const response = await this.#send(path, { redirect: "manual" });
		const url = response.headers.get("location") ?? "";
		await response.body?.cancel();
		if (!url.startsWith("https://codeload.github.com/"))
			throw new Refusal("The code could not be downloaded from GitHub.");
		return url;
	}

	/** Undefined when the commit has no such file. */
	async file(repo: string, sha: string, path: string): Promise<Buffer | undefined> {
		const response = await this.#send(`repos/${repo}/contents/${escaped(path)}?ref=${sha}`, {
			headers: { accept: "application/vnd.github.raw+json" },
		});
		if (response.ok) return Buffer.from(await response.arrayBuffer());
		await response.body?.cancel();
		if (response.status === 404) return undefined;
		throw new Refusal(`GitHub refused (status ${response.status}).`);
	}

	/** Adds one commit on top of `parent`. Never moves a branch any other way than forward. */
	async push(p: Pick<Push, "repo" | "branch" | "is_new" | "parent" | "message" | "files">): Promise<string> {
		const git = `repos/${p.repo}/git`;
		const tree = [];
		for (const f of p.files) {
			const sha = f.mode ? (await this.#json(`${git}/blobs`, { content: f.content, encoding: "base64" })).sha : null;
			tree.push({ path: f.path, mode: f.mode ?? "100644", type: "blob", sha });
		}
		const base = await this.#json(`${git}/commits/${p.parent}`);
		if (!base) throw new Refusal("GitHub no longer has the commit this is based on.");
		const made = await this.#json(`${git}/trees`, { base_tree: base.tree.sha, tree });
		const commit = await this.#json(`${git}/commits`, { message: p.message, tree: made.sha, parents: [p.parent] });
		if (p.is_new) await this.#json(`${git}/refs`, { ref: `refs/heads/${p.branch}`, sha: commit.sha });
		else await this.#json(`${git}/refs/${escaped(`heads/${p.branch}`)}`, { sha: commit.sha, force: false }, "PATCH");
		return commit.sha;
	}
}

const escaped = (path: string) => path.split("/").map(encodeURIComponent).join("/");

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

/** The part of the card about the files: compared with GitHub itself, not with what the box says was there. */
async function summarize(github: GitHub, repo: string, base: string, files: FileChange[]) {
	const words = say().code;
	const kept: FileChange[] = [];
	const lines: string[] = [];
	const diffs: string[] = [];
	const warnings: string[] = [];
	let [added, removed] = [0, 0];
	for (const f of files) {
		const old = await github.file(repo, base, f.path);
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

export function codeTools(pool: pg.Pool, box: Pick<Box, "run">, github: GitHub): CatalogTool[] {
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
				"Download a GitHub repository into the box to read, change and test it (clone, checkout). The code goes to /work/repos/<owner>/<repo>, " +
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
					const { ref, sha } = await github.at(repo, args.ref ? String(args.ref) : undefined);
					const { code, out } = await box.run(["sh", "-c", UNPACK, "sh", repo, sha, args.replace ? "replace" : ""], {
						stdin: await github.archive(repo, sha),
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
				"Collect the changes made in the box into one commit, ready for push_code. Nothing goes to GitHub yet. It takes the files as they are now; " +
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
					const { main } = await github.at(repo, base);
					if (branch === main)
						throw new Refusal(`${main} is the default branch. Use a new branch and open a pull request.`);
					const head = await github.head(repo, branch);
					if (head && head !== base)
						throw new Refusal(
							`The branch ${branch} exists and does not end at the commit that the code in the box is based on. Fetch the code again with that branch as ref, or choose another name.`,
						);
					const { files: kept, text, diff } = await summarize(github, repo, base, files);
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
				"Push the prepared commit to a branch on GitHub. It is pushed once the owner approves the card. Never to the default branch, and never rewriting history. " +
				"Afterwards open a pull request with the GitHub tools if the owner wants one.",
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
					// The default branch may have been renamed since.
					if ((await github.at(p.repo, p.parent)).main === p.branch)
						throw new Refusal("This is the default branch, so it was not pushed.");
					const sha = await github.push(p);
					await pool.query("update pushes set pushed = $2, files = '[]' where id = $1", [p.id, sha]);
					log("code.pushed", { files: p.files.length });
					return textResult(
						`Pushed ${sha.slice(0, 7)} to ${p.branch}: https://github.com/${p.repo}/tree/${escaped(p.branch)}. ` +
							"For further changes on this branch, call get_code again with that branch as ref and replace.",
					);
				}),
		},
	];
}
