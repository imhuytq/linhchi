import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { errorKind, log } from "../log.ts";
import { API, type Plugin } from "../plugin.ts";
import ezbookkeeping from "./ezbookkeeping/index.ts";
import gcp from "./gcp/index.ts";
import github from "./github/index.ts";
import google from "./google/index.ts";
import linear from "./linear/index.ts";
import mcp from "./mcp/index.ts";
import notion from "./notion/index.ts";
import slack from "./slack/index.ts";
import telegram from "./telegram/index.ts";

/** In the order in which they are offered. */
export const BUILT_IN: readonly Plugin[] = [telegram, slack, google, github, notion, linear, ezbookkeeping, gcp, mcp];

const OWN = resolve(import.meta.dirname, "../../../../plugins");

/** Why it cannot be used, or undefined. */
function wrong(plugin: Plugin | undefined, taken: ReadonlySet<string>): string | undefined {
	if (typeof plugin?.open !== "function" || !Array.isArray(plugin.fields)) return "not a plugin";
	if (plugin.api !== API) return `written for version ${plugin.api} of the contract, this is ${API}`;
	if (!/^[a-z][a-z0-9]{0,29}$/.test(plugin.id)) return "its id needs lower-case letters and digits";
	return taken.has(plugin.id) ? "its id is taken" : undefined;
}

/** The built-in plugins and those of the owner. One that cannot be loaded does not hold up the rest. */
export async function loadPlugins(folder = OWN): Promise<Plugin[]> {
	const all = [...BUILT_IN];
	if (!existsSync(folder)) return all;
	for (const entry of (await readdir(folder)).sort()) {
		const file = join(folder, entry, "index.ts");
		if (!existsSync(file)) continue;
		try {
			const { default: plugin } = await import(pathToFileURL(file).href);
			const reason = wrong(plugin, new Set(all.map((p) => p.id)));
			if (reason) log("plugin.refused", { plugin: entry, reason });
			else all.push(plugin);
		} catch (error) {
			log("plugin.failed", { plugin: entry, error: errorKind(error) });
		}
	}
	return all;
}
