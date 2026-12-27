import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { Box, NoBox } from "../src/box/box.ts";

// Needs the image: npm run box. The volume is made for these tests and removed afterwards.
const image = process.env.TEST_BOX_IMAGE ?? "linhchi-box";
const volume = `linhchi-test-${randomBytes(4).toString("hex")}`;
const docker = (...args: string[]) => execFileSync("docker", args, { stdio: "pipe" }).toString();
let ready = true;
try {
	docker("image", "inspect", image);
	docker("volume", "create", volume);
	docker(
		"run",
		"--rm",
		"--pull",
		"never",
		"--user",
		"0",
		"-v",
		`${volume}:/work`,
		"--entrypoint",
		"chown",
		image,
		"1000",
		"/work",
	);
} catch {
	ready = false;
}
const box = new Box(image, volume);
const options = { skip: ready ? false : "no box image", concurrency: true };
after(() => ready && docker("volume", "rm", "-f", volume));

test("a script runs without network, rights, or anything of this machine", options, async () => {
	process.env.CANARY_KEY = "canary";
	const { code, out } = await box.script(
		"bash",
		`id -u; env | grep -c CANARY; ls /Users /var/run/docker.sock 2>&1 | wc -l
touch /etc/x 2>/dev/null || echo readonly
grep CapEff /proc/self/status
python3 - <<'P'
import socket
for host, port in (("1.1.1.1", 443), ("host.docker.internal", 55433)):
    try: socket.create_connection((host, port), 3); print("REACHED", host)
    except OSError: print("closed")
P
echo kept > /work/note`,
	);
	assert.equal(code, 0, out);
	assert.match(out, /^1000\n0\n\s*2\nreadonly\nCapEff:\s*0+\nclosed\nclosed\n$/);
	assert.equal((await box.script("bash", 'cat /work/note; echo "$1"', { args: ["a b"] })).out, "kept\na b\n");
	assert.equal((await box.script("node", "console.log(1 + 1)")).out, "2\n");
	assert.equal((await box.script("python", "print(1 + 1)")).out, "2\n");
});

test("a script that takes too long or is stopped ends, and long output is cut in the middle", options, async () => {
	assert.equal((await box.script("bash", "sleep 60", { seconds: 1 })).code, 124);
	const { out } = await box.script("bash", "echo first; head -c 200000 /dev/zero | tr '\\0' x; echo last", {
		keep: 1000,
	});
	assert.match(out, /^first\nx+\n\[… \d+ characters left out …\]\nx+last\n$/);
	const stop = new AbortController();
	const running = box.script("bash", "sleep 60", { signal: stop.signal });
	setTimeout(() => stop.abort(), 1500);
	await assert.rejects(running, { name: "AbortError" });
});

test("online, only the approved hosts can be reached, and nothing private", {
	...options,
	timeout: 60_000,
}, async () => {
	const { out } = await box.script(
		"python",
		`import os, socket, urllib.request
def go(url):
    try: return urllib.request.urlopen(url, timeout=15).status
    except Exception as e: return "blocked"
print(go("https://registry.npmjs.org/-/ping"), go("https://example.com/"), go("http://registry.npmjs.org/"))
gate = os.environ["https_proxy"].split("/")[2].split(":")[0]
def tunnel(where):
    s = socket.create_connection((gate, 8080), 5); s.sendall(f"CONNECT {where} HTTP/1.1\\r\\n\\r\\n".encode()); return s.recv(100).split(b" ")[1].decode()
print(tunnel("host.docker.internal:443"), tunnel("registry.npmjs.org:22"), tunnel("169.254.169.254:443"))
for host, port in (("1.1.1.1", 443), ("host.docker.internal", 55433), (socket.gethostbyname(gate).rsplit(".", 1)[0] + ".1", 22)):
    try: socket.create_connection((host, port), 3); print("REACHED", host)
    except OSError: print("closed")`,
		{ hosts: ["registry.npmjs.org", "host.docker.internal", "169.254.169.254"] },
	);
	assert.equal(out, "200 blocked blocked\n403 403 403\nclosed\nclosed\nclosed\n");
	assert.equal(docker("network", "ls", "-q", "--filter", "label=linhchi-box"), "");
	assert.equal(docker("ps", "-aq", "--filter", "label=linhchi-box", "--filter", "name=gate"), "");
});

test("says what to do when there is no image", { skip: !ready && "no Docker" }, async () => {
	const none = new Box("linhchi-no-such-image", volume);
	const missing = (e: Error) => e instanceof NoBox && /npm run box/.test(e.message);
	await assert.rejects(none.script("bash", "true"), missing);
	await assert.rejects(none.script("bash", "true", { hosts: ["example.com"] }), missing);
});
