import { say } from "../i18n/say.ts";

type Get = (path: string) => Promise<Response>;
interface Comment {
	user?: { login?: string };
	body?: string;
	created_at: string;
	path?: string;
}
/** What the review bots wrote, by bot. A bot that has not finished is missing. */
export interface BotResults {
	claude?: string;
	codex?: string;
}

const isClaude = (c: Comment) => c.user?.login === "claude[bot]";
const isCodex = (c: Comment) => c.user?.login === "chatgpt-codex-connector[bot]";
/** Kept up to date by Codex while it works. */
const CODEX_STATUS = "codex-pull-request-review-summary";

/** Whether the owner still has something to do on a pull request. Reads GitHub with the grant the assistant already has. */
export class Pulls {
	readonly #get: Get;
	#login: string | undefined;

	/** `fetchFn` adds the token. */
	constructor(fetchFn: typeof fetch) {
		this.#get = (path) =>
			fetchFn(`https://api.github.com/${path}`, {
				headers: { accept: "application/vnd.github+json", "user-agent": "personal-assistant" },
				signal: AbortSignal.timeout(20_000),
			});
	}

	// biome-ignore lint/suspicious/noExplicitAny: the shape depends on the path.
	async #json(path: string): Promise<any> {
		const response = await this.#get(path);
		if (!response.ok) throw Object.assign(new Error("GitHub refused"), { code: response.status });
		return response.json();
	}

	async #me(): Promise<string> {
		this.#login ??= (await this.#json("user")).login as string;
		return this.#login;
	}

	/** The pull request in one line. */
	async brief(ref: string): Promise<string> {
		const [repo, number] = ref.split("#");
		const [pull, reviews] = await Promise.all([
			this.#json(`repos/${repo}/pulls/${number}`),
			this.#json(`repos/${repo}/pulls/${number}/reviews?per_page=100`),
		]);
		const approved = reviews.filter((r: { state: string }) => r.state === "APPROVED");
		const by = [...new Set(approved.map((r: Comment) => r.user?.login))].join(", ");
		const words = say().pulls;
		const state = pull.merged
			? words.merged
			: pull.state === "closed"
				? words.closed
				: by
					? words.approvedBy(by)
					: words.notApproved;
		const title = String(pull.title).slice(0, 120);
		const author = pull.user?.login ?? "";
		return words.brief(number!, title, author, pull.changed_files, pull.additions, pull.deletions, state);
	}

	/** The last time since `since` that the owner asked the bots for a review with a comment of their own. */
	async askedBots(ref: string, since: Date): Promise<{ at: Date; comment: string } | undefined> {
		const [repo, number] = ref.split("#");
		const login = await this.#me();
		const comments: Comment[] = await this.#json(
			`repos/${repo}/issues/${number}/comments?per_page=100&since=${since.toISOString()}`,
		);
		const mine = comments.findLast(
			(c) =>
				c.user?.login === login &&
				/@(claude|codex)\b/i.test(c.body ?? "") &&
				Date.parse(c.created_at) >= since.getTime(),
		);
		return mine && { at: new Date(mine.created_at), comment: mine.body!.slice(0, 200) };
	}

	/** What the bots found since `since`. */
	async botResults(ref: string, since: Date): Promise<BotResults> {
		const [repo, number] = ref.split("#");
		const after = (c: { created_at: string }) => Date.parse(c.created_at) >= since.getTime();
		const [comments, reviews, inline]: Comment[][] = await Promise.all([
			this.#json(`repos/${repo}/issues/${number}/comments?per_page=100&since=${since.toISOString()}`),
			this.#json(`repos/${repo}/pulls/${number}/reviews?per_page=100`).then((all) =>
				all.map((r: Comment & { submitted_at?: string }) => ({ ...r, created_at: r.submitted_at ?? "" })),
			),
			this.#json(`repos/${repo}/pulls/${number}/comments?per_page=100&since=${since.toISOString()}`),
		]);
		const lines = (is: (c: Comment) => boolean) =>
			inline!.filter((c) => is(c) && after(c)).map((c) => `${c.path}: ${c.body?.slice(0, 1500)}`);
		const claude = comments!.findLast(
			(c) => isClaude(c) && after(c) && /^\*\*Claude (finished|encountered)/.test(c.body ?? ""),
		);
		const codex = [...comments!, ...reviews!].filter((c) => isCodex(c) && after(c) && !c.body?.includes(CODEX_STATUS));
		return {
			...(claude ? { claude: [claude.body, ...lines(isClaude)].join("\n\n") } : {}),
			...(codex.length > 0 ? { codex: [...codex.map((c) => c.body), ...lines(isCodex)].join("\n\n") } : {}),
		};
	}

	/**
	 * Why nothing is left to do, or undefined. `ref`: owner/repo#number. `isReview`: the owner's opinion was asked, so a
	 * review settles it. To deploy a pull request that was merged before is another matter.
	 */
	async settled(ref: string, askedAt: Date, isReview: boolean): Promise<string | undefined> {
		const [repo, number] = ref.split("#");
		const pull = await this.#json(`repos/${repo}/pulls/${number}`);
		if (pull.closed_at && (isReview || Date.parse(pull.closed_at) > askedAt.getTime()))
			return say().pulls.ended(number!, pull.merged === true);
		if (!isReview) return undefined;
		const login = await this.#me();
		const reviews: { user?: { login?: string }; submitted_at?: string }[] = await this.#json(
			`repos/${repo}/pulls/${number}/reviews?per_page=100`,
		);
		const mine = reviews.some(
			(r) => r.user?.login === login && r.submitted_at && Date.parse(r.submitted_at) > askedAt.getTime(),
		);
		return mine ? say().pulls.reviewed(number!) : undefined;
	}
}
