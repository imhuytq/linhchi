import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import { Link, NavLink, useLocation, useNavigate, useParams } from "react-router";
import { Chat } from "@/components/chat";
import { Problem } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { say } from "@/i18n/say";
import { type ThreadInfo, useThreads } from "@/lib/data";
import { aboutRequest, when } from "@/lib/text";
import { cn } from "@/lib/utils";

export function Chats() {
	const words = say().chat;
	const { id } = useParams();
	const fresh = id === "new";
	const navigate = useNavigate();
	const draft = (useLocation().state as { draft?: string } | null)?.draft;
	const { data, isError, refetch } = useThreads();
	const titleOf = (t: ThreadInfo) =>
		t.id === data?.notices ? words.main : aboutRequest(t.title ?? "").text || words.untitled;
	const current = data?.threads.find((t) => t.id === id);
	return (
		<div className="flex h-full min-h-0 w-full">
			<nav
				aria-label={words.list}
				className={cn("flex w-full flex-col overflow-y-auto border-e p-2 md:w-64", id && "hidden md:flex")}
			>
				<Button variant="outline" className="mb-2" nativeButton={false} render={<Link to="/chat/new" />}>
					<PlusIcon /> {words.fresh}
				</Button>
				{isError && <Problem retry={refetch} />}
				{data?.threads
					.filter((t) => t.lastAt || t.id === id)
					.map((t) => (
						<NavLink
							key={t.id}
							to={`/chat/${t.id}`}
							className={({ isActive }) =>
								cn("flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted/60", isActive && "bg-muted")
							}
						>
							<span className="min-w-0 flex-1">
								<span className="block truncate">{titleOf(t)}</span>
								<span className="block text-xs text-muted-foreground">
									{t.lastAt && when(t.lastAt)}
									{t.channel && ` · ${t.channel}`}
								</span>
							</span>
							{t.pending > 0 && <Badge>{t.pending}</Badge>}
						</NavLink>
					))}
			</nav>
			<section className={cn("min-w-0 flex-1 flex-col", id ? "flex" : "hidden md:flex")}>
				{id && (
					<header className="flex items-center gap-2 border-b px-4 py-2 text-sm">
						<Button
							size="icon-sm"
							variant="ghost"
							className="md:hidden"
							aria-label={words.list}
							nativeButton={false}
							render={<Link to="/chat" />}
						>
							<ArrowLeftIcon />
						</Button>
						<h1 className="min-w-0 truncate font-medium">{fresh ? words.fresh : current ? titleOf(current) : ""}</h1>
						{current?.channel && (
							<span className="ms-auto shrink-0 text-xs text-muted-foreground">{words.also(current.channel)}</span>
						)}
					</header>
				)}
				<div className="min-h-0 flex-1">
					<Chat
						thread={!id || fresh ? null : id}
						draft={fresh ? draft : undefined}
						onSent={(thread) => thread !== id && navigate(`/chat/${thread}`, { replace: fresh })}
					/>
				</div>
			</section>
		</div>
	);
}
