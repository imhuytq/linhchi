import { ArrowDownIcon, ArrowUpIcon, BrainIcon, SquareIcon, WrenchIcon, XIcon } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import { useSave } from "@/components/form";
import { Markdown } from "@/components/markdown";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Marker, MarkerContent } from "@/components/ui/marker";
import { Message, MessageContent, MessageFooter, MessageHeader } from "@/components/ui/message";
import {
	MessageScroller,
	MessageScrollerButton,
	MessageScrollerContent,
	MessageScrollerItem,
	MessageScrollerProvider,
	MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";
import {
	Trace,
	TraceCollapsible,
	TraceCollapsibleContent,
	TraceCollapsibleTrigger,
	TraceIcon,
	TraceLine,
	TraceTitle,
} from "@/components/ui/trace";
import { say } from "@/i18n/say";
import {
	type MemoryInfo,
	type MessageInfo,
	stopThread,
	useApprovals,
	useLive,
	useMemory,
	useMessages,
	useSend,
} from "@/lib/data";
import { aboutRequest, toolLabel, when } from "@/lib/text";

/** Something else that has its place in a conversation, by its time. */
export interface Entry {
	key: string;
	at: string;
	node: ReactNode;
	/** Over: left out while what was said then is not on the page. */
	past?: boolean;
}
/** Steps without words are shown together, on one line that opens. */
type Row =
	| { kind: "message"; message: MessageInfo }
	| { kind: "steps"; id: number; tools: string[] }
	| { kind: "entry"; entry: Entry };
/** What is older than the oldest message on the page comes first: nothing that waits is hidden behind older ones. */
function rowsOf(messages: MessageInfo[], entries: Entry[]): Row[] {
	const rows: Row[] = [];
	const waiting = entries.toSorted((a, b) => a.at.localeCompare(b.at));
	for (const [i, m] of messages.entries()) {
		while (waiting[0] && waiting[0].at < m.at) rows.push({ kind: "entry", entry: waiting.shift()! });
		// Why it was cut off is told right after it.
		const isTold = messages[i + 1]?.origin === "notice";
		if (m.text.trim() || (m.failed && !isTold)) rows.push({ kind: "message", message: m });
		if (m.tools.length === 0) continue;
		const last = rows.at(-1);
		if (last?.kind === "steps") last.tools.push(...m.tools);
		else rows.push({ kind: "steps", id: m.id, tools: [...m.tools] });
	}
	return [...rows, ...waiting.map((entry) => ({ kind: "entry" as const, entry }))];
}

function Steps({ tools }: { tools: string[] }) {
	return (
		<Trace>
			<TraceCollapsible>
				<TraceCollapsibleTrigger>
					<TraceLine>
						<TraceIcon>
							<WrenchIcon />
						</TraceIcon>
						<TraceTitle>{tools.length === 1 ? toolLabel(tools[0]!) : say().chat.steps(tools.length)}</TraceTitle>
					</TraceLine>
				</TraceCollapsibleTrigger>
				<TraceCollapsibleContent>
					<ol className="ps-6 text-xs">
						{tools.map((tool, i) => (
							<li key={i}>{toolLabel(tool)}</li>
						))}
					</ol>
				</TraceCollapsibleContent>
			</TraceCollapsible>
		</Trace>
	);
}

/** What was learned here, and still counts. */
function Remembered({ note }: { note: MemoryInfo["notes"][number] }) {
	const words = say().memory;
	const { save, busy } = useSave();
	return (
		<div className="flex items-start gap-2 text-xs text-muted-foreground">
			<BrainIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
			<div className="min-w-0">
				<p className="outside">
					{words.remembered}: {note.content}
				</p>
				{note.shown && <p className="outside line-clamp-3 whitespace-pre-wrap">{note.shown}</p>}
			</div>
			<Button
				size="xs"
				variant="ghost"
				className="-mt-1 shrink-0"
				isDisabled={busy}
				onPress={() => save(`/notes/${note.id}/remove`, {}, undefined, words.forgotten)}
			>
				{words.forget}
			</Button>
		</div>
	);
}

function Mine({ text, note }: { text: string; note: string }) {
	const said = aboutRequest(text);
	return (
		<Message align="end">
			<MessageContent>
				{said.request && <MessageHeader>{say().chat.about(said.request)}</MessageHeader>}
				<Bubble align="end" variant="secondary">
					<BubbleContent className="outside">{said.text}</BubbleContent>
				</Bubble>
				<MessageFooter>{note}</MessageFooter>
			</MessageContent>
		</Message>
	);
}

function Said({ message: m }: { message: MessageInfo }) {
	const words = say().chat;
	const source = m.origin?.startsWith("event:")
		? words.event(m.origin.slice(6))
		: m.origin === "schedule"
			? words.schedule
			: undefined;
	if (m.role === "user" && !source) return <Mine text={m.text} note={when(m.at)} />;
	if (source || m.origin === "notice")
		return (
			<Message>
				<MessageContent>
					<MessageHeader>
						{source ?? words.notice} · {when(m.at)}
					</MessageHeader>
					<Bubble variant="outline">
						<BubbleContent className="outside">{m.text}</BubbleContent>
					</Bubble>
				</MessageContent>
			</Message>
		);
	return (
		<Message>
			<MessageContent>
				{m.text.trim() && <Markdown text={m.text} />}
				{m.failed && <p className="text-xs text-destructive">{words.cut}</p>}
			</MessageContent>
		</Message>
	);
}

function Composer({
	thread,
	running,
	request,
	onRequest,
	placeholder = say().chat.write,
	draft = "",
}: {
	thread: string;
	running: boolean;
	request?: number | undefined;
	onRequest?: ((request: number | undefined) => void) | undefined;
	placeholder?: string | undefined;
	draft?: string | undefined;
}) {
	const words = say().chat;
	const [text, setText] = useState(draft);
	const send = useSend();
	const attempt = useRef<{ text: string; key: string }>(undefined);
	const submit = (event?: FormEvent) => {
		event?.preventDefault();
		if (!text.trim() || send.isPending) return;
		// Trying again with the same words is the same message.
		if (attempt.current?.text !== text) attempt.current = { text, key: crypto.randomUUID() };
		send.mutate(
			{ thread, text, key: attempt.current.key, request },
			{
				onSuccess: () => {
					attempt.current = undefined;
					setText("");
					onRequest?.(undefined);
				},
				onError: () => toast.error(words.notSent),
			},
		);
	};
	const onKeyDown = (event: KeyboardEvent) => {
		// While a Vietnamese keyboard is still composing a word, Enter only ends the word.
		if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
		event.preventDefault();
		submit();
	};
	return (
		<form onSubmit={submit} className="pt-2 pb-3">
			<InputGroup>
				<InputGroupTextarea
					aria-label={placeholder}
					placeholder={placeholder}
					className="max-h-48 px-3 pt-3 text-base md:text-sm"
					rows={1}
					value={text}
					readOnly={send.isPending}
					onChange={(event) => setText(event.target.value)}
					onKeyDown={onKeyDown}
				/>
				<InputGroupAddon align="block-end">
					{request && (
						<span className="flex items-center gap-1 text-xs">
							{words.about(request)}
							<InputGroupButton size="icon-xs" aria-label={say().cancel} onPress={() => onRequest?.(undefined)}>
								<XIcon />
							</InputGroupButton>
						</span>
					)}
					<span className="ms-auto flex gap-2">
						{running && (
							<TooltipTrigger delay={600}>
								<InputGroupButton
									size="icon-sm"
									variant="outline"
									className="rounded-full"
									aria-label={words.stop}
									onPress={() => stopThread(thread).catch(() => toast.error(words.notStopped))}
								>
									<SquareIcon />
								</InputGroupButton>
								<Tooltip>{words.stop}</Tooltip>
							</TooltipTrigger>
						)}
						<InputGroupButton
							type="submit"
							size="icon-sm"
							variant="default"
							className="rounded-full"
							isDisabled={!text.trim() || send.isPending}
							aria-label={words.send}
						>
							<ArrowUpIcon />
						</InputGroupButton>
					</span>
				</InputGroupAddon>
			</InputGroup>
		</form>
	);
}

/** One conversation, with what else belongs in it. */
export function Chat({
	thread,
	request,
	onRequest,
	entries = [],
	last = [],
	placeholder,
	empty,
	draft,
}: {
	thread: string;
	/** The request that the next message is about. */
	request?: number | undefined;
	onRequest?: (request: number | undefined) => void;
	entries?: Entry[];
	/** Always at the end, whatever its time. */
	last?: Omit<Entry, "at">[];
	placeholder?: string;
	empty?: string;
	/** Already written, for the owner to send. */
	draft?: string | undefined;
}) {
	const { messages, queued, running, isPending, isError, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } =
		useMessages(thread);
	const words = say().chat;
	const live = useLive(thread);
	const asks = useApprovals().data?.some((a) => a.thread === thread) ?? false;
	const working = running || (queued.length > 0 && !asks);
	const notes = (useMemory().data?.notes ?? [])
		.filter((n) => n.thread === thread)
		.map((note) => ({ key: `note${note.id}`, at: note.at, node: <Remembered note={note} />, past: true }));
	const since = hasNextPage ? (messages[0]?.at ?? "") : "";
	const rows = rowsOf(
		messages,
		[...entries, ...notes].filter((e) => !e.past || e.at >= since),
	);
	// The page scrolls to anchors it has not been to. An older message as one would pull the page back up to it.
	const opened = useRef<number>(undefined);
	if (!isPending) opened.current ??= messages.at(-1)?.id ?? 0;
	return (
		<div className="mx-auto flex size-full min-h-0 max-w-3xl flex-col px-4">
			<div className="min-h-0 flex-1">
				{isPending ? (
					<div className="flex flex-col gap-4 py-6">
						<Skeleton className="h-10 w-2/3 self-end" />
						<Skeleton className="h-24 w-full" />
					</div>
				) : isError ? (
					<div className="flex h-full flex-col items-center justify-center gap-3 text-sm">
						{words.notLoaded}
						<Button variant="outline" size="sm" onPress={() => refetch()}>
							{say().retry}
						</Button>
					</div>
				) : rows.length + queued.length + last.length === 0 && !live ? (
					<p className="flex h-full items-center justify-center text-center text-sm text-muted-foreground">
						{empty ?? words.empty}
					</p>
				) : (
					<MessageScrollerProvider key={thread} autoScroll defaultScrollPosition="end">
						<MessageScroller>
							<MessageScrollerViewport aria-label={words.messages}>
								<MessageScrollerContent className="gap-5 py-4">
									{hasNextPage && (
										<MessageScrollerItem messageId="older" className="text-center">
											<Button variant="ghost" size="sm" isDisabled={isFetchingNextPage} onPress={() => fetchNextPage()}>
												{words.older}
											</Button>
										</MessageScrollerItem>
									)}
									{rows.map((row) =>
										row.kind === "steps" ? (
											<MessageScrollerItem key={`s${row.id}`} messageId={`s${row.id}`}>
												<Steps tools={row.tools} />
											</MessageScrollerItem>
										) : row.kind === "entry" ? (
											<MessageScrollerItem key={row.entry.key} messageId={row.entry.key}>
												{row.entry.node}
											</MessageScrollerItem>
										) : (
											<MessageScrollerItem
												key={row.message.id}
												messageId={String(row.message.id)}
												scrollAnchor={row.message.role === "user" && row.message.id > (opened.current ?? 0)}
											>
												<Said message={row.message} />
											</MessageScrollerItem>
										),
									)}
									{queued.map((q) => (
										<MessageScrollerItem key={`q${q.id}`} messageId={`q${q.id}`} scrollAnchor>
											<Mine text={q.text} note={words.queued} />
										</MessageScrollerItem>
									))}
									{(live || working) && (
										<MessageScrollerItem messageId="live">
											{live && !live.startsWith("⏳") ? (
												<Message>
													<MessageContent>
														<Markdown text={live} />
													</MessageContent>
												</Message>
											) : (
												<Marker aria-live="polite">
													<MarkerContent className="shimmer">
														{live ? live.replace(/^⏳ /, "") : words.working}…
													</MarkerContent>
												</Marker>
											)}
										</MessageScrollerItem>
									)}
									{last.map(({ key, node }) => (
										<MessageScrollerItem key={key} messageId={key}>
											{node}
										</MessageScrollerItem>
									))}
								</MessageScrollerContent>
							</MessageScrollerViewport>
							<MessageScrollerButton aria-label={words.latest}>
								<ArrowDownIcon />
							</MessageScrollerButton>
						</MessageScroller>
					</MessageScrollerProvider>
				)}
			</div>
			<Composer
				key={thread}
				thread={thread}
				running={working}
				request={request}
				onRequest={onRequest}
				placeholder={placeholder}
				draft={draft}
			/>
		</div>
	);
}
