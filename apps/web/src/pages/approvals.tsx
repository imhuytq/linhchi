import { ApprovalCard } from "@/components/approval-card";
import { Page, Problem, Quiet } from "@/components/page";
import { say } from "@/i18n/say";
import { useApprovals } from "@/lib/data";

export function Approvals() {
	const { data, isError, refetch } = useApprovals();
	return (
		<Page title={say().nav.approvals} note={say().approvals.note}>
			{isError && <Problem retry={refetch} />}
			{data?.map((a) => (
				<ApprovalCard key={a.id} approval={a} link />
			))}
			{data?.length === 0 && <Quiet>{say().approvals.empty}</Quiet>}
		</Page>
	);
}
