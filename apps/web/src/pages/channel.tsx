import { ArrowLeftIcon, CheckIcon, LightbulbIcon, PencilIcon, StickyNoteIcon, Trash2Icon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { ApprovalCard, answeredEntries } from "@/components/approval-card";
import { ChannelForm } from "@/components/channel-form";
import { Chat, type Entry } from "@/components/chat";
import { Links } from "@/components/links";
import { Page, Problem, Quiet } from "@/components/page";
import { Past } from "@/components/past";
import { RequestCard } from "@/components/request-card";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";
import { say } from "@/i18n/say";
import {
	type ApprovalInfo,
	type ClosedRequest,
	markSeen,
	type RequestInfo,
	type TopicInfo,
	type TopicList,
	useAnswered,
	useApprovals,
	useDesk,
	usePress,
	useRecent,
	useSaveTopic,
	useTopics,
} from "@/lib/data";
import { when } from "@/lib/text";
import { cn } from "@/lib/utils";

/** Whether the owner has to do something, as opposed to somebody else. */
export const isMine = (r: RequestInfo) => r.waitsOn === "owner" || r.drafts.length > 0;

/** The way back to the list, which a phone shows on a page of its own. */
export const Back = () => (
	<Link
		to="/"
		aria-label={say().nav.back}
		className={cn(buttonVariants({ size: "icon-sm", variant: "ghost" }), "-ms-2 md:hidden")}
	>
		<ArrowLeftIcon />
	</Link>
);

const Label = ({ topic }: { topic: TopicInfo }) => (
	<Link to={`/c/${topic.id}`} className="max-w-48 truncate font-medium text-foreground hover:underline">
		{topic.title}
	</Link>
);

const Settled = ({ request: r }: { request: ClosedRequest }) => (
	<Past
		icon={r.kind === "note" ? <StickyNoteIcon /> : r.done ? <CheckIcon /> : <Trash2Icon />}
		title={[r.summary, r.outcome].filter(Boolean).join(" · ")}
	>
		{r.excerpt && <blockquote className="outside border-s-2 ps-3 text-muted-foreground">{r.excerpt}</blockquote>}
		{r.detail && <p className="outside">{r.detail}</p>}
		<Links links={r.links} />
		<p className="outside text-muted-foreground">
			R{r.id} · {[r.from, r.place, when(r.at)].filter(Boolean).join(" · ")}
			{r.closedAt && ` · ${say().request.closed(when(r.closedAt))}`}
		</p>
	</Past>
);

/** A conversation with all that belongs in it, by time. Without `topic`: the main one, which has what waits anywhere. */
function Feed({ list, topic }: { list: TopicList; topic?: TopicInfo }) {
	const words = say().channels;
	const { thread, news } = topic ?? list.main;
	const desk = useDesk();
	const approvals = useApprovals();
	const answered = useAnswered(topic && thread).data ?? [];
	const recent = useRecent(topic?.id ?? 0).data ?? [];
	const [about, setAbout] = useState<number>();
	const [onlyWaiting, setOnlyWaiting] = useState(false);
	const [editing, setEditing] = useState(false);
	const draft = (useLocation().state as { draft?: string } | null)?.draft;
	useEffect(() => {
		if (news === 0) return;
		const look = () => document.visibilityState === "visible" && void markSeen(thread);
		look();
		document.addEventListener("visibilitychange", look);
		return () => document.removeEventListener("visibilitychange", look);
	}, [thread, news]);

	const requests = (desk.data?.requests ?? []).filter((r) => !topic || r.topic === topic.id);
	const asks = (approvals.data ?? []).filter((a) => !topic || a.thread === thread);
	const mine = requests.filter(isMine);
	const count = mine.length + asks.length;
	const elsewhere = (match: (t: TopicInfo) => boolean): ReactNode => {
		const found = topic ? undefined : list.topics.find(match);
		return found && <Label topic={found} />;
	};
	const requestCard = (r: RequestInfo) => (
		<RequestCard
			key={r.id}
			request={r}
			from={elsewhere((t) => t.id === r.topic)}
			onAsk={() => {
				setOnlyWaiting(false);
				setAbout(r.id);
			}}
		/>
	);
	const fromWhere = (a: ApprovalInfo) =>
		elsewhere((t) => t.thread === a.thread) ??
		(a.thread !== thread && (
			<Link to={`/chat/${a.thread}`} className="underline underline-offset-3">
				{say().approvals.from}
			</Link>
		));
	const approvalCard = (a: ApprovalInfo) => <ApprovalCard key={a.id} approval={a} from={fromWhere(a)} />;
	const entries: Entry[] = [
		...requests.map((r) => ({ key: `r${r.id}`, at: r.at, node: requestCard(r) })),
		...recent.map((r) => ({ key: `r${r.id}`, at: r.at, node: <Settled request={r} /> })),
		...answeredEntries(answered, fromWhere),
	];
	const others = topic ? [] : list.topics.filter((t) => t.news > 0 && !t.closed);
	const last = [
		...others.map((t) => ({
			key: `n${t.id}`,
			node: (
				<Link to={`/c/${t.id}`} className="outside block text-xs text-muted-foreground hover:underline">
					<span className="font-medium text-foreground">{t.title}</span>: {words.news(t.news)}
				</Link>
			),
		})),
		...asks.map((a) => ({ key: a.id, node: approvalCard(a) })),
	];
	const urgentFirst = mine.toSorted((a, b) => Number(b.urgent) - Number(a.urgent));
	const theirs = requests.filter((r) => !isMine(r));
	return (
		<section className="flex min-h-0 min-w-0 flex-1 flex-col">
			<header className="flex items-center gap-2 border-b px-4 py-2 text-sm">
				<Back />
				<div className="min-w-0 flex-1">
					<h1 className="truncate font-medium">{topic?.title ?? words.everything}</h1>
					<p className="truncate text-xs text-muted-foreground">{topic ? topic.about : words.everythingNote}</p>
				</div>
				{(count > 0 || onlyWaiting) && (
					<Button
						size="sm"
						variant={onlyWaiting ? "outline" : "default"}
						className="shrink-0 rounded-full"
						onPress={() => setOnlyWaiting(!onlyWaiting)}
					>
						{onlyWaiting ? words.showAll : words.waiting(count)}
					</Button>
				)}
				{topic && (
					<TooltipTrigger delay={600}>
						<Button
							size="icon-sm"
							variant="ghost"
							aria-label={words.change}
							aria-expanded={editing}
							onPress={() => setEditing(!editing)}
						>
							<PencilIcon />
						</Button>
						<Tooltip>{words.change}</Tooltip>
					</TooltipTrigger>
				)}
			</header>
			{topic && editing && <Editing topic={topic} onClose={() => setEditing(false)} />}
			{topic?.closed && <p className="bg-muted px-4 py-1.5 text-center text-xs">{words.isClosed}</p>}
			{(desk.isError || approvals.isError) && (
				<div className="p-4">
					<Problem retry={() => Promise.all([desk.refetch(), approvals.refetch()])} />
				</div>
			)}
			<div className="flex min-h-0 flex-1">
				{onlyWaiting ? (
					<Page>
						{count === 0 && <Quiet>{words.nothing}</Quiet>}
						{asks.map(approvalCard)}
						{urgentFirst.map(requestCard)}
						{theirs.length > 0 && <h2 className="pt-4 text-sm font-medium">{words.others}</h2>}
						{theirs.map(requestCard)}
					</Page>
				) : (
					<Chat
						key={thread}
						thread={thread}
						entries={entries}
						last={last}
						request={about}
						onRequest={setAbout}
						draft={draft}
						empty={topic ? words.emptyChannel : words.empty}
						{...(topic ? { placeholder: say().chat.writeIn(topic.title) } : {})}
					/>
				)}
			</div>
		</section>
	);
}

function Editing({ topic, onClose }: { topic: TopicInfo; onClose: () => void }) {
	const words = say().channels;
	const save = useSaveTopic();
	const turn = (closed: boolean) =>
		save.mutate({ id: topic.id, closed }, { onSuccess: onClose, onError: () => toast.error(say().notSaved) });
	return (
		<div className="border-b bg-muted/40 px-4 py-4">
			<div className="mx-auto flex max-w-3xl flex-col gap-3">
				<ChannelForm topic={topic} onDone={onClose}>
					<Button type="button" size="sm" variant="ghost" onPress={onClose}>
						{say().cancel}
					</Button>
					<Button
						type="button"
						size="sm"
						variant="outline"
						className="ms-auto"
						isDisabled={save.isPending}
						onPress={() => turn(!topic.closed)}
					>
						{topic.closed ? words.reopen : words.close}
					</Button>
				</ChannelForm>
				{!topic.closed && <p className="text-xs text-muted-foreground">{words.closeHint}</p>}
			</div>
		</div>
	);
}

export function EverythingPage() {
	const { data, isError, refetch } = useTopics();
	if (isError && !data) return <Page>{<Problem retry={refetch} />}</Page>;
	return data ? <Feed list={data} /> : null;
}

export function ChannelPage() {
	const id = Number(useParams().id);
	const { data, isError, refetch } = useTopics();
	if (isError && !data) return <Page>{<Problem retry={refetch} />}</Page>;
	if (!data) return null;
	const topic = data.topics.find((t) => t.id === id);
	return topic ? <Feed key={id} list={data} topic={topic} /> : <Navigate to="/" replace />;
}

export function NewChannelPage() {
	const words = say().channels;
	const navigate = useNavigate();
	return (
		<Page title={words.add} note={words.none}>
			<ChannelForm onDone={(id) => navigate(`/c/${id}`, { replace: true })} />
		</Page>
	);
}

/** A channel the assistant would make, as a line in the list that opens to why, and to the answer. */
export function Proposal({ idea }: { idea: TopicList["proposals"][number] }) {
	const words = say().channels;
	const press = usePress();
	const answer = (action: "make" | "no") =>
		press.mutate(`topic:${action}:${idea.id}`, {
			onSuccess: (said) => said && toast(said),
			onError: () => toast.error(say().failed),
		});
	return (
		<Collapsible className="group/idea">
			<CollapsibleTrigger className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-start text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:py-1.5">
				<LightbulbIcon className="size-4 shrink-0" aria-hidden />
				<span className="min-w-0 flex-1 truncate group-data-expanded/idea:whitespace-normal">{idea.title}</span>
				<span className="shrink-0 text-xs">{words.idea}</span>
			</CollapsibleTrigger>
			<CollapsibleContent>
				<div className="flex flex-col gap-2 px-3 pt-1 pb-3 text-xs">
					{idea.about && <p className="outside text-muted-foreground">{idea.about}</p>}
					{idea.mentions > 1 && <p className="text-muted-foreground">{words.mentioned(idea.mentions)}</p>}
					<div className="flex flex-wrap gap-2">
						<Button size="xs" isDisabled={press.isPending} onPress={() => answer("make")}>
							{words.make}
						</Button>
						<Button size="xs" variant="ghost" isDisabled={press.isPending} onPress={() => answer("no")}>
							{words.dontMake}
						</Button>
					</div>
				</div>
			</CollapsibleContent>
		</Collapsible>
	);
}

/** One line in the list: its name, what waits there, and whether something is new. */
export function ChannelLink({ to, title, open, news }: { to: string; title: string; open: number; news: number }) {
	const words = say().channels;
	const { pathname } = useLocation();
	const isHere = pathname === to || (to === "/main" && pathname === "/");
	return (
		<Link
			to={to}
			aria-current={isHere ? "page" : undefined}
			className={cn(
				"flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm hover:bg-sidebar-accent/60 md:py-1.5",
				isHere && "md:bg-sidebar-accent md:font-medium",
				news > 0 && !isHere && "font-medium",
			)}
		>
			<span className="min-w-0 flex-1 truncate">{title}</span>
			{news > 0 && !isHere && (
				<span
					role="img"
					className="size-2 shrink-0 rounded-full bg-primary"
					title={words.newsCount(news)}
					aria-label={words.newsCount(news)}
				/>
			)}
			{open > 0 && (
				<Badge className="tabular-nums" aria-label={words.waiting(open)}>
					{open}
				</Badge>
			)}
		</Link>
	);
}
