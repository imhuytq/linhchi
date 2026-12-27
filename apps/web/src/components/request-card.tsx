import { ExternalLinkIcon, FlameIcon, MessageSquareIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { say } from "@/i18n/say";
import { type DraftInfo, type RequestInfo, useChoices, usePress, useSendDraft } from "@/lib/data";
import { ago, plain } from "@/lib/text";
import { cn } from "@/lib/utils";

const tell = (said: string) => said && toast(said);
const failed = () => toast.error(say().failed);

function Draft({ draft }: { draft: DraftInfo }) {
	const words = say().request;
	const [text, setText] = useState(draft.text);
	const send = useSendDraft();
	const press = usePress();
	const busy = send.isPending || press.isPending;
	// The answer may have been lost on its way back, so nothing is claimed about the message itself.
	const lost = () => toast.error(words.lost);
	return (
		<div className="flex flex-col gap-2 rounded-lg bg-muted/60 p-3">
			{draft.intro && <p className="outside">{draft.intro}</p>}
			<Textarea
				aria-label={words.draft}
				className="bg-background"
				value={text}
				maxLength={4000}
				onChange={(event) => setText(event.target.value)}
			/>
			<div className="flex gap-2">
				<Button
					size="sm"
					disabled={busy || !text.trim()}
					onClick={() => send.mutate({ id: draft.id, text }, { onSuccess: tell, onError: lost })}
				>
					{words.send}
				</Button>
				<Button
					size="sm"
					variant="ghost"
					disabled={busy}
					onClick={() => press.mutate(`draft:drop:${draft.id}`, { onSuccess: tell, onError: failed })}
				>
					{words.dontSend}
				</Button>
			</div>
		</div>
	);
}

export function RequestCard({
	request: r,
	selected,
	onSelect,
}: {
	request: RequestInfo;
	selected?: boolean;
	onSelect?: () => void;
}) {
	const words = say().request;
	const press = usePress();
	const [moving, setMoving] = useState(false);
	const choices = useChoices(r.id, moving);
	const run = (data: string) =>
		press.mutate(data, { onSuccess: tell, onError: failed, onSettled: () => setMoving(false) });
	const waiting = [
		...r.reviewing.map((ref) => words.reviewing(ref.split("#")[1]!)),
		...(r.waitsOn === "them" ? [words.waitsOn(r.from)] : []),
	];
	const buttons = moving ? (choices.data ?? []) : r.buttons;
	return (
		<article
			className={cn("flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 text-sm", selected && "border-ring")}
		>
			<header className="flex flex-col gap-1">
				<div className="flex items-center gap-2 text-xs text-muted-foreground">
					<Badge variant="secondary">{words.kinds[r.kind]}</Badge>
					{r.urgent && (
						<Badge variant="destructive">
							<FlameIcon /> {words.urgent}
						</Badge>
					)}
					<span className="ms-auto">
						R{r.id} · {ago(r.at)}
					</span>
				</div>
				<h3 className="outside font-medium">
					{onSelect ? (
						<button type="button" className="cursor-pointer text-start hover:underline" onClick={onSelect}>
							{r.summary}
						</button>
					) : (
						r.summary
					)}
				</h3>
				<p className="outside text-xs text-muted-foreground">
					{r.from} · {r.place}
				</p>
			</header>
			{r.excerpt && <blockquote className="outside border-s-2 ps-3 text-muted-foreground">{r.excerpt}</blockquote>}
			{r.detail && <p className="outside">{r.detail}</p>}
			{r.unclear ? (
				<p className="outside">{words.unclear(r.from)}</p>
			) : (
				<>
					{r.basis && <p className="outside text-xs text-muted-foreground">{words.basis(r.basis)}</p>}
					{r.ask && <p className="outside">{r.ask}</p>}
				</>
			)}
			{waiting.map((line) => (
				<p key={line} className="text-xs text-muted-foreground">
					{line}
				</p>
			))}
			{r.links.length > 0 && (
				<div className="flex flex-wrap gap-x-4 gap-y-1">
					{r.links.map((link) => (
						<a
							key={link.url}
							href={link.url}
							target="_blank"
							rel="noopener noreferrer"
							className="inline-flex items-center gap-1 underline underline-offset-3"
						>
							{link.label}
							<ExternalLinkIcon className="size-3.5" aria-hidden />
						</a>
					))}
				</div>
			)}
			{r.drafts.map((draft) => (
				<Draft key={draft.id} draft={draft} />
			))}
			<footer className="flex flex-wrap gap-2">
				{(moving || r.topic === null) && <p className="w-full">{words.whichTopic}</p>}
				{buttons.map((b) => (
					<Button
						key={b.data}
						size="sm"
						variant="outline"
						className="max-w-full"
						disabled={press.isPending}
						onClick={() => run(b.data)}
					>
						<span className="truncate">
							{/* The label is word for word what goes on the pull request. */}
							{/^item:(bots|again):/.test(b.data) ? words.comment(plain(b.label)) : plain(b.label)}
						</span>
					</Button>
				))}
				{r.topic !== null && (
					<Button size="sm" variant="ghost" disabled={press.isPending} onClick={() => setMoving(!moving)}>
						{moving ? words.back : words.move}
					</Button>
				)}
				{onSelect && !moving && (
					<Button size="sm" variant="ghost" className="ms-auto" onClick={onSelect}>
						<MessageSquareIcon /> {words.ask}
					</Button>
				)}
			</footer>
		</article>
	);
}
