import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockContent, CodeBlockLine } from "@/components/ui/code-block";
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
						<CodeBlockLine
							key={i}
							variant={variant}
							className={line.startsWith(FILE) ? "font-semibold" : variant === "added" ? "bg-primary/10" : undefined}
						>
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
		<Button variant="outline" size="sm" onClick={() => setOpen(true)} disabled={open && !isError}>
			<ChevronDownIcon />
			{isError ? words.notLoaded : open ? words.loading : words.showAll}
		</Button>
	);
}

/** Shows all of what will happen before it can be allowed. */
export function ApprovalCard({ approval: a, link }: { approval: ApprovalInfo; link?: boolean }) {
	const words = say().approvals;
	const decide = useDecide();
	const [title, ...rest] = a.preview.split("\n");
	const start = a.tool === "box__push_code" ? rest.findIndex((line) => line.startsWith(FILE)) : -1;
	const details = (start < 0 ? rest : rest.slice(0, start)).join("\n");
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
			{details && <p className="outside max-h-[60vh] overflow-y-auto text-muted-foreground">{details}</p>}
			{start >= 0 && <Diff text={rest.slice(start).join("\n")} />}
			{a.longDiff && <LongDiff approval={a.id} />}
			<footer className="flex flex-wrap items-center gap-2">
				<Button onClick={() => answer(true)} disabled={decide.isPending}>
					{a.kind === "confirm" ? words.agree : words.approve}
				</Button>
				<Button variant="outline" onClick={() => answer(false)} disabled={decide.isPending}>
					{words.deny}
				</Button>
				<span className="ms-auto text-xs text-muted-foreground">
					{when(a.at)}
					{link && (
						<>
							{" · "}
							<Link className="underline underline-offset-3" to={`/chat/${a.thread}`}>
								{words.open}
							</Link>
						</>
					)}
				</span>
			</footer>
		</article>
	);
}
