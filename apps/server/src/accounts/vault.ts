import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Grant, GrantFile } from "./oauth.ts";

export interface OAuthApp {
	client_id: string;
	client_secret: string;
}

const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,60}$/;

/** Keys and sign-ins, one file each, readable by this user only. Nothing here is ever logged or sent to a screen. */
export class Vault {
	readonly #root: string;
	constructor(root: string) {
		this.#root = root;
	}

	#path(...parts: string[]): string {
		if (!parts.every((p) => NAME.test(p))) throw new Error("Invalid name");
		return join(this.#root, ...parts);
	}

	async #read(path: string): Promise<string | undefined> {
		try {
			return (await readFile(path, "utf8")).trim() || undefined;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			throw error;
		}
	}

	async #write(path: string, value: string): Promise<void> {
		await mkdir(dirname(path), { recursive: true, mode: 0o700 });
		await chmod(dirname(path), 0o700);
		const temporary = `${path}.${randomBytes(6).toString("hex")}`;
		await writeFile(temporary, value, { mode: 0o600, flag: "wx" });
		await rename(temporary, path);
	}

	/** A key of the app itself, such as that of a model. */
	key(name: string): Promise<string | undefined> {
		return this.#read(this.#path(name));
	}

	setKey(name: string, value: string): Promise<void> {
		return this.#write(this.#path(name), `${value}\n`);
	}

	async dropKey(name: string): Promise<void> {
		await rm(this.#path(name), { force: true });
	}

	secret(account: string, field: string): Promise<string | undefined> {
		return this.#read(this.#path("accounts", account, field));
	}

	setSecret(account: string, field: string, value: string): Promise<void> {
		return this.#write(this.#path("accounts", account, field), `${value}\n`);
	}

	async dropSecret(account: string, field: string): Promise<void> {
		await rm(this.#path("accounts", account, field), { force: true });
	}

	grants(account: string): GrantFile {
		return new GrantFile(join(this.#root, "oauth"), account);
	}

	async grant(account: string): Promise<Grant | undefined> {
		return this.grants(account).read();
	}

	/** When the sign-in was last written, in ms; 0 when there is none. */
	async grantedAt(account: string): Promise<number> {
		return (await stat(this.grants(account).path).catch(() => undefined))?.mtimeMs ?? 0;
	}

	/** The app that the owner registered with a service. Also reads the file as Google offers it for download. */
	async app(plugin: string): Promise<OAuthApp | undefined> {
		const text = await this.#read(`${this.#path("apps", plugin)}.json`);
		if (!text) return undefined;
		const file = JSON.parse(text);
		const { client_id, client_secret } = file.installed ?? file.web ?? file;
		return client_id && client_secret ? { client_id, client_secret } : undefined;
	}

	setApp(plugin: string, app: OAuthApp): Promise<void> {
		return this.#write(`${this.#path("apps", plugin)}.json`, JSON.stringify(app));
	}

	/** Every key and sign-in of an account. */
	async forget(account: string): Promise<void> {
		await rm(this.#path("accounts", account), { recursive: true, force: true });
		await rm(this.grants(account).path, { force: true });
	}
}
