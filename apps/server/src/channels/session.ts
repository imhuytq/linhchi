import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const digest = (text: string) => createHash("sha256").update(text).digest();
export const same = (given: string | undefined, wanted: string) =>
	given !== undefined && timingSafeEqual(digest(given), digest(wanted));

export const COOKIE = "linhchi";
export const SESSION_SECONDS = 30 * 24 * 3600;
const seal = (token: string, until: string) => createHmac("sha256", token).update(`web:${until}`).digest("base64url");

/** A browser session: proof that the key was given, without the key itself. A new key ends every session. */
export function openSession(token: string, now = Date.now()): string {
	const until = String(Math.floor(now / 1000) + SESSION_SECONDS);
	return `${until}.${seal(token, until)}`;
}

export function validSession(token: string, session: string | undefined, now = Date.now()): boolean {
	const [until, seal_] = session?.split(".") ?? [];
	return !!until && /^\d{1,12}$/.test(until) && Number(until) * 1000 > now && same(seal_, seal(token, until));
}
