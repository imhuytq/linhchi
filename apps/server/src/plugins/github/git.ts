import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { type Git, Refusal } from "../../plugin.ts";

const API = "https://api.github.com/";
export const escaped = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** The part of GitHub needed to fetch code and add a commit. `fetchFn` adds the token, which never enters the box. */
export class GitHub implements Git {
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
	async push(p: Parameters<Git["push"]>[0]): Promise<string> {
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
