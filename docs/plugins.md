# Plugins and accounts

Every outside service is a plugin: Telegram, Slack, GitHub, Google, any MCP server. None is needed. With no account at
all, the assistant still works on the web page.

A **plugin** says how a service works. An **account** is one sign-in to it. The owner may add as many accounts of a
plugin as they like, such as a work Slack and a private one, and can turn off, change or remove each on its own while
the app runs.

## Rules of the design

1. **The core knows no service by name.** It knows kinds of parts (below) and asks the open accounts for them. A test
   fails when code outside `plugins/` imports a plugin, or one plugin imports another.
2. **A plugin describes itself.** Fields to fill in, sign-in, tools and their rights, texts in each language, and what
   the model must know. The web page draws its forms from that, so a new service needs no change to the core, the web
   page or the language files.
3. **The account is what runs.** It has its own keys, state, settings and tools. One that fails does not touch the others.
4. **Parts are optional and are only ever added.** A new kind of part is a new optional field of `Parts`. Plugins that
   do not know it keep working.
5. **Rights belong to the core.** A plugin says what a tool does (`read`, `direct`, `write`); the core asks for
   approval, and decides what a schedule or a webhook may start. A plugin cannot grant itself more.
6. **Names are for ever.** The id of an account never changes, as tool names, homes and files are made from it. What
   the owner sees is the title, which they can change.

## The account

| | |
|---|---|
| `id` | `slack`, `slack-work`, `google-private`: the plugin, and a short name for every further account |
| `plugin`, `title` | which plugin, and what the owner calls it |
| `settings`, `version` | the fields that are not secret, and the version of their shape |
| `enabled` | off: closed, but everything is kept |
| `following` | whether its news is watched all the time |
| `tools` | what the owner decided for single tools: off, ask first, only reads |

Secrets are never in the database, in a log or in an answer of the API. They are files that only this user can read:
`secrets/accounts/<id>/<field>`, `secrets/oauth/<id>.json` for sign-ins, and `secrets/apps/<plugin>.json` for an OAuth
app that the owner registered and all accounts of the plugin share.

Tools are named after the account: `slack__send`, `slack_work__send`. Adding a second account changes no name of the first.

States: `off`, `setup` (a key is missing), `sign_in` (the service wants a new sign-in or key), `connecting`, `ready`,
`down` (tried again by itself, after a pause that grows to ten minutes), `newer` (stored by a newer version of the
plugin; left alone).

## What a plugin can bring

`open(account)` returns the parts for one account:

| Part | For | Used by |
|---|---|---|
| `services` | MCP servers, by address or command, with the rights of each tool | the model |
| `tools` | tools written by hand | the model |
| `channel` | a place to talk to the assistant, with cards for approvals; and perhaps topics | conversations, requests |
| `inbox` | conversations with other people, in which someone may ask the owner for something | requests |
| `watch` | things to look at now and then: what is new, changed or gone, and when the owner is busy | alerts |
| `webhooks` | messages that a service sends | conversations |
| `code` | repositories and pull requests | requests, pushing code |
| `close` | tidying up | |

Several accounts can bring the same part. The core puts them together: a message goes to the channel its conversation
lives in; a pull request to the account that can see the repository; overlapping events are found across all calendars,
whichever plugin they came from.

A webhook may only use tools of the account it came through, never `ownerOnly` ones. So a bank notification can add a
transaction to the ledger it belongs to and do nothing else.

## A whole plugin

```ts
import { bearer, definePlugin } from "@linhchi/server/plugin";

export default definePlugin({
	api: 1,
	id: "linear",
	title: "Linear",
	about: { en: "Issues and projects", vi: "Đầu việc và dự án" },
	version: 1,
	fields: [{ key: "key", type: "secret", label: { en: "API key", vi: "Khoá API" }, pattern: /^lin_api_\w+$/ }],
	open: (account) => ({
		services: [
			{
				name: account.name("linear"),
				title: account.title,
				connect: bearer("https://mcp.linear.app/mcp", account.secret("key"), account),
				read: ["ListIssues"],
				write: ["CreateIssue"],
			},
		],
	}),
});
```

Built-in plugins are folders in `apps/server/src/plugins/` listed in `index.ts` there. Your own go into `plugins/<name>/index.ts` at
the root of the repository, which git ignores; they are found when the app starts. **A plugin is code that runs with
all rights of the app, so only add one that you have read.** To use an MCP server without writing any code, add an
account of the plugin "MCP server" on the web page: its tools ask for approval every time until you say otherwise.

## Changing things later

- **Settings of another shape:** raise `version` and write `migrate(settings, from)`. It runs once for each account,
  before it is opened. Settings of a newer version are never touched.
- **Other scopes:** when a plugin asks for more than was granted, the account goes to `sign_in`.
- **A new kind of part:** add an optional field to `Parts` and a place in the core that asks for it.
- **A breaking change of the contract:** raise `api`. Plugins written for another number are refused with a clear message.
