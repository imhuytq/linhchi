import type { Context } from "hono";

/** The JSON object that was sent, or an empty one. */
export async function body(c: Context): Promise<Record<string, unknown>> {
	const value: unknown = await c.req.json().catch(() => undefined);
	return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
