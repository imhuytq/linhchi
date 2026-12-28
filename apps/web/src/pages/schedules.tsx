import { PlusIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Choices, Field, Pick, RemoveButton, useSave } from "@/components/form";
import { Page, Problem, Quiet } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field as FieldBox, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { say } from "@/i18n/say";
import { type Repeat, readCron, sayCron, WEEK, writeCron } from "@/lib/cron";
import { type ScheduleInfo, type ScheduleInput, useSchedules, useTopics } from "@/lib/data";
import { clockPlace, fullTime, inputTime, toolLabel, when } from "@/lib/text";

function ScheduleForm({ schedule: s, onClose }: { schedule?: ScheduleInfo; onClose: () => void }) {
	const { save, busy } = useSave();
	const words = say().schedules;
	const [title, setTitle] = useState(s?.title ?? "");
	const [kind, setKind] = useState<"remind" | "do">(s?.kind === "do" ? "do" : "remind");
	const [text, setText] = useState(s?.text ?? "");
	const [until, setUntil] = useState(s?.until ?? "");
	const [withRequests, setWithRequests] = useState(s?.withRequests ?? false);
	const [once, setOnce] = useState(s?.onceAt ? inputTime(s.onceAt) : "");
	const [repeat, setRepeat] = useState<Repeat | undefined>(s?.onceAt ? undefined : readCron(s?.cron ?? "0 8 * * *"));
	const [topic, setTopic] = useState(s?.topic ?? null);
	const channels = (useTopics().data?.topics ?? []).filter((t) => !t.closed || t.id === topic);
	const watching = s?.kind === "watch";
	const change = (part: Partial<Repeat>) => setRepeat((r) => ({ ...(r ?? readCron("0 8 * * *")), ...part }));
	const complete = title.trim() && text.trim() && (repeat ? repeat.every !== "week" || repeat.days.length > 0 : once);
	const submit = (event: FormEvent) => {
		event.preventDefault();
		const input: ScheduleInput = {
			title,
			text,
			with_requests: withRequests,
			topic,
			...(watching ? { until } : { kind }),
			...(repeat ? { cron: writeCron(repeat) } : { at: once }),
		};
		save(s ? `/schedules/${s.id}` : "/schedules", input, onClose, s ? say().saved : words.added);
	};
	return (
		<form onSubmit={submit} className="flex flex-col gap-4 rounded-xl border bg-card p-4 text-sm">
			<Field label={words.name}>
				{(id) => <Input id={id} value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />}
			</Field>
			{!watching && (
				<Pick
					label={words.kind}
					hint={kind === "remind" ? words.remindHint : words.doHint}
					value={kind}
					all={[
						{ value: "remind", label: words.remindMe },
						{ value: "do", label: words.doIt },
					]}
					onChange={setKind}
				/>
			)}
			<Field label={watching ? words.watchWhat : kind === "remind" ? words.reminder : words.task}>
				{(id) => <Textarea id={id} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} />}
			</Field>
			{watching && (
				<Field label={words.until} hint={words.untilHint}>
					{(id) => <Input id={id} value={until} maxLength={300} onChange={(e) => setUntil(e.target.value)} />}
				</Field>
			)}
			<div className="grid items-end gap-3 sm:grid-cols-2">
				<Pick
					label={words.when}
					value={repeat?.every ?? "once"}
					all={[
						...(watching ? [] : [{ value: "once" as const, label: words.once }]),
						{ value: "day", label: words.daily },
						{ value: "workday", label: words.workdays },
						{ value: "week", label: words.weekly },
						{ value: "custom", label: words.custom },
					]}
					onChange={(every) => (every === "once" ? setRepeat(undefined) : change({ every }))}
				/>
				{!repeat ? (
					<Field label={words.at(clockPlace())}>
						{(id) => <Input id={id} type="datetime-local" value={once} onChange={(e) => setOnce(e.target.value)} />}
					</Field>
				) : repeat.every === "custom" ? (
					<Field label={words.cron}>
						{(id) => (
							<Input
								id={id}
								className="font-mono"
								value={repeat.cron}
								onChange={(e) => change({ cron: e.target.value })}
							/>
						)}
					</Field>
				) : (
					<Field label={words.at(clockPlace())}>
						{(id) => (
							<Input
								id={id}
								type="time"
								required
								value={repeat.time}
								onChange={(e) => change({ time: e.target.value })}
							/>
						)}
					</Field>
				)}
			</div>
			{repeat?.every === "week" && (
				<Choices
					label={words.daysOfWeek}
					all={WEEK.map((d) => ({ value: d, label: say().weekdays[d]! }))}
					chosen={repeat.days}
					onChange={(days) => change({ days })}
				/>
			)}
			{(channels.length > 0 || topic !== null) && (
				<Pick
					label={words.goesTo}
					value={String(topic ?? "main")}
					all={[
						{ value: "main", label: say().channels.everything },
						...channels.map((t) => ({ value: String(t.id), label: t.closed ? words.closed(t.title) : t.title })),
					]}
					onChange={(id) => setTopic(id === "main" ? null : Number(id))}
				/>
			)}
			{!watching && (
				<FieldBox orientation="horizontal">
					<Switch id="with-requests" isSelected={withRequests} onChange={setWithRequests} />
					<FieldLabel htmlFor="with-requests">{words.withRequests}</FieldLabel>
				</FieldBox>
			)}
			<div className="flex gap-2">
				<Button type="submit" isDisabled={busy || !complete}>
					{s ? say().save : words.add}
				</Button>
				<Button type="button" variant="ghost" onPress={onClose}>
					{say().cancel}
				</Button>
			</div>
		</form>
	);
}

