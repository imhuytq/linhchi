// The only way out for a script that the owner let go online: HTTPS to the hosts they approved, and never to a private address,
// which would be this machine, its database, or the metadata server of a cloud VM.
import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import { BlockList, connect } from "node:net";

const hosts = new Set(process.env.HOSTS.split(","));
const inside = new BlockList();
for (const range of [
	"0.0.0.0/8",
	"10.0.0.0/8",
	"100.64.0.0/10",
	"127.0.0.0/8",
	"169.254.0.0/16",
	"172.16.0.0/12",
	"192.0.0.0/24",
	"192.168.0.0/16",
	"198.18.0.0/15",
	"224.0.0.0/3",
]) {
	const [address, bits] = range.split("/");
	inside.addSubnet(address, Number(bits));
}

const server = createServer((_request, response) => response.writeHead(403).end("Only HTTPS\n"));
server.on("connect", async (request, client, head) => {
	client.on("error", () => {});
	const [host, port] = request.url.split(":");
	try {
		if (port !== "443" || !hosts.has(host.toLowerCase())) throw new Error("not approved");
		const { address } = await lookup(host, { family: 4 });
		if (inside.check(address)) throw new Error("private address");
		const out = connect(443, address, () => {
			client.write("HTTP/1.1 200 OK\r\n\r\n");
			out.write(head);
			out.pipe(client).pipe(out);
		});
		out.on("error", () => client.destroy());
		client.on("close", () => out.destroy());
	} catch {
		client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
	}
});
server.listen(8080, () => console.log("ready"));
