import { useSearchParams } from "react-router";
import { ApprovalCard } from "@/components/approval-card";
import { Page, Problem, Quiet } from "@/components/page";
import { RequestCard } from "@/components/request-card";
import { TopicChat } from "@/components/topic-chat";
import { say } from "@/i18n/say";
import { useApprovals, useDesk } from "@/lib/data";

/** Everything that waits for the owner: what to allow first, then requests, the urgent ones first. */
export function Today() {
	const words = say().today;
	const desk = useDesk();
	const approvals = useApprovals();
	const [params, setParams] = useSearchParams();
	const requests = desk.data?.requests ?? [];
	const mine = requests
		.filter((r) => r.waitsOn === "owner" || r.drafts.length > 0)
		.sort((a, b) => Number(b.urgent) - Number(a.urgent));
	const theirs = requests.filter((r) => !mine.includes(r));
	const selected = requests.find((r) => r.id === Number(params.get("request")));
	const count = mine.length + (approvals.data?.length ?? 0);
	const card = (r: (typeof requests)[number]) => (
		<RequestCard
			key={r.id}
			request={r}
			selected={r === selected}
			{...(r.topic === null ? {} : { onSelect: () => setParams({ request: String(r.id) }) })}
		/>
	);
	const loading = desk.isPending || approvals.isPending;
	return (
		<div className="flex h-full min-h-0 w-full">
			<Page title={say().nav.today} note={loading ? "" : count > 0 ? words.waiting(count) : words.nothing}>
				{(desk.isError || approvals.isError) && (
					<Problem retry={() => Promise.all([desk.refetch(), approvals.refetch()])} />
				)}
				{approvals.data?.map((a) => (
					<ApprovalCard key={a.id} approval={a} link />
				))}
				{mine.map(card)}
				{theirs.length > 0 && <h2 className="pt-4 text-sm font-medium">{words.others}</h2>}
				{theirs.map(card)}
				{desk.data && !desk.data.on && <Quiet>{words.noInbox}</Quiet>}
			</Page>
			{selected?.topic && <TopicChat topic={selected.topic} request={selected.id} onClose={() => setParams({})} />}
		</div>
	);
}
