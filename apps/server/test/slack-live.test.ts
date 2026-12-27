import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { Heard } from "../src/plugin.ts";
import { type LiveClient, liveMessage, SlackLive } from "../src/plugins/slack/live.ts";

const event = {
	type: "message",
	channel: "D1",
	channel_type: "im",
	ts: "1700000000.000100",
	user: "U2",
	text: "anh ơi",
};

test("only new messages count, whatever Slack sends", () => {
	const hit = { channel: "D1", kind: "dm", ts: event.ts, thread: undefined, mine: false, bot: false };
	const all = { ...hit, text: "anh ơi", mentionsOwner: false };
	assert.deepEqual(liveMessage(event, "U1"), all);
	assert.equal(liveMessage({ ...event, user: "U1" }, "U1")?.mine, true);
	assert.equal(liveMessage({ ...event, text: "<@U1> ơi" }, "U1")?.mentionsOwner, true);
	assert.equal(liveMessage({ ...event, channel_type: "group" }, "U1")?.kind, "channel");
	assert.equal(liveMessage({ ...event, channel_type: "mpim" }, "U1")?.kind, "group");
	assert.equal(liveMessage({ ...event, thread_ts: "1600000000.000100" }, "U1")?.thread, "1600000000.000100");
	assert.equal(liveMessage({ ...event, thread_ts: event.ts }, "U1")?.thread, undefined);
	assert.equal(liveMessage({ ...event, bot_id: "B1" }, "U1")?.bot, true);
	for (const other of [{ subtype: "message_changed" }, { subtype: "channel_join" }, { ts: "x" }, { channel_type: "?" }])
		assert.equal(liveMessage({ ...event, ...other }, "U1"), undefined);
	assert.equal(liveMessage({ type: "reaction_added" }, "U1"), undefined);
	assert.equal(liveMessage(undefined, "U1"), undefined);
});

class FakeClient extends EventEmitter implements LiveClient {
	closed = 0;
	readonly fails: boolean;
	constructor(fails: boolean) {
		super();
		this.fails = fails;
	}
	async start() {
		if (this.fails) throw Object.assign(new Error("no"), { data: { error: "invalid_auth" } });
	}
	async disconnect() {
		this.closed++;
		this.emit("disconnected");
	}
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("acknowledges everything, connects again when the connection ends, and stops for good", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const clients: FakeClient[] = [];
	const heard: Heard[] = [];
	const failing = [false, true, true, false];
	const live = new SlackLive(
		"xapp-test",
		async () => "U1",
		() => {
			const client = new FakeClient(failing.shift() ?? false);
			clients.push(client);
			return client;
		},
	);
	live.start((m) => heard.push(m));
	live.start((m) => heard.push(m));
	await settle();
	assert.equal(clients.length, 1);
	assert.ok(live.since());
	let acks = 0;
	const send = (client: FakeClient, type: string, body: object) =>
		client.emit("slack_event", { type, body, ack: async () => void acks++ });
	send(clients[0]!, "events_api", { event });
	send(clients[0]!, "interactive", { event });
	await settle();
	assert.deepEqual([heard.length, acks], [1, 2]);

	clients[0]!.emit("disconnected");
	assert.equal(live.since(), undefined);
	for (const [pause, count] of [
		[1000, 2],
		[2000, 3],
		[3999, 3],
		[1, 4],
	] as const) {
		t.mock.timers.tick(pause);
		await settle();
		assert.equal(clients.length, count);
	}
	assert.ok(live.since());

	await live.stop();
	assert.equal(clients[3]!.closed, 1);
	send(clients[3]!, "events_api", { event });
	t.mock.timers.tick(3_600_000);
	await settle();
	assert.deepEqual([heard.length, clients.length, live.since()], [1, 4, undefined]);
});
