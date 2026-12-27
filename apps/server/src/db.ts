import pg from "pg";
import { say } from "./i18n/say.ts";

pg.types.setTypeParser(20, Number); // bigint ids stay far below 2^53
// Lists of them, which the types of this package do not know.
const BIGINT_LIST = 1016 as Parameters<typeof pg.types.setTypeParser>[0];
pg.types.setTypeParser(BIGINT_LIST, (text: string) => (text === "{}" ? [] : text.slice(1, -1).split(",").map(Number)));

export const MIGRATIONS = [
	`create table threads (
		id text primary key,
		epoch int not null default 0,          -- a new epoch starts after a compaction or /moi; older ones are kept
		halted boolean not null default false, -- stopped on purpose: do not resume until the next message
		resumes int not null default 0,        -- restarts in a row that found this thread unfinished
		created_at timestamptz not null default now()
	);
	create table messages (
		id bigint generated always as identity primary key,
		thread_id text not null references threads(id),
		epoch int not null,
		payload json not null,                 -- not jsonb: it reorders keys, and resent history must match byte for byte
		delivery text check (delivery in ('pending', 'sent')),
		created_at timestamptz not null default now()
	);
	create index messages_context on messages (thread_id, epoch, id);
	create index messages_undelivered on messages (id) where delivery = 'pending';
	create table inbox (
		id bigint generated always as identity primary key,
		thread_id text not null references threads(id),
		source_key text not null unique,       -- the sender's own id, so a redelivered message is dropped
		text text not null,
		state text not null default 'queued' check (state in ('queued', 'done', 'cancelled')),
		created_at timestamptz not null default now()
	);
	create index inbox_queued on inbox (thread_id, id) where state = 'queued';
	create table approvals (
		id uuid primary key default gen_random_uuid(),
		thread_id text not null references threads(id),
		tool_call_id text not null,
		tool text not null,
		args json not null,
		preview text not null,
		state text not null default 'pending'
			check (state in ('pending', 'approved', 'denied', 'executing', 'done', 'failed', 'cancelled')),
		settled boolean not null default false, -- its tool result is in the conversation
		card_ref text,
		created_at timestamptz not null default now(),
		decided_at timestamptz,
		unique (thread_id, tool_call_id)
	);
	create index approvals_open on approvals (thread_id) where not settled;`,

	// A conversation has an id of its own; home is the place that shows it, such as a Telegram topic.
	`alter table threads add home text unique,
		add trusted boolean not null default false; -- started by the owner, not by outside data such as a webhook
	update threads set home = id, trusted = true;
	alter table approvals add kind text not null default 'write' check (kind in ('write', 'confirm'));`,

	// What a message may lead to depends on where it came from, not on the conversation: bank notifications,
	// scheduled reports and the owner's replies to them share one.
	`alter table threads drop column trusted, add title text;
	alter table inbox add origin text not null default 'owner' check (origin in ('owner', 'schedule', 'bank'));
	alter table messages
		add origin text,                           -- user messages: as in inbox; also 'summary' and 'notice'
		add inbox_id bigint references inbox(id);  -- the text as it was received
	create index messages_thread on messages (thread_id, id);
	create table settings (key text primary key, value json not null);
	create table schedules (
		name text primary key,
		paused boolean not null default true,
		next_at timestamptz,
		run_once boolean not null default false
	);`,

	// Work that reaches the owner through Slack: topics, the requests in them, and how far each Slack conversation was read.
	`create table topics (
		id bigint generated always as identity primary key,
		fixed text unique,                     -- 'review', 'ops' or 'question'; null for one piece of work
		title text not null,
		about text not null default '',
		home text unique,                      -- null until something is shown in it
		closed boolean not null default false,
		active_at timestamptz not null default now()
	);
	create table topic_refs (                  -- pull requests, issues and tasks known to belong to a topic
		ref text primary key,
		topic_id bigint not null references topics(id)
	);
	create table places (                      -- a Slack thread, or a direct conversation outside its threads
		key text primary key,
		channel text not null,
		thread_ts text,
		kind text not null check (kind in ('dm', 'group', 'channel')),
		topic_id bigint references topics(id),
		handled_ts text not null,              -- read up to and including this message
		latest_ts text not null,
		dirty_at timestamptz                   -- since when something new waits to be read
	);
	create table items (
		id bigint generated always as identity primary key,
		topic_id bigint references topics(id), -- null: the owner is asked which topic
		kind text not null check (kind in ('review', 'ops', 'question', 'note')),
		title text not null,
		summary text not null,
		ask text not null default '',
		excerpt text not null,
		asked_by text not null,
		place_key text not null references places(key),
		place_label text not null,
		channel text not null,
		thread_ts text,
		message_ts text not null,
		refs text[] not null default '{}',
		candidates bigint[] not null default '{}',
		urgent boolean not null default false,
		state text not null default 'open' check (state in ('open', 'done', 'dropped')),
		outcome text,
		card_home text,
		card_ref text,
		remind_at timestamptz,
		reminders int not null default 0,
		checked_at timestamptz not null default now(),
		created_at timestamptz not null default now(),
		closed_at timestamptz
	);
	create index items_open on items (topic_id) where state = 'open';`,

	// How the owner handles requests: reviews by bots, messages ready to send, and what the assistant was taught.
	`alter table items
		add waits_on text not null default 'huy' check (waits_on in ('huy', 'them')),
		add basis text not null default '',      -- why the assistant thinks this is what was meant
		add unclear boolean not null default false,
		add ask_back text not null default '',
		add detail text not null default '';     -- the pull request in one line
	create table bot_reviews (
		id bigint generated always as identity primary key,
		item_id bigint not null references items(id),
		ref text not null,
		comment text not null,
		state text not null check (state in ('asking', 'waiting', 'done', 'failed')),
		asked_at timestamptz not null
	);
	create unique index bot_reviews_open on bot_reviews (item_id, ref) where state in ('asking', 'waiting');
	create table drafts (
		id bigint generated always as identity primary key,
		item_id bigint not null references items(id),
		intro text not null,
		text text not null,
		after text not null check (after in ('them', 'done')),
		state text not null default 'shown' check (state in ('shown', 'sending', 'sent', 'dropped', 'failed')),
		card_home text,
		card_ref text,
		changed_at timestamptz not null default now()
	);
	create table habits (
		id bigint generated always as identity primary key,
		subject text not null,                   -- a person or a kind of work; '' for everything
		rule text not null,
		state text not null check (state in ('proposed', 'active', 'off')),
		card_home text,
		card_ref text
	);
	create table corrections (
		id bigint generated always as identity primary key,
		detail text not null,
		learned boolean not null default false,
		created_at timestamptz not null default now()
	);`,

	// Search in old work. words() makes Vietnamese comparable however it was typed: "Đăng nhập" gives {dang,nhap}.
	`create function words(value text) returns text[] language sql immutable parallel safe as $$
		select array(select distinct w from regexp_split_to_table(
			lower(translate(regexp_replace(normalize(value, NFD), '[\\u0300-\\u036f]', '', 'g'), 'đĐ', 'dd')),
			'[^a-z0-9]+') w where w <> '')
	$$;
	create function item_words(value text, refs text[]) returns text[] language sql immutable parallel safe as $$
		select public.words(value || ' ' || array_to_string(refs, ' ')) -- by full name, or a backup cannot be restored
	$$;
	alter table items add words text[] not null generated always as (item_words(
		title || ' ' || summary || ' ' || excerpt || ' ' || asked_by || ' ' || place_label || ' ' || detail || ' ' ||
		coalesce(outcome, ''), refs)) stored;`,

	// One search over requests, notes and old chats. Aliases are other names for a thing, written when it is stored:
	// they are what lets "login" find "đăng nhập".
	`alter table items
		add aliases text not null default '',
		add alias_words text[] not null generated always as (words(aliases)) stored,
		add related bigint references items(id); -- an earlier request much like this one
	create table notes (
		id bigint generated always as identity primary key,
		content text not null,
		aliases text not null default '',
		words text[] not null generated always as (words(content)) stored,
		alias_words text[] not null generated always as (words(aliases)) stored,
		replaced_by bigint references notes(id), -- no longer true, kept as history
		replaced_at timestamptz,
		created_at timestamptz not null default now()
	);
	alter table inbox add words text[] not null generated always as (words(text)) stored;
	create function answer_words(payload json) returns text[] language sql immutable parallel safe as $$
		select public.words(string_agg(c->>'text', ' ')) from json_array_elements(payload->'content') c where c->>'type' = 'text'
	$$;
	-- Only final answers: what tools returned was written by others and is long.
	alter table messages add answer_words text[] generated always as (case
		when origin is null and payload->>'role' = 'assistant' and payload->>'stopReason' = 'stop' then answer_words(payload)
	end) stored;
	create index messages_answers on messages (thread_id, id) where answer_words is not null;`,

	// Schedules belong to the owner, who changes them by talking to the assistant. What is watched all the time is something else.
	`create table watchers (
		name text primary key,
		enabled boolean not null default false
	);
	insert into watchers select case name when 'watch' then 'google' else name end, not paused
		from schedules where name in ('watch', 'slack');
	delete from schedules where name in ('watch', 'slack');
	alter table schedules
		add id bigint generated always as identity,
		add title text not null default '',
		add text text not null default '',
		add asks boolean not null default true, -- the model works on the text; otherwise it is shown as it is
		add with_requests boolean not null default false, -- shows what waits for the owner first
		add cron text, -- in Vietnam time
		add once_at timestamptz,
		-- Keeps an eye on something: a tool that reads, and what it found last time.
		add check_tool text,
		add check_args jsonb,
		add until text, -- when to stop
		add seen text,
		add failures int not null default 0,
		add idle int not null default 0; -- changes in a row that were not worth telling
	delete from schedules where cron is null;
	alter table schedules
		drop constraint schedules_pkey,
		drop column name,
		add primary key (id),
		add check (num_nonnulls(cron, once_at) = 1),
		add check (check_tool is null or cron is not null);`,
	`
	create table scripts (
		name text primary key,
		about text not null,
		language text not null,
		code text not null,
		updated_at timestamptz not null default now()
	);
	-- A commit as the owner sees it on the card: what is pushed is exactly this, whatever happens in the box meanwhile.
	create table pushes (
		id int generated always as identity primary key,
		repo text not null,
		branch text not null,
		is_new boolean not null,
		parent text not null,
		message text not null,
		files jsonb not null, -- emptied once pushed
		summary text not null,
		pushed text, -- the commit on GitHub
		created_at timestamptz not null default now()
	);`,
	// What changes, line by line, also when it is too long for the card.
	"alter table pushes add column diff text not null default ''",
	// What each model call cost. Conversations kept that all along, without what it was for.
	`create table spending (
		id bigint generated always as identity primary key,
		at timestamptz not null default now(),
		purpose text not null,
		model text not null,
		input int not null,
		output int not null,
		cache_read int not null,
		cache_write int not null,
		usd double precision not null
	);
	create index spending_at on spending (at);
	insert into spending (at, purpose, model, input, output, cache_read, cache_write, usd)
		select created_at, 'earlier', coalesce(payload->>'model', ''), (u->>'input')::int, (u->>'output')::int,
			(u->>'cacheRead')::int, (u->>'cacheWrite')::int, (u->'cost'->>'total')::double precision
		from messages, lateral (select payload->'usage' as u) as usage
		where payload->>'role' = 'assistant' and (u->>'totalTokens')::numeric > 0
		order by id;`,

	// The app no longer knows its owner by name.
	`alter table items drop constraint items_waits_on_check;
	update items set waits_on = 'owner' where waits_on = 'huy';
	alter table items alter waits_on set default 'owner', add check (waits_on in ('owner', 'them'));`,

	// Services became plugins with any number of accounts. What was there belongs to the first account of its service.
	`create table accounts (
		id text primary key,
		plugin text not null,
		title text not null,
		settings jsonb not null default '{}', -- never a secret: those are in files
		version int not null default 1,
		enabled boolean not null default true,
		following boolean not null default false,
		tools jsonb not null default '{}',
		created_at timestamptz not null default now(),
		updated_at timestamptz not null default now()
	);
	create table account_state (
		account text not null,
		key text not null,
		value jsonb not null,
		primary key (account, key)
	);

	-- A home starts with the account that shows it.
	update threads set home = 'telegram' || substr(home, 3) where home like 'tg:%';
	update topics set home = 'telegram' || substr(home, 3) where home like 'tg:%';
	update items set card_home = 'telegram' || substr(card_home, 3) where card_home like 'tg:%';
	update drafts set card_home = 'telegram' || substr(card_home, 3) where card_home like 'tg:%';
	update habits set card_home = 'telegram' || substr(card_home, 3) where card_home like 'tg:%';
	insert into accounts (id, plugin, title, settings)
		select 'telegram', 'telegram', 'Telegram', jsonb_build_object('owner_id', split_part(home, ':', 2)::bigint)
		from threads where home ~ '^telegram:[0-9]+:' limit 1;

	alter table items drop constraint items_place_key_fkey;
	alter table places add account text not null default 'slack';
	alter table items add account text not null default 'slack';
	update places set key = 'slack:' || key;
	update items set place_key = 'slack:' || place_key;
	alter table places alter account drop default;
	alter table items alter account drop default, add foreign key (place_key) references places(key);
	insert into accounts (id, plugin, title, following)
		select 'slack', 'slack', 'Slack', coalesce((select enabled from watchers where name = 'slack'), false)
		where exists (select from places);
	insert into account_state (account, key, value)
		select 'slack', case key when 'slack_since' then 'since' else 'skipped' end, value::jsonb
		from settings where key in ('slack_since', 'slack_skipped') and exists (select from places) and value is not null;
	delete from settings where key in ('slack_since', 'slack_skipped', 'watch');
	drop table watchers;

	alter table inbox drop constraint inbox_origin_check;
	update inbox set origin = 'event:ezbookkeeping' where origin = 'bank';
	update messages set origin = 'event:ezbookkeeping' where origin = 'bank';
	alter table inbox add check (origin in ('owner', 'schedule') or origin like 'event:%');
	update spending set purpose = case purpose when 'slack' then 'requests' else 'event' end where purpose in ('slack', 'bank');`,
];

