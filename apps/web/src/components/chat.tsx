import { ArrowDownIcon, ArrowUpIcon, SquareIcon, WrenchIcon } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { ApprovalCard } from "@/components/approval-card";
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
import { type MessageInfo, stopThread, useApprovals, useLive, useMessages, useSend } from "@/lib/data";
import { aboutRequest, toolLabel, when } from "@/lib/text";

/** Steps without words are shown together, on one line that opens. */
type Row = { kind: "message"; message: MessageInfo } | { kind: "steps"; id: number; tools: string[] };
function rowsOf(messages: MessageInfo[]): Row[] {
	const rows: Row[] = [];
	for (const m of messages) {
		if (m.text.trim() || m.failed) rows.push({ kind: "message", message: m });
		if (m.tools.length === 0) continue;
		const last = rows.at(-1);
		if (last?.kind === "steps") last.tools.push(...m.tools);
		else rows.push({ kind: "steps", id: m.id, tools: [...m.tools] });
	}
	return rows;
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
	onSent,
	placeholder = say().chat.write,
	draft = "",
}: {
	thread: string | null;
	running: boolean;
	request?: number | undefined;
	onSent?: ((thread: string) => void) | undefined;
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
				onSuccess: (id) => {
					attempt.current = undefined;
					setText("");
					onSent?.(id);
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
					{request && <span className="text-xs">{words.about(request)}</span>}
					<span className="ms-auto flex gap-2">
						{running && thread && (
							<InputGroupButton
								size="icon-sm"
								variant="outline"
								className="rounded-full"
								aria-label={words.stop}
								title={words.stop}
								onClick={() => stopThread(thread).catch(() => toast.error(words.notStopped))}
							>
								<SquareIcon />
							</InputGroupButton>
						)}
						<InputGroupButton
							type="submit"
							size="icon-sm"
							variant="default"
							className="rounded-full"
							disabled={!text.trim() || send.isPending}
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

/** One conversation. `thread` null: a new one, made with the first message. */
export function Chat({
	thread,
	request,
	onSent,
	placeholder,
	empty,
	draft,
}: {
	thread: string | null;
	request?: number | undefined;
	onSent?: (thread: string) => void;
	placeholder?: string;
	empty?: string;
	/** Already written, for the owner to send. */
	draft?: string | undefined;
}) {
	const { messages, queued, running, isPending, isError, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } =
		useMessages(thread);
	const words = say().chat;
	const live = useLive(thread);
	const approvals = (useApprovals().data ?? []).filter((a) => a.thread === thread);
	const working = running || (queued.length > 0 && approvals.length === 0);
	const rows = rowsOf(messages);
	return (
		<div className="mx-auto flex size-full min-h-0 max-w-3xl flex-col px-4">
			<div className="min-h-0 flex-1">
				{thread && isPending ? (
					<div className="flex flex-col gap-4 py-6">
						<Skeleton className="h-10 w-2/3 self-end" />
						<Skeleton className="h-24 w-full" />
					</div>
				) : isError ? (
					<div className="flex h-full flex-col items-center justify-center gap-3 text-sm">
						{words.notLoaded}
						<Button variant="outline" size="sm" onClick={() => refetch()}>
							{say().retry}
						</Button>
					</div>
				) : rows.length + queued.length + approvals.length === 0 && !live ? (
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
											<Button variant="ghost" size="sm" disabled={isFetchingNextPage} onClick={() => fetchNextPage()}>
												{words.older}
											</Button>
										</MessageScrollerItem>
									)}
									{rows.map((row) =>
										row.kind === "steps" ? (
											<MessageScrollerItem key={`s${row.id}`} messageId={`s${row.id}`}>
												<Steps tools={row.tools} />
											</MessageScrollerItem>
										) : (
											<MessageScrollerItem
												key={row.message.id}
												messageId={String(row.message.id)}
												scrollAnchor={row.message.role === "user"}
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
									{approvals.map((a) => (
										<MessageScrollerItem key={a.id} messageId={a.id}>
											<ApprovalCard approval={a} />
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
				onSent={onSent}
				placeholder={placeholder}
				draft={draft}
			/>
		</div>
	);
}
