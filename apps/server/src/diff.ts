import { diff } from "node:util";

/** Above this, lines are compared as a set: finding the exact order of changes would take too long. */
const MAX_LINES = 5_000;

/** The lines that were removed (-) and added (+), with `around` lines of what surrounds them. */
export function lineDiff(old: string[], latest: string[], around: number): string[] {
	if (old.length + latest.length > MAX_LINES) {
		const [was, is] = [new Set(old), new Set(latest)];
		return [
			...old.filter((l) => !is.has(l)).map((l) => `- ${l}`),
			...latest.filter((l) => !was.has(l)).map((l) => `+ ${l}`),
		];
	}
	const all = diff(old, latest); // 1: only in the first
	const near = new Set(
		all.flatMap(([op], i) => (op === 0 ? [] : Array.from({ length: 2 * around + 1 }, (_, k) => i - around + k))),
	);
	return all.flatMap(([op, l], i) => {
		if (!near.has(i)) return near.has(i - 1) ? ["…"] : [];
		return [`${op === 0 ? " " : op > 0 ? "-" : "+"} ${l}`];
	});
}