function ScheduleRow({ schedule: s, onEdit }: { schedule: ScheduleInfo; onEdit: () => void }) {
	const { save, busy } = useSave();
	const words = say().schedules;
	const path = `/schedules/${s.id}`;
	const channel = useTopics().data?.topics.find((t) => t.id === s.topic && !t.closed);
	return (
		<article className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4 text-sm">
			<header className="flex items-start gap-3">
				<div className="min-w-0 flex-1">
					<h3 className="outside font-medium">{s.title}</h3>
					<p className="text-xs text-muted-foreground">
						{s.cron ? sayCron(s.cron) : s.onceAt ? words.onceAt(fullTime(s.onceAt)) : ""}
						{!s.paused && s.cron && s.nextAt && words.next(fullTime(s.nextAt))}
						{channel && words.into(channel.title)}
					</p>
				</div>
				<Badge variant="secondary">{words.kinds[s.kind]}</Badge>
				<Switch
					aria-label={words.turnOn(s.title)}
					isSelected={!s.paused}
					isDisabled={busy}
					onChange={(on) => save(`${path}/${on ? "resume" : "pause"}`)}
				/>
			</header>
			<p className="outside line-clamp-3 text-muted-foreground">{s.text}</p>
			{s.tool && (
				<p className="outside text-xs text-muted-foreground">
					{words.looksWith(toolLabel(s.tool))}
					{s.until && words.stopsWhen(s.until)}
				</p>
			)}
			{s.failingSince && <p className="text-xs text-destructive">{words.failing(when(s.failingSince), s.paused)}</p>}
			{!s.paused && s.perDay > 24 && <p className="text-xs text-destructive">{words.often(s.perDay)}</p>}
			<footer className="flex flex-wrap gap-2">
				<Button size="sm" variant="outline" onPress={onEdit}>
					{say().edit}
				</Button>
				<Button
					size="sm"
					variant="outline"
					isDisabled={busy || s.soon}
					onPress={() => save(`${path}/run`, {}, undefined, words.willRun(channel?.title ?? say().channels.everything))}
				>
					{s.soon ? words.soon : words.run}
				</Button>
				<RemoveButton disabled={busy} onRemove={() => save(`${path}/remove`, {}, undefined, words.removed)} />
			</footer>
		</article>
	);
}

export function SchedulesPage() {
	const { data, isError, refetch } = useSchedules();
	const words = say().schedules;
	const [editing, setEditing] = useState<number | "new">();
	const close = () => setEditing(undefined);
	const list = data?.schedules ?? [];
	return (
		<Page title={say().nav.schedules} note={words.note}>
			{editing === "new" ? (
				<ScheduleForm onClose={close} />
			) : (
				<Button variant="outline" className="self-start" onPress={() => setEditing("new")}>
					<PlusIcon /> {words.add}
				</Button>
			)}
			{isError && <Problem retry={refetch} />}
			{list.map((s) =>
				editing === s.id ? (
					<ScheduleForm key={s.id} schedule={s} onClose={close} />
				) : (
					<ScheduleRow key={s.id} schedule={s} onEdit={() => setEditing(s.id)} />
				),
			)}
			{data && list.length === 0 && <Quiet>{words.empty}</Quiet>}
		</Page>
	);
}