export type Queryable = Pick<pg.Pool, "query"> | pg.PoolClient;

export function createPool(connectionString: string): pg.Pool {
	const pool = new pg.Pool({ connectionString, max: 8 });
	pool.on("error", () => {}); // an idle connection dropped; the next query opens another
	return pool;
}

export async function tx<T>(pool: pg.Pool, work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
	const db = await pool.connect();
	try {
		await db.query("begin");
		const result = await work(db);
		await db.query("commit");
		return result;
	} catch (error) {
		await db.query("rollback").catch(() => {});
		throw error;
	} finally {
		db.release();
	}
}

/** `alone`: this process holds the lock of the running app. Without it, a running app would lose its footing. */
export async function migrate(pool: pg.Pool, alone = false): Promise<void> {
	await tx(pool, async (db) => {
		await db.query("select pg_advisory_xact_lock(727001)");
		await db.query("create table if not exists schema_version (version int primary key)");
		const { rows } = await db.query("select coalesce(max(version), 0) as version from schema_version");
		if (!alone && rows[0].version < MIGRATIONS.length) {
			const free = await db.query("select pg_try_advisory_xact_lock(727002) as ok");
			if (!free.rows[0].ok) throw new Error(say().config.busy);
		}
		for (let v = rows[0].version; v < MIGRATIONS.length; v++) {
			await db.query(MIGRATIONS[v]!);
			await db.query("insert into schema_version values ($1)", [v + 1]);
		}
	});
}

/** Runs are ordered in memory, so only one process may drive the database. Held until the connection ends. */
export async function lockSingleInstance(pool: pg.Pool, onLost: () => void): Promise<() => void> {
	const db = await pool.connect();
	const { rows } = await db.query("select pg_try_advisory_lock(727002) as ok");
	if (!rows[0].ok) {
		db.release();
		throw new Error(say().config.busy);
	}
	let released = false;
	db.on("error", () => {
		if (!released) onLost();
	});
	return () => {
		released = true;
		db.release(true);
	};
}
