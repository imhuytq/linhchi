import { ArrowLeftIcon, MessageSquareIcon } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { Page, Problem, Quiet } from "@/components/page";
import { RequestCard } from "@/components/request-card";
import { TopicChat } from "@/components/topic-chat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { say } from "@/i18n/say";
import { type TopicInfo, useDesk, useTopic } from "@/lib/data";
import { when } from "@/lib/text";

const Row = ({ topic: t }: { topic: TopicInfo }) => (
	<li>
		<Link to={`/work/${t.id}`} className="flex items-center gap-3 px-2 py-3 hover:bg-muted/60">
			<span className="min-w-0 flex-1">
				<span className="block truncate font-medium">{t.title}</span>
				{t.about && <span className="block truncate text-muted-foreground">{t.about}</span>}
			</span>
			{t.open > 0 && <Badge>{t.open}</Badge>}
			<span className="text-xs text-muted-foreground">{when(t.activeAt)}</span>
		</Link>
	</li>
);

export function Work() {
	const { data, isError, refetch } = useDesk();
	const topics = data?.topics ?? [];
	const group = (title: string, list: TopicInfo[]) =>
		list.length > 0 && (
			<section>
				<h2 className="pb-1 text-sm font-medium text-muted-foreground">{title}</h2>
				<ul className="divide-y border-y text-sm">
					{list.map((t) => (
						<Row key={t.id} topic={t} />
					))}
				</ul>
			</section>
		);
	return (
		<Page title={say().nav.work}>
			{isError && <Problem retry={refetch} />}
			{group(
				say().work.quick,
				topics.filter((t) => t.fixed),
			)}
			{group(
				say().work.going,
				topics.filter((t) => !t.fixed),
			)}
			{data && topics.length === 0 && <Quiet>{say().work.empty}</Quiet>}
		</Page>
	);
}

export function Topic() {
	const id = Number(useParams().id);
	const { data, isError, refetch } = useTopic(id);
	const requests = useDesk().data?.requests.filter((r) => r.topic === id) ?? [];
	const [chat, setChat] = useState(() => matchMedia("(min-width: 64rem)").matches);
	return (
		<div className="flex h-full min-h-0 w-full">
			<Page title={data?.topic.title ?? ""} {...(data?.topic.about ? { note: data.topic.about } : {})}>
				<div className="flex gap-2">
					<Button size="sm" variant="ghost" nativeButton={false} render={<Link to="/work" />}>
						<ArrowLeftIcon /> {say().nav.work}
					</Button>
					{data?.thread && !chat && (
						<Button size="sm" variant="outline" onClick={() => setChat(true)}>
							<MessageSquareIcon /> {say().work.talk}
						</Button>
					)}
				</div>
				{isError && <Problem retry={refetch} />}
				{requests.map((r) => (
					<RequestCard key={r.id} request={r} />
				))}
				{data && requests.length === 0 && <Quiet>{say().work.nothing}</Quiet>}
				{data && data.recent.length > 0 && (
					<section className="pt-4 text-sm">
						<h2 className="pb-1 font-medium text-muted-foreground">{say().work.closed}</h2>
						<ul className="divide-y border-y">
							{data.recent.map((r) => (
								<li key={r.id} className="py-2">
									<p className="outside">{r.summary}</p>
									<p className="outside text-xs text-muted-foreground">
										{r.from} · {when(r.at)} · {r.outcome}
									</p>
								</li>
							))}
						</ul>
					</section>
				)}
			</Page>
			{data?.thread && chat && <TopicChat topic={id} onClose={() => setChat(false)} />}
		</div>
	);
}
