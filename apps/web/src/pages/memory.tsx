import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { Field, RemoveButton, Section, useSave } from "@/components/form";
import { Page, Problem, Quiet } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { say } from "@/i18n/say";
import { type MemoryInfo, useMemory, usePress } from "@/lib/data";
import { when } from "@/lib/text";

type Note = MemoryInfo["notes"][number];
type Habit = MemoryInfo["habits"][number];

/** "Preference: likes tea" → its label and the rest. */
const split = (content: string) => {
	const at = content.indexOf(": ");
	return { label: content.slice(0, at), text: content.slice(at + 2) };
};

function NoteForm({ note, memory, onClose }: { note?: Note; memory: MemoryInfo; onClose: () => void }) {
	const { save, busy } = useSave();
	const words = say().memory;
	const old = note && split(note.content);
	const [label, setLabel] = useState(old?.label ?? memory.labels.personal[0]!);
	const [text, setText] = useState(old?.text ?? "");
	const content = `${label}: ${text.replace(/\s+/g, " ").trim()}`;
	const left = memory.maxLength - content.length;
	const submit = (event: FormEvent) => {
		event.preventDefault();
		save("/notes", { content, ...(note ? { replaces: note.id } : {}) }, onClose, words.noted);
	};
	return (
		<form onSubmit={submit} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
			<Field label={words.kind}>
				{(id) => (
					<NativeSelect id={id} value={label} onChange={(e) => setLabel(e.target.value)}>
						{/* Written in another language. */}
						{old && ![...memory.labels.personal, ...memory.labels.work].includes(old.label) && (
							<NativeSelectOption value={old.label}>{old.label}</NativeSelectOption>
						)}
						{(["personal", "work"] as const).map((group) => (
							<NativeSelectOptGroup key={group} label={group === "personal" ? words.personal : words.work}>
								{memory.labels[group].map((l) => (
									<NativeSelectOption key={l} value={l}>
										{l}
									</NativeSelectOption>
								))}
							</NativeSelectOptGroup>
						))}
					</NativeSelect>
				)}
			</Field>
			<Field label={words.text} hint={left < 0 ? words.tooLong(-left) : words.hint}>
				{(id) => <Textarea id={id} value={text} aria-invalid={left < 0} onChange={(e) => setText(e.target.value)} />}
			</Field>
			<div className="flex gap-2">
				<Button type="submit" disabled={busy || !text.trim() || left < 0}>
					{say().save}
				</Button>
				<Button type="button" variant="ghost" onClick={onClose}>
					{say().cancel}
				</Button>
			</div>
		</form>
	);
}

function HabitForm({ habit, onClose }: { habit?: Habit; onClose: () => void }) {
	const { save, busy } = useSave();
	const words = say().memory;
	const [subject, setSubject] = useState(habit?.subject ?? "");
	const [rule, setRule] = useState(habit?.rule ?? "");
	const submit = (event: FormEvent) => {
		event.preventDefault();
		save(habit ? `/habits/${habit.id}` : "/habits", { subject, rule }, onClose, words.willDo);
	};
	return (
		<form onSubmit={submit} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
			<Field label={words.subject} hint={words.subjectHint}>
				{(id) => <Input id={id} value={subject} maxLength={60} onChange={(e) => setSubject(e.target.value)} />}
			</Field>
			<Field label={words.rule}>
				{(id) => <Textarea id={id} value={rule} maxLength={300} onChange={(e) => setRule(e.target.value)} />}
			</Field>
			<div className="flex gap-2">
				<Button type="submit" disabled={busy || !rule.trim()}>
					{say().save}
				</Button>
				<Button type="button" variant="ghost" onClick={onClose}>
					{say().cancel}
				</Button>
			</div>
		</form>
	);
}

