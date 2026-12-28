# Your own interface

The web page in `apps/web` is one interface among others. There are two ways to add yours, and both need the key in
`secrets/api-token`, sent as `Authorization: Bearer <key>`.

- **AG-UI**, an open protocol between chat interfaces and agents: `POST /api/agent`. Ready-made interfaces such as
  [assistant-ui](https://www.assistant-ui.com/docs/runtimes/ag-ui/overview) and
  [CopilotKit](https://docs.copilotkit.ai) speak it, and so does the small client library
  [`@ag-ui/client`](https://www.npmjs.com/package/@ag-ui/client).
- **The API of the web page**, for everything else: requests, schedules, memory, accounts, costs.

The key can do everything the owner can. Keep it on a server or on your own device, never in a page for others.

## AG-UI

```ts
import { HttpAgent } from "@ag-ui/client";

const agent = new HttpAgent({
	url: "http://127.0.0.1:8787/api/agent",
	headers: { authorization: `Bearer ${key}` },
	threadId: "my-first-chat",
});
agent.addMessage({ id: crypto.randomUUID(), role: "user", content: "What is on my calendar today?" });
await agent.runAgent({}, { onTextMessageContentEvent: ({ event }) => process.stdout.write(event.delta) });
```

- **Conversations are kept here.** `threadId` is any name of letters, digits and `_ . : -`; a new one starts a
  conversation. Those of `GET /api/threads` work too, also one from Telegram. Of the messages in a request only the user
  messages at its end count, and only those not received before, so give each message its own `id` and keep it.
- **To open a conversation,** run it without a new message: the last 200 messages come back as `MESSAGES_SNAPSHOT`, and
  what is still being worked on follows.
- **Tools** show as `TOOL_CALL_*` events. They run here, not in the interface.
- **Approvals** end a run with `outcome: { type: "interrupt" }`. Show `message` of each interrupt word for word: it is
  exactly what will be done. Answer all of them in the next run:
  `resume: [{ interruptId, status: "resolved", payload: { approved: true } }]`. They can also be answered in any other
  place where the assistant shows them, and the first answer counts.
- **Errors** are `RUN_ERROR` with a text for the owner and a `code`: `model`, `broken`, `interrupt_open` (answer the
  approval first), `interrupt_unknown`, `interrupt_payload`, `interrupt_expired`, `interrupt_closed` (answered
  differently before).
- **Leaving does not stop the work.** `POST /api/threads/<id>/stop` does.

Not supported: pictures and files, tools that run in the interface, `state` and `context` (both are ignored), and
branches of a conversation made by editing an old message.

### From a page in the browser

Other websites are refused unless you list them: `HTTP_ORIGINS=http://localhost:3000 npm start`, with commas between
several.

## The API of the web page

Types and a small client are in `packages/api`. Bodies are JSON. What is refused for its content gets 422 and the reason
in `said`.

| For | Paths under `/api` |
|---|---|
| Conversations | `GET /threads`, `POST /threads`, `GET /threads/:id/messages`, `POST /threads/:id/messages` (`text`, and `key`, a UUID made by you, so sending again does no harm), `POST /threads/:id/stop` |
| Approvals | `GET /approvals`, `GET /approvals/answered` (the latest 50, `?thread=` for one conversation), `GET /approvals/:id/diff`, `POST /approvals/:id` (`approve`) |
| Channels (`topic` in the code) | `GET /topics`, `GET /topics/:id/recent` (0: the main conversation), `POST /topics` (`title`, `about`), `POST /topics/:id` (`title`, `about`, `closed`), `POST /threads/:id/seen` |
| Requests | `GET /desk`, `GET /requests/:id/choices`, `POST /desk/press` (`data` of a button), `POST /drafts/:id/send` (`text`) |
| Schedules, memory, scripts, skills | `GET /schedules`, `/memory`, `/heard?q=…` (what other people said), `/scripts`, `/skills` |
| Accounts, profile, costs | `GET /accounts`, `/plugins`, `/profile`, `/costs?days=30` |
| Pause everything that the owner did not start | `GET /pause`, `POST /pause` (`on`) |
| What changed | `GET /events` (SSE): the text being written, and which part to fetch again |

The changing calls of the last groups are in `apps/server/src/channels/manage.ts`.
