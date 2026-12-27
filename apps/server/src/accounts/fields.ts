import { type Field, inWords, type Plugin, type Settings, type SettingValue } from "../plugin.ts";

/** Undefined for what cannot be used. */
function check(field: Field, value: unknown): SettingValue | undefined {
	const values = field.options?.map((o) => o.value) ?? [];
	if (field.type === "choices") {
		if (!Array.isArray(value) || !value.every((v) => values.includes(v))) return undefined;
		return values.filter((v) => value.includes(v));
	}
	if (field.type === "number") {
		const number = typeof value === "string" && value.trim() ? Number(value) : value;
		return typeof number === "number" && Number.isSafeInteger(number) ? number : undefined;
	}
	if (typeof value !== "string") return undefined;
	const text = value.replaceAll("\0", "").trim();
	if (text.length > 4000) return undefined;
	if (!text) return "";
	if (field.pattern && !new RegExp(`^(?:${field.pattern.source})$`, field.pattern.flags).test(text)) return undefined;
	if (field.type === "choice") return values.includes(text) ? text : undefined;
	if (field.type !== "url") return text;
	const url = URL.parse(text);
	return url && /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : undefined;
}
const isEmpty = (value: SettingValue | undefined) =>
	value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

/**
 * What the owner filled in, checked and split into settings and secrets. Fields that are not given keep what `old` says;
 * `have` names the secrets that are stored. `wrong`: the label of the first field that cannot be used.
 */
export function readFields(
	plugin: Plugin,
	input: Record<string, unknown>,
	old: Settings = {},
	have: ReadonlySet<string> = new Set(),
): { settings: Settings; secrets: Record<string, string> } | { wrong: string } {
	const settings: Settings = {};
	const secrets: Record<string, string> = {};
	for (const field of plugin.fields) {
		const { key } = field;
		const given = input[key] === undefined || input[key] === null ? undefined : input[key];
		const value = given === undefined ? undefined : check(field, given);
		if (given !== undefined && value === undefined) return { wrong: inWords(field.label) };
		if (field.type === "secret") {
			// An empty box means "as it is": the page cannot show what is stored.
			if (!isEmpty(value)) secrets[key] = String(value);
			else if (!field.optional && !have.has(key)) return { wrong: inWords(field.label) };
			continue;
		}
		const next = value ?? old[key] ?? field.default;
		if (isEmpty(next) && !field.optional) return { wrong: inWords(field.label) };
		if (!isEmpty(next)) settings[key] = next!;
	}
	return { settings, secrets };
}