function Proposal({ habit }: { habit: Habit }) {
	const press = usePress();
	const answer = (yes: boolean) =>
		press.mutate(`habit:${yes ? "yes" : "no"}:${habit.id}`, {
			onSuccess: (said) => said && toast(said),
			onError: () => toast.error(say().failed),
		});
	return (
		<article className="flex flex-col gap-2 rounded-xl border bg-card p-4">
			<p className="outside">{habit.subject ? `${habit.subject}: ${habit.rule}` : habit.rule}</p>
			<div className="flex gap-2">
				<Button size="sm" disabled={press.isPending} onClick={() => answer(true)}>
					{say().memory.yes}
				</Button>
				<Button size="sm" variant="outline" disabled={press.isPending} onClick={() => answer(false)}>
					{say().memory.no}
				</Button>
			</div>
		</article>
	);
}

export function MemoryPage() {
	const words = say().memory;
	const { data, isError, refetch } = useMemory();
	const { save, busy } = useSave();
	/** "note", "habit", or one of them with its number. */
	const [editing, setEditing] = useState<string>();
	const close = () => setEditing(undefined);
	const proposals = data?.habits.filter((h) => h.proposed) ?? [];
	const habits = data?.habits.filter((h) => !h.proposed) ?? [];
	const labels = [...new Set(data?.notes.map((n) => split(n.content).label))];
	return (
		<Page title={say().nav.memory} note={words.note}>
			{isError && <Problem retry={refetch} />}
			{proposals.length > 0 && (
				<Section title={words.guesses}>
					{proposals.map((h) => (
						<Proposal key={h.id} habit={h} />
					))}
				</Section>
			)}
			{data && (
				<Section title={words.notes}>
					{editing === "note" ? (
						<NoteForm memory={data} onClose={close} />
					) : (
						<Button variant="outline" className="self-start" onClick={() => setEditing("note")}>
							{words.addNote}
						</Button>
					)}
					{data.notes.length === 0 && <Quiet>{words.noNotes}</Quiet>}
					{labels.map((label) => (
						<div key={label}>
							<h3 className="pt-2 pb-1 text-xs text-muted-foreground">{label}</h3>
							<ul className="divide-y border-y">
								{data.notes
									.filter((n) => split(n.content).label === label)
									.map((n) =>
										editing === `note ${n.id}` ? (
											<li key={n.id} className="py-2">
												<NoteForm note={n} memory={data} onClose={close} />
											</li>
										) : (
											<li key={n.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
												<p className="outside min-w-48 flex-1">{split(n.content).text}</p>
												<span className="text-xs text-muted-foreground">{when(n.at)}</span>
												<Button size="sm" variant="ghost" onClick={() => setEditing(`note ${n.id}`)}>
													{say().edit}
												</Button>
												<RemoveButton
													disabled={busy}
													onRemove={() => save(`/notes/${n.id}/remove`, {}, undefined, words.forgotten)}
												/>
											</li>
										),
									)}
							</ul>
						</div>
					))}
				</Section>
			)}
			{data && (
				<Section title={words.habits}>
					{editing === "habit" ? (
						<HabitForm onClose={close} />
					) : (
						<Button variant="outline" className="self-start" onClick={() => setEditing("habit")}>
							{words.addHabit}
						</Button>
					)}
					{habits.length === 0 && <Quiet>{words.noHabits}</Quiet>}
					{habits.length > 0 && (
						<ul className="divide-y border-y">
							{habits.map((h) =>
								editing === `habit ${h.id}` ? (
									<li key={h.id} className="py-2">
										<HabitForm habit={h} onClose={close} />
									</li>
								) : (
									<li key={h.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
										<p className="outside min-w-48 flex-1">
											{h.subject && <span className="font-medium">{h.subject}: </span>}
											{h.rule}
										</p>
										<Button size="sm" variant="ghost" onClick={() => setEditing(`habit ${h.id}`)}>
											{say().edit}
										</Button>
										<Button
											size="sm"
											variant="ghost"
											disabled={busy}
											onClick={() => save(`/habits/${h.id}/remove`, {}, undefined, words.wontDo)}
										>
											{words.drop}
										</Button>
									</li>
								),
							)}
						</ul>
					)}
				</Section>
			)}
		</Page>
	);
}
