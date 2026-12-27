import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { say } from "../i18n/say.ts";

export const LANGUAGES = {
	bash: ["bash", "/tmp/script.sh"],
	python: ["python3", "/tmp/script.py"],
	node: ["node", "/tmp/script.mjs"],
} as const;
export type Language = keyof typeof LANGUAGES;

const GATE = join(import.meta.dirname, "../../box/gate.mjs");
/** What every container gets: no rights on the machine, no writable disk but /tmp, bounded use of it. */
const LOCKED = [
	...["--rm", "--init", "--pull", "never", "--read-only", "--cap-drop", "ALL"],
	...["--security-opt", "no-new-privileges", "--user", "1000:1000", "--pids-limit", "512"],
	...["--memory", "2g", "--memory-swap", "2g", "--cpus", "2", "--label", "linhchi-box"],
];

/** The box cannot be used at all. The message is for the owner. */
export class NoBox extends Error {}

export interface BoxRun {
	/** 124 when it took too long. */
	code: number;
	out: string;
}
export interface BoxOptions {
	/** Reachable over HTTPS. None: no network at all. */
	hosts?: string[];
	stdin?: string | Readable;
	seconds?: number;
	/** Characters of output to keep; the middle is left out. */
	keep?: number;
	signal?: AbortSignal;
}

export type ScriptOptions = Omit<BoxOptions, "stdin"> & { args?: string[] };

/**
 * Runs commands in a container of their own, which is gone afterwards. Only /work, a Docker volume, stays.
 * Nothing of this machine is in there: no folder, no key, no environment.
 */
export class Box {
	readonly #image: string;
	readonly #volume: string;
	constructor(image = "linhchi-box", volume = "linhchi-box") {
		this.#image = image;
		this.#volume = volume;
	}

	script(language: Language, code: string, { args = [], ...options }: ScriptOptions = {}): Promise<BoxRun> {
		return this.run(["sh", "-c", 'cat > "$2" && exec "$@" < /dev/null', "sh", ...LANGUAGES[language], ...args], {
			...options,
			stdin: code,
		});
	}

	async run(argv: string[], options: BoxOptions = {}): Promise<BoxRun> {
		const { hosts = [], seconds = 120, signal } = options;
		signal?.throwIfAborted();
		const id = `linhchi-box-${randomBytes(6).toString("hex")}`;
		const gate = hosts.length > 0 ? await this.#gate(id, hosts, seconds) : undefined;
		const proxy = `http://${id}-gate:8080`;
		const online = ["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY"].flatMap((k) => ["-e", `${k}=${proxy}`]);
		try {
			const child = docker([
				...["run", "-i", "--name", id, ...LOCKED, "--network", gate ? id : "none"],
				...["--tmpfs", "/tmp:rw,exec,mode=1777,size=1g", "-v", `${this.#volume}:/work`, "-w", "/work"],
				// Not in /work: settings left there by one script would apply to the next.
				...["-e", "HOME=/tmp", ...(gate ? [...online, "-e", "NODE_USE_ENV_PROXY=1"] : [])],
				...[this.#image, "timeout", "-k", "5", String(seconds), ...argv],
			]);
			// Also when the client hangs, as the time limit inside is out of reach of a stopped Docker.
			const kill = () => void docker(["kill", id]).on("error", () => {});
			const late = setTimeout(kill, (seconds + 15) * 1000);
			signal?.addEventListener("abort", kill, { once: true });
			try {
				const result = await finish(child, options.stdin, options.keep ?? 30_000);
				signal?.throwIfAborted();
				if (result.code === 125) throw new NoBox(why(result.out));
				return result;
			} finally {
				clearTimeout(late);
				signal?.removeEventListener("abort", kill);
			}
		} finally {
			await gate?.();
		}
	}

	/** A network without a way out, and on its edge the one program that lets approved hosts through. */
	async #gate(id: string, hosts: string[], seconds: number): Promise<() => Promise<void>> {
		const name = `${id}-gate`;
		const close = async () => {
			await quiet(["rm", "-f", name]);
			await quiet(["network", "rm", id]);
		};
		try {
			// isolated: not even an address of the host on this network.
			const isolated = "com.docker.network.bridge.gateway_mode_ipv4=isolated";
			await must(["network", "create", "--internal", "-o", isolated, "--label", "linhchi-box", id]);
			const env = ["-e", `HOSTS=${hosts.join(",")}`];
			const command = ["timeout", String(seconds + 60), "node", "--input-type=module", "-"];
			const child = docker([
				"run",
				"-i",
				"--name",
				name,
				...LOCKED,
				"--network",
				"bridge",
				...env,
				this.#image,
				...command,
			]);
			await new Promise<void>((resolve, reject) => {
				let said = "";
				const hear = (chunk: Buffer) => {
					said += chunk;
					if (said.includes("ready")) resolve();
				};
				child.stdout!.on("data", hear);
				child.stderr!.on("data", hear);
				child.on("error", () => reject(new NoBox(why(""))));
				child.on("close", () => reject(new NoBox(why(said))));
				child.stdin!.on("error", () => {});
				child.stdin!.end(readFileSync(GATE));
			});
			await must(["network", "connect", id, name]);
			return close;
		} catch (error) {
			await close();
			throw error;
		}
	}
}

const why = (said: string) => (/No such image|Unable to find image/i.test(said) ? say().box.missing : say().box.failed);

/** Docker gets what it needs to find its server, and none of this app's settings. */
function docker(args: string[]): ChildProcess {
	const env = Object.fromEntries(
		["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT"].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])),
	);
	return spawn("docker", args, { env, stdio: ["pipe", "pipe", "pipe"] });
}

async function finish(child: ChildProcess, stdin: string | Readable | undefined, keep: number): Promise<BoxRun> {
	const half = Math.floor(keep / 2);
	let [head, tail, left] = ["", "", 0];
	const hear = (chunk: string) => {
		const room = Math.max(0, half - head.length);
		head += chunk.slice(0, room);
		tail += chunk.slice(room);
		if (tail.length > half) {
			left += tail.length - half;
			tail = tail.slice(-half);
		}
	};
	child.stdout!.setEncoding("utf8").on("data", hear);
	child.stderr!.setEncoding("utf8").on("data", hear);
	const closed = new Promise<number>((resolve, reject) => {
		child.on("error", () => reject(new NoBox(why(""))));
		child.on("close", (code) => resolve(code ?? 137));
	});
	// A program may end without reading all of its input.
	if (stdin === undefined || typeof stdin === "string") child.stdin!.on("error", () => {}).end(stdin ?? "");
	else void pipeline(stdin, child.stdin!).catch(() => child.stdin!.destroy());
	const code = await closed;
	return { code, out: left > 0 ? `${head}\n[… ${left} characters left out …]\n${tail}` : head + tail };
}

async function must(args: string[]): Promise<void> {
	const { code, out } = await finish(docker(args), undefined, 2000);
	if (code !== 0) throw new NoBox(why(out));
}
const quiet = (args: string[]) => must(args).catch(() => {});
