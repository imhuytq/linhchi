import { Link, Navigate, useParams } from "react-router";
import { ApprovalCard, answeredEntries } from "@/components/approval-card";
import { Chat } from "@/components/chat";
import { Page, Problem } from "@/components/page";
import { say } from "@/i18n/say";
import { type ThreadInfo, useAnswered, useApprovals, useThreads } from "@/lib/data";
import { aboutRequest, when } from "@/lib/text";
import { Back } from "@/pages/channel";

const titleOf = (t: ThreadInfo) => aboutRequest(t.title ?? "").text || say().chat.untitled;

/** Conversations that are no channel: from before there were any, or begun in another app. */
export function useOthers(): ThreadInfo[] {
	const { data } = useThreads();
	return data?.threads.filter((t) => t.lastAt && t.topic === null && t.id !== data.main) ?? [];
}

export function OthersPage() {
	const { isError, refetch } = useThreads();
	const words = say().chat;
	return (
		<Page title={words.old} note={words.oldNote}>
			{isError && <Problem retry={refetch} />}
			<ul className="divide-y border-y text-sm">
				{useOthers().map((t) => (
					<li key={t.id}>
						<Link to={`/chat/${t.id}`} className="flex items-center gap-3 px-2 py-3 hover:bg-muted/60">
							<span className="min-w-0 flex-1 truncate">{titleOf(t)}</span>
							<span className="shrink-0 text-xs text-muted-foreground">
								{t.lastAt && when(t.lastAt)}
								{t.channel && ` · ${t.channel}`}
							</span>
						</Link>
					</li>
				))}
			</ul>
		</Page>
	);
}

export function OtherPage() {
	const { id = "" } = useParams();
	const { data } = useThreads();
	const approvals = useApprovals().data?.filter((a) => a.thread === id) ?? [];
	const answered = useAnswered(id).data ?? [];
	const thread = data?.threads.find((t) => t.id === id);
	if (!data) return null;
	// Old links lead here for every conversation.
	if (!thread) return <Navigate to={id === data.main ? "/main" : "/"} replace />;
	if (thread.id === data.main) return <Navigate to="/main" replace />;
	if (thread.topic !== null) return <Navigate to={`/c/${thread.topic}`} replace />;
	return (
		<section className="flex min-h-0 min-w-0 flex-1 flex-col">
			<header className="flex items-center gap-2 border-b px-4 py-2 text-sm">
				<Back />
				<h1 className="min-w-0 truncate font-medium">{titleOf(thread)}</h1>
				{thread.channel && (
					<span className="ms-auto shrink-0 text-xs text-muted-foreground">{say().chat.also(thread.channel)}</span>
				)}
			</header>
			<div className="min-h-0 flex-1">
				<Chat
					key={id}
					thread={id}
					entries={answeredEntries(answered)}
					last={approvals.map((a) => ({ key: a.id, node: <ApprovalCard approval={a} /> }))}
				/>
			</div>
		</section>
	);
}
