# Linh Chi: a personal assistant you run yourself

A personal assistant for one person. Talk to it on the web, in Telegram or in a terminal. It reads your mail, calendar, files, Slack, GitHub, Linear and Notion, reminds you, works on a schedule and runs scripts. Whatever goes out waits for your approval.

Everyone installs their own copy, with their own Anthropic key, bot, accounts and database. The assistant's name, the language (English or Vietnamese), time zone, working hours and accounts are in a profile, not in the code. Bản tiếng Việt, kèm cách hoạt động chi tiết: [README.vi.md](README.vi.md).

## Set up

You need Node 24 and Docker. Clone the repository, and in its folder:

1. `npm ci`
2. `npm run db` starts a Postgres of its own, open only at `127.0.0.1:55433`. It has no password, so other programs on this computer can read it.
3. `npm run setup` asks for names, time zone, working hours and Google accounts, then for your Anthropic key and Telegram bot. Create the bot with @BotFather and turn on Threaded Mode. Keys go to `secrets/`, which git ignores, and are not shown while you type. It also makes `secrets/api-token`, the key for the web page, and adds four sample schedules, all off.
4. `npm run web` builds the web interface. Repeat it when `apps/web/` changes.
5. `npm start`, open http://127.0.0.1:8787 and paste the key (on a Mac: `pbcopy < secrets/api-token`).
6. Connect the services you use, then restart. `npm run check` tries all of them without reading data.

| Service | Prepare | Connect |
|---|---|---|
| Notion | Nothing | `npm run connect -- notion` |
| Linear | A personal API key in `secrets/linear-api-key` | By itself |
| Google | A Google Cloud project with the APIs and MCP APIs of Gmail, Calendar, Drive, Docs and Sheets turned on. Create an OAuth client of type Desktop and save its JSON file as `secrets/google-oauth.json` | `npm run connect -- google-NAME` for each account of the profile. Read only |
| GitHub | A GitHub App of your own with the callback `http://localhost:27890/callback`, “User-to-server token expiration” on, and access to Issues, Pull requests and Contents (write), Actions and Commit statuses (read). Install it on your repositories and save `{"client_id": "…", "client_secret": "…"}` as `secrets/github-app.json` | `npm run connect -- github` |
| Slack | A Slack app of your own with the user scopes `search:read.public`, `search:read.private`, `search:read.im`, `search:read.mpim`, `search:read.users`, `channels:history`, `groups:history`, `im:history`, `mpim:history`, `channels:read`, `groups:read`, `im:read`, `mpim:read`, `users:read`, `chat:write`. Save the User OAuth Token in the file named in the profile, `secrets/slack-user-token` unless you change it | By itself. Turn on following Slack in Settings |
| Ledger | Your own [ezBookkeeping](https://ezbookkeeping.mayswind.net) server, with its MCP key in `secrets/ezbookkeeping-mcp-token` | Give its addresses in Settings |
| Google Cloud | Run the app on a virtual machine there, with `LINHCHI_VM=1` | Give the project in Settings |

To let it run scripts and change code, build the isolated box once: `npm run box`.

## Change it later

- **Settings** on the web: language, names, time zone and hours apply at once; accounts need a restart. “What it should always know about you” is the place for whatever is special about you, such as which account is for work.
- Or run `npm run setup` again; Enter keeps what is there, and keys that exist are never replaced.
- Or `npm run setup -- profile.json` with the fields to change. They are listed as `Profile` in `apps/server/src/profile.ts`.
- After a change of language, topics, notes and schedules that exist keep their old words.

In Telegram: `/new` starts over, `/stop` stops the work, `/notices` makes this topic the place for notices, `/close` closes a topic of work.

## What is where

| Folder | What it is |
|---|---|
| `apps/server` | The assistant: conversations, services, schedules, memory, Telegram, HTTP |
| `apps/web` | The web interface |
| `packages/api` | Types and the HTTP client that every interface shares |

`npm test`, `npm run typecheck` and `npm run lint` check the code. The tests need the database of step 2 and use a fake model, Telegram and services.
