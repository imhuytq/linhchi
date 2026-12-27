/** Connects to every service that has a credential here and compares its tools with the lists in services.ts. Reads no data. */
import { openServices } from "../app.ts";
import { say } from "../i18n/say.ts";
import { errorKind } from "../log.ts";
import { openDatabase } from "../open.ts";
import { allServices } from "../services/services.ts";

await openDatabase();
const { services } = await openServices();
const results = await Promise.all(
	services.map(async (s) => {
		const { read, direct = [], write = [] } = s.service;
		try {
			await s.connect();
			const have = new Set(s.tools.map((t) => t.name));
			const missing = [...read, ...direct, ...write].filter((t) => !have.has(`${s.service.name}__${t}`.slice(0, 64)));
			return `${missing.length ? "⚠️" : "✅"} ${s.service.name}: ${say().cli.tools(s.tools.length, missing.join(", "))}`;
		} catch (error) {
			return `❌ ${s.service.name}: ${errorKind(error)}`;
		} finally {
			await s.close();
		}
	}),
);
console.log(results.join("\n"));
const open = new Set(services.map((s) => s.service.name));
console.log(
	say().cli.notConnected(
		allServices()
			.filter((s) => !open.has(s.name))
			.map((s) => s.name)
			.join(", ") || say().none,
	),
);
process.exit(results.some((r) => !r.startsWith("✅")) ? 1 : 0);
