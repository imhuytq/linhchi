import { errorKind, log } from "../log.ts";
import type { CodeHost } from "../plugin.ts";

const HOUR = 3600_000;
const RANK = { write: 2, read: 1 };

/** Finds the account that can see a repository; the one that may also write to it goes first. */
export class CodeHosts {
	readonly #open: () => readonly (readonly [account: string, host: CodeHost])[];
	readonly #known = new Map<string, { access: "read" | "write" | undefined; until: number }>();

	constructor(open: () => readonly (readonly [account: string, host: CodeHost])[]) {
		this.#open = open;
	}

	get any(): boolean {
		return this.#open().length > 0;
	}

	async #access(account: string, host: CodeHost, repo: string) {
		const key = `${account} ${repo.toLowerCase()}`;
		const known = this.#known.get(key);
		if (known && known.until > Date.now()) return known.access;
		const access = await host.access(repo);
		if (this.#known.size > 1000) this.#known.clear();
		this.#known.set(key, { access, until: Date.now() + HOUR });
		return access;
	}

	/** `what`: owner/repo, or owner/repo#12. Undefined when no account can see it. */
	async for(what: string): Promise<CodeHost | undefined> {
		const repo = what.split("#")[0]!;
		const hosts = this.#open();
		// With one account there is nothing to choose, and its own answer says best what is wrong.
		if (hosts.length < 2) return hosts[0]?.[1];
		const found = await Promise.all(
			hosts.map(async ([account, host]) => {
				const access = await this.#access(account, host, repo).catch((error) => {
					log("code.unknown", { account, error: errorKind(error) });
					return undefined;
				});
				return { host, rank: access ? RANK[access] : 0 };
			}),
		);
		return found.filter((f) => f.rank > 0).sort((a, b) => b.rank - a.rank)[0]?.host;
	}
}
