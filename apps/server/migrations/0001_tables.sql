CREATE TABLE "account_state" (
	"account" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	CONSTRAINT "account_state_pkey" PRIMARY KEY("account","key")
);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"plugin" text NOT NULL,
	"title" text NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"following" boolean DEFAULT false NOT NULL,
	"tools" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" text NOT NULL,
	"kind" text DEFAULT 'write' NOT NULL,
	"tool_call_id" text NOT NULL,
	"tool" text NOT NULL,
	"args" json NOT NULL,
	"preview" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"settled" boolean DEFAULT false NOT NULL,
	"card_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "approvals_thread_id_tool_call_id_key" UNIQUE("thread_id","tool_call_id"),
	CONSTRAINT "approvals_kind_check" CHECK ("approvals"."kind" in ('write', 'confirm')),
	CONSTRAINT "approvals_state_check" CHECK ("approvals"."state" in ('pending', 'approved', 'denied', 'executing', 'done', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "bot_reviews" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bot_reviews_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"item_id" bigint NOT NULL,
	"ref" text NOT NULL,
	"comment" text NOT NULL,
	"state" text NOT NULL,
	"asked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "bot_reviews_state_check" CHECK ("bot_reviews"."state" in ('asking', 'waiting', 'done', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "corrections" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "corrections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"detail" text NOT NULL,
	"learned" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "drafts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "drafts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"item_id" bigint NOT NULL,
	"intro" text NOT NULL,
	"text" text NOT NULL,
	"after" text NOT NULL,
	"state" text DEFAULT 'shown' NOT NULL,
	"card_home" text,
	"card_ref" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drafts_after_check" CHECK ("drafts"."after" in ('them', 'done')),
	CONSTRAINT "drafts_state_check" CHECK ("drafts"."state" in ('shown', 'sending', 'sent', 'dropped', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "habits" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "habits_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"subject" text NOT NULL,
	"rule" text NOT NULL,
	"state" text NOT NULL,
	"card_home" text,
	"card_ref" text,
	CONSTRAINT "habits_state_check" CHECK ("habits"."state" in ('proposed', 'active', 'off'))
);
--> statement-breakpoint
CREATE TABLE "inbox" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "inbox_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"thread_id" text NOT NULL,
	"source_key" text NOT NULL,
	"text" text NOT NULL,
	"origin" text DEFAULT 'owner' NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"words" text[] GENERATED ALWAYS AS (words(text)) STORED NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_source_key_key" UNIQUE("source_key"),
	CONSTRAINT "inbox_state_check" CHECK ("inbox"."state" in ('queued', 'done', 'cancelled')),
	CONSTRAINT "inbox_origin_check" CHECK ("inbox"."origin" in ('owner', 'schedule') or "inbox"."origin" like 'event:%')
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"topic_id" bigint,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"ask" text DEFAULT '' NOT NULL,
	"excerpt" text NOT NULL,
	"asked_by" text NOT NULL,
	"place_key" text NOT NULL,
	"place_label" text NOT NULL,
	"account" text NOT NULL,
	"channel" text NOT NULL,
	"thread_ts" text,
	"message_ts" text NOT NULL,
	"refs" text[] DEFAULT '{}' NOT NULL,
	"candidates" bigint[] DEFAULT '{}' NOT NULL,
	"urgent" boolean DEFAULT false NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"outcome" text,
	"card_home" text,
	"card_ref" text,
	"remind_at" timestamp with time zone,
	"reminders" integer DEFAULT 0 NOT NULL,
	"waits_on" text DEFAULT 'owner' NOT NULL,
	"basis" text DEFAULT '' NOT NULL,
	"unclear" boolean DEFAULT false NOT NULL,
	"ask_back" text DEFAULT '' NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"aliases" text DEFAULT '' NOT NULL,
	"related" bigint,
	"words" text[] GENERATED ALWAYS AS (item_words(
			title || ' ' || summary || ' ' || excerpt || ' ' || asked_by || ' ' || place_label || ' ' || detail || ' ' ||
			coalesce(outcome, ''), refs)) STORED NOT NULL,
	"alias_words" text[] GENERATED ALWAYS AS (words(aliases)) STORED NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "items_kind_check" CHECK ("items"."kind" in ('review', 'ops', 'question', 'note')),
	CONSTRAINT "items_state_check" CHECK ("items"."state" in ('open', 'done', 'dropped')),
	CONSTRAINT "items_waits_on_check" CHECK ("items"."waits_on" in ('owner', 'them'))
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"thread_id" text NOT NULL,
	"epoch" integer NOT NULL,
	"payload" json NOT NULL,
	"delivery" text,
	"origin" text,
	"inbox_id" bigint,
	"answer_words" text[] GENERATED ALWAYS AS (case
			when origin is null and payload->>'role' = 'assistant' and payload->>'stopReason' = 'stop' then answer_words(payload)
		end) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "messages_delivery_check" CHECK ("messages"."delivery" in ('pending', 'sent'))
);
--> statement-breakpoint
CREATE TABLE "notes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"content" text NOT NULL,
	"aliases" text DEFAULT '' NOT NULL,
	"words" text[] GENERATED ALWAYS AS (words(content)) STORED NOT NULL,
	"alias_words" text[] GENERATED ALWAYS AS (words(aliases)) STORED NOT NULL,
	"replaced_by" bigint,
	"replaced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "places" (
	"key" text PRIMARY KEY NOT NULL,
	"account" text NOT NULL,
	"channel" text NOT NULL,
	"thread_ts" text,
	"kind" text NOT NULL,
	"topic_id" bigint,
	"handled_ts" text NOT NULL,
	"latest_ts" text NOT NULL,
	"dirty_at" timestamp with time zone,
	CONSTRAINT "places_kind_check" CHECK ("places"."kind" in ('dm', 'group', 'channel'))
);
--> statement-breakpoint
CREATE TABLE "pushes" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pushes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"repo" text NOT NULL,
	"branch" text NOT NULL,
	"is_new" boolean NOT NULL,
	"parent" text NOT NULL,
	"message" text NOT NULL,
	"files" jsonb NOT NULL,
	"summary" text NOT NULL,
	"diff" text DEFAULT '' NOT NULL,
	"pushed" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "schedules" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "schedules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"title" text DEFAULT '' NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"asks" boolean DEFAULT true NOT NULL,
	"with_requests" boolean DEFAULT false NOT NULL,
	"cron" text,
	"once_at" timestamp with time zone,
	"paused" boolean DEFAULT true NOT NULL,
	"next_at" timestamp with time zone,
	"run_once" boolean DEFAULT false NOT NULL,
	"check_tool" text,
	"check_args" jsonb,
	"until" text,
	"seen" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"idle" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "schedules_check" CHECK (num_nonnulls("schedules"."cron", "schedules"."once_at") = 1),
	CONSTRAINT "schedules_check1" CHECK ("schedules"."check_tool" is null or "schedules"."cron" is not null)
);
--> statement-breakpoint
CREATE TABLE "scripts" (
	"name" text PRIMARY KEY NOT NULL,
	"about" text NOT NULL,
	"language" text NOT NULL,
	"code" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" json NOT NULL
);
--> statement-breakpoint
CREATE TABLE "spending" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "spending_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"purpose" text NOT NULL,
	"model" text NOT NULL,
	"input" integer NOT NULL,
	"output" integer NOT NULL,
	"cache_read" integer NOT NULL,
	"cache_write" integer NOT NULL,
	"usd" double precision NOT NULL
);
--> statement-breakpoint
CREATE TABLE "threads" (
	"id" text PRIMARY KEY NOT NULL,
	"home" text,
	"title" text,
	"epoch" integer DEFAULT 0 NOT NULL,
	"halted" boolean DEFAULT false NOT NULL,
	"resumes" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "threads_home_key" UNIQUE("home")
);
--> statement-breakpoint
CREATE TABLE "topic_refs" (
	"ref" text PRIMARY KEY NOT NULL,
	"topic_id" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "topics" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "topics_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"fixed" text,
	"title" text NOT NULL,
	"about" text DEFAULT '' NOT NULL,
	"home" text,
	"closed" boolean DEFAULT false NOT NULL,
	"active_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "topics_fixed_key" UNIQUE("fixed"),
	CONSTRAINT "topics_home_key" UNIQUE("home")
);
--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_reviews" ADD CONSTRAINT "bot_reviews_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox" ADD CONSTRAINT "inbox_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_topic_id_fkey" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_place_key_fkey" FOREIGN KEY ("place_key") REFERENCES "public"."places"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_related_fkey" FOREIGN KEY ("related") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_inbox_id_fkey" FOREIGN KEY ("inbox_id") REFERENCES "public"."inbox"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_replaced_by_fkey" FOREIGN KEY ("replaced_by") REFERENCES "public"."notes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "places" ADD CONSTRAINT "places_topic_id_fkey" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_refs" ADD CONSTRAINT "topic_refs_topic_id_fkey" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approvals_open" ON "approvals" USING btree ("thread_id") WHERE not "approvals"."settled";--> statement-breakpoint
CREATE UNIQUE INDEX "bot_reviews_open" ON "bot_reviews" USING btree ("item_id","ref") WHERE "bot_reviews"."state" in ('asking', 'waiting');--> statement-breakpoint
CREATE INDEX "inbox_queued" ON "inbox" USING btree ("thread_id","id") WHERE "inbox"."state" = 'queued';--> statement-breakpoint
CREATE INDEX "items_open" ON "items" USING btree ("topic_id") WHERE "items"."state" = 'open';--> statement-breakpoint
CREATE INDEX "messages_context" ON "messages" USING btree ("thread_id","epoch","id");--> statement-breakpoint
CREATE INDEX "messages_thread" ON "messages" USING btree ("thread_id","id");--> statement-breakpoint
CREATE INDEX "messages_undelivered" ON "messages" USING btree ("id") WHERE "messages"."delivery" = 'pending';--> statement-breakpoint
CREATE INDEX "messages_answers" ON "messages" USING btree ("thread_id","id") WHERE "messages"."answer_words" is not null;--> statement-breakpoint
CREATE INDEX "spending_at" ON "spending" USING btree ("at");