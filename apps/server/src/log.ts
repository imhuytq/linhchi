/** Operational log: ids, names and counts only. Never message text, tool arguments, tool results or tokens. */
export function log(event: string, fields: Record<string, string | number | boolean | undefined> = {}): void {
	console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
}

/** An error's kind without its message, which can quote content or credentials. */
export function errorKind(error: unknown): string {
	if (!(error instanceof Error)) return typeof error;
	const { code = (error as { error_code?: unknown }).error_code } = error as { code?: unknown };
	return typeof code === "string" || typeof code === "number" ? `${error.name}:${code}` : error.name;
}
