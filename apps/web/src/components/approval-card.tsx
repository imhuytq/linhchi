import { CheckIcon, ChevronDownIcon, HourglassIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import type { Entry } from "@/components/chat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockContent, CodeBlockLine } from "@/components/ui/code-block";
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
import { ApiError } from "@/lib/api";
import { type ApprovalInfo, useDecide, useDiff } from "@/lib/data";
import { when } from "@/lib/text";

const FILE = "── ";

/** Lines of a change; the first character says what happened to each. */
function Diff({ text }: { text: string }) {
	return (
		<CodeBlock size="sm">
			<CodeBlockContent className="max-h-[60vh]">
				{text.split("\n").map((line, i) => {
					const variant = line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "default";
					return (
						<CodeBlockLine key={i} variant={variant} className={line.startsWith(FILE) ? "font-semibold" : undefined}>
							{variant === "default" ? line : ` ${line.slice(1)}`}
						</CodeBlockLine>
					);
				})}
			</CodeBlockContent>
		</CodeBlock>
	);
}

function LongDiff({ approval }: { approval: string }) {
	const words = say().approvals;
	const [open, setOpen] = useState(false);
	const { data, isError } = useDiff(approval, open);
	if (data) return <Diff text={data} />;
	return (
		<Button variant="outline" size="sm" onPress={() => setOpen(true)} isDisabled={open && !isError}>
			<ChevronDownIcon />
			{isError ? words.notLoaded : open ? words.loading : words.showAll}
		</Button>
	);
}

/** What it is about, and below that all of it. */
function partsOf(a: ApprovalInfo) {
	const [title, ...rest] = a.preview.split("\n");
	const start = a.tool === "box__push_code" ? rest.findIndex((line) => line.startsWith(FILE)) : -1;
	const details = (start < 0 ? rest : rest.slice(0, start)).join("\n");
	const node = (
		<>
			{details && <p className="outside max-h-[60vh] overflow-y-auto text-muted-foreground">{details}</p>}
			{start >= 0 && <Diff text={rest.slice(start).join("\n")} />}
			{a.longDiff && <LongDiff approval={a.id} />}
		</>
	);
	return { title, node };
}

const ICONS = {
	pending: HourglassIcon,
	doing: HourglassIcon,
	done: CheckIcon,
	failed: TriangleAlertIcon,
	denied: XIcon,
	cancelled: XIcon,
};
/** One line about what became of it, which opens to what the owner saw then. */
function Answered({ approval: a, from }: { approval: ApprovalInfo; from?: ReactNode }) {
	const { title, node } = partsOf(a);
	const Icon = ICONS[a.state];
	return (
		<Trace>
			<TraceCollapsible>
				<TraceCollapsibleTrigger>
					<TraceLine>
						<TraceIcon>
							<Icon />
						</TraceIcon>
						<TraceTitle className="outside text-start">
							{say().approvals.states[a.state]}: {title}
						</TraceTitle>
					</TraceLine>
				</TraceCollapsibleTrigger>
				<TraceCollapsibleContent>
					<div className="flex flex-col gap-2 ps-6 text-xs">
						{node}
						<p className="text-muted-foreground">
							{when(a.answeredAt ?? a.at)}
							{from && <> · {from}</>}
						</p>
					</div>
				</TraceCollapsibleContent>
			</TraceCollapsible>
		</Trace>
	);
}

/** Where each stood in the conversation. `from`: which one asked, when it is another. */
export const answeredEntries = (answered: ApprovalInfo[], from?: (a: ApprovalInfo) => ReactNode): Entry[] =>
	answered.map((a) => ({ key: a.id, at: a.at, node: <Answered approval={a} from={from?.(a)} />, past: true }));

/** Shows all of what will happen before it can be allowed. `from`: which conversation asks, when it is another one. */
export function ApprovalCard({ approval: a, from }: { approval: ApprovalInfo; from?: ReactNode }) {
	const words = say().approvals;
	const decide = useDecide();
	const { title, node } = partsOf(a);
	const answer = (approve: boolean) =>
		decide.mutate(
			{ id: a.id, approve },
			{
				onSuccess: () => toast.success(approve ? words.doing : words.notDoing),
				onError: (error) =>
					toast.error(error instanceof ApiError && error.status === 409 ? words.handled : words.notSent),
			},
		);
	return (
		<article className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 text-sm">
			<header className="flex items-start justify-between gap-3">
				<h3 className="outside font-medium">{title}</h3>
				<Badge variant="outline">{words.waiting}</Badge>
			</header>
			{node}
			<footer className="flex flex-wrap items-center gap-2">
				<Button onPress={() => answer(true)} isDisabled={decide.isPending}>
					{a.kind === "confirm" ? words.agree : words.approve}
				</Button>
				<Button variant="outline" onPress={() => answer(false)} isDisabled={decide.isPending}>
					{words.deny}
				</Button>
				<span className="ms-auto text-xs text-muted-foreground">
					{when(a.at)}
					{from && <> · {from}</>}
				</span>
			</footer>
		</article>
	);
}
