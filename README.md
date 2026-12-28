# Linh Chi: a personal assistant you run yourself

A personal assistant for one person. Talk to it on the web, in Telegram, in a terminal or in an interface of your own. It reads your mail, calendar, files, Slack, GitHub, Linear and Notion, reminds you, works on a schedule and runs scripts. Whatever goes out waits for your approval.

Everyone installs their own copy, with their own Anthropic key, accounts and database. **Every service is a plugin that you add if you want it, with as many accounts as you like.** Without any, it still works on the web. The assistant's name, the language (English or Vietnamese), time zone and the hours in which it may disturb you are in a profile, not in the code. Bản tiếng Việt, kèm cách hoạt động chi tiết: [README.vi.md](README.vi.md).

## Set up

You need Node 24. Clone the repository, and in its folder:

1. `npm ci`
2. `npm run setup` asks for names, time zone, hours and your Anthropic key. Keys go to `secrets/`, which git ignores, and are not shown while you type. It also makes `secrets/api-token`, the key for the web page, and adds four sample schedules, all off.
3. `npm run web` builds the web interface. Repeat it when `apps/web/` changes.
4. `npm start`, open http://127.0.0.1:8787 and paste the key (on a Mac: `pbcopy < secrets/api-token`).

In **Settings** on the web you add providers, each with one or more accounts and their keys, and choose the models: one that writes (from Anthropic, OpenAI, Google, OpenRouter, Azure, Amazon Bedrock and some 35 other services, each with your own key) and, if you like, a much cheaper one that only decides, such as Cloudflare Clef, OpenAI GPT-6 Luna, TypeSafe Jev or Gemini Decision. It sorts messages first, so that the other one reads fewer.

A model on **your own server** works too, if the server speaks like OpenAI (vLLM, SGLang, llama.cpp, Ollama, LM Studio): add *Your own server* as a provider and give its address, such as `https://models.example.com/v1`. It needs a context of at least 32,000 tokens, better 64,000 or more, and has to call tools. vLLM does that when it is started with `--enable-auto-tool-choice` and the `--tool-call-parser` that fits the model. Everything the assistant reads goes to that address, so use HTTPS with a key, or a private network. It sends no pictures there.

Everything it remembers is in one SQLite file, `data/linhchi.db`, which it makes by itself. To keep a copy, stop the app and copy the folder `data`. Keep it on a disk of this computer, not on a network drive or in a synced folder. `LINHCHI_DATABASE` names another file.

## Everything, and channels

It starts with one conversation, **Everything**. Talk there about anything. All that waits for you is there too: requests, approvals and drafts.

A **channel** keeps one matter in one place, with its own conversation and requests. Give it a name and one sentence on what belongs there, such as “someone asks me to review a pull request”. New messages are sorted into channels by that sentence, and what fits none stays in Everything. When something comes up three times and has no channel, the assistant suggests one; only you make it. What waits in a channel also shows in Everything, and an answer in one place settles both.

## Connect services

On the page **Connections**, choose a service and fill in its form, which says where to get what it asks for. Changes apply at once. For a second account of a service, add it again with a short name, such as `work`.

| Service | What it does |
|---|---|
| Telegram | A private chat with your own bot, where each topic is a channel and the main chat is Everything |
| Slack | Reads your conversations, sorts what people ask of you into channels, reminds you, sends after approval |
| Google | Reads mail, calendar, Drive, Docs and Sheets |
| GitHub | Reads code, issues and pull requests; comments and pushes after approval |
| Notion, Linear | Read, and write after approval |
| MCP server | Any server that speaks [MCP](https://modelcontextprotocol.io), by its address. You decide what each tool may do |
| ezBookkeeping | Your own ledger; bank notifications become transactions |
| Google Cloud | Reads clusters, logs and metrics; only on a virtual machine there |

`npm run check` tries all accounts without reading data. To let the assistant run scripts and change code, install Docker and build the isolated box once: `npm run box`.

## Make it yours

- **A service that is not listed:** add its MCP server, or write a plugin: [docs/plugins.md](docs/plugins.md).
- **How it should do a certain task:** add a skill, a folder with a `SKILL.md`: [docs/skills.md](docs/skills.md).
- **Memory:** it notes what will still help later, shows “I will remember: …” with a button to forget it, and uses it in every conversation. Lasting facts from what others write to each other are kept apart, with who said them and a link. Both are on the web under Memory.
- **Another interface:** it speaks AG-UI, so ready-made chat interfaces work with it: [docs/ui.md](docs/ui.md).
- **Settings** on the web: language, names, time zone and hours. “What it should always know about you” is the place for whatever is special about you, such as which account is for work. `npm run setup` asks again, and `npm run setup -- profile.json` takes the answers from a file. After a change of language, channels, notes and schedules that exist keep their old words.

In Telegram: `/new` starts over, `/stop` stops the work, `/close` closes the channel of this topic. A topic you make there becomes a channel.

## What is where

| Folder | What it is |
|---|---|
| `apps/server` | The assistant: conversations, plugins, schedules, memory, HTTP |
| `apps/web` | The web interface |
| `packages/api` | Types and the HTTP client that interfaces share |
| `data`, `plugins`, `skills`, `secrets` | Yours; git ignores them |

The tables are in `apps/server/src/schema.ts` ([Drizzle](https://orm.drizzle.team)). After a change there, `npm run db:generate -- --name=what-changed` writes the migration, and the app runs it when it starts.

To work on the web interface, keep `npm start` running, run `npm run dev` in another tab and open http://127.0.0.1:8788. Changes in `apps/web` show at once, with the data of the running server.

`npm test`, `npm run typecheck` and `npm run lint` check the code. The tests use temporary files and a fake model, Telegram and services.
