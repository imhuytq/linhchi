/** Talks to the server. Knows nothing about screens, so any app can use it. */
export class ApiError extends Error {
	readonly status: number;
	/** Why the server refused, in words for the owner. */
	readonly said: string | undefined;
	constructor(status: number, said?: string) {
		super(`The server answered ${status}`);
		this.status = status;
		this.said = said;
	}
}

/** `url` ends in /api. In a browser that signed in, the cookie is enough; other programs give the key as `token`. */
export function createClient(url: string, token?: string) {
	const call = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
		const response = await fetch(url + path, {
			...init,
			// Makes Cloudflare Access answer 401 instead of sending its sign-in page.
			headers: {
				"x-requested-with": "XMLHttpRequest",
				...(token && { authorization: `Bearer ${token}` }),
				...init.headers,
			},
		});
		if (!response.ok) {
			const { said } = (await response.json().catch(() => ({}))) as { said?: string };
			throw new ApiError(response.status, said);
		}
		return response.json() as Promise<T>;
	};
	return {
		get: <T>(path: string) => call<T>(path),
		post: <T>(path: string, body: object = {}) =>
			call<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
	};
}

export const signedOut = (error: unknown) => error instanceof ApiError && [401, 403].includes(error.status);
