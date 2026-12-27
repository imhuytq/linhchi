import type { Plugin } from "./plugin.ts";

/** Looks like an issue key but is not one. */
const NOT_ISSUES = /^(?:ISO|RFC|HTTP|CVE|UTF|SHA|GPT|TLS|AES|RSA|ERR)-/;

let known: readonly Plugin[] = [];
/** Whose links are understood, also of services without an account: others link to them all the same. */
export function useRefs(plugins: readonly Plugin[]): void {
	known = plugins;
}

/** What a text names beyond doubt, such as pull requests and issues. Read by code, not by a model. */
export function refsIn(text: string): string[] {
	const refs = new Set(known.flatMap((p) => p.refs?.(text) ?? []));
	for (const [key] of text.matchAll(/\b[A-Z]{2,5}-\d{3,5}\b/g)) if (!NOT_ISSUES.test(key)) refs.add(`issue:${key}`);
	for (const [task] of text.matchAll(/\btsk_\w{12,}/g)) refs.add(`task:${task}`);
	return [...refs];
}

/** Where to open it. */
export const refUrl = (ref: string): string | undefined => {
	for (const p of known) {
		const url = p.urlOf?.(ref);
		if (url) return url;
	}
	return undefined;
};

/** The pull requests among some refs, as owner/repo#12. */
export const pullsOf = (refs: string[]) => refs.filter((r) => r.startsWith("pr:")).map((r) => r.slice(3));
