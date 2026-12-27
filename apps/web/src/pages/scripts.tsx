import { type FormEvent, useState } from "react";
import { useNavigate } from "react-router";
import { Field, RemoveButton, useSave } from "@/components/form";
import { Code } from "@/components/markdown";
import { Page, Problem, Quiet } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { say } from "@/i18n/say";
import { type ScriptInfo, useScript, useScripts, useSkills } from "@/lib/data";
import { when } from "@/lib/text";

function ScriptForm({ script, code: old, onClose }: { script: ScriptInfo; code: string; onClose: () => void }) {
	const { save, busy } = useSave();
	const [about, setAbout] = useState(script.about);
	const [code, setCode] = useState(old);
	const submit = (event: FormEvent) => {
		event.preventDefault();
		save(`/scripts/${script.name}`, { about, code }, onClose, say().saved);
	};
	return (
		<form onSubmit={submit} className="flex flex-col gap-3">
			<Field label={say().scripts.about}>
				{(id) => <Input id={id} value={about} maxLength={300} onChange={(e) => setAbout(e.target.value)} />}
			</Field>
			<Field label={say().scripts.text} hint={say().scripts.hint}>
				{(id) => (
					<Textarea
						id={id}
						className="max-h-[60vh] font-mono text-xs md:text-xs"
						spellCheck={false}
						value={code}
						maxLength={50_000}
						onChange={(e) => setCode(e.target.value)}
					/>
				)}
			</Field>
			<div className="flex gap-2">
				<Button type="submit" disabled={busy || !about.trim() || !code.trim()}>
					{say().save}
				</Button>
				<Button type="button" variant="ghost" onClick={onClose}>
					{say().cancel}
				</Button>
			</div>
		</form>
	);
}

function Opened({ script }: { script: ScriptInfo }) {
	const { data, isError, refetch } = useScript(script.name);
	const { save, busy } = useSave();
	const [editing, setEditing] = useState(false);
	const navigate = useNavigate();
	if (isError) return <Problem retry={refetch} />;
	if (!data) return <Skeleton className="h-24" />;
	if (editing) return <ScriptForm script={script} code={data.code} onClose={() => setEditing(false)} />;
	return (
		<>
			<Code code={data.code} language={script.language} />
			<div className="flex flex-wrap gap-2">
				<Button
					size="sm"
					variant="outline"
					onClick={() => navigate("/chat/new", { state: { draft: say().scripts.please(script.name) } })}
				>
					{say().scripts.ask}
				</Button>
				<Button size="sm" variant="outline" onClick={() => setEditing(true)}>
					{say().edit}
				</Button>
				<RemoveButton
					disabled={busy}
					onRemove={() => save(`/scripts/${script.name}/remove`, {}, undefined, say().scripts.removed)}
				/>
			</div>
		</>
	);
}

function SkillList() {
	const { data, isError, refetch } = useSkills();
	if (isError) return <Problem retry={refetch} />;
	if (!data) return null;
	return (
		<section className="mt-6 flex min-w-0 flex-col gap-3">
			<h2 className="font-medium">{say().skills.title}</h2>
			<p className="text-sm text-muted-foreground">
				{say().skills.note} <code className="outside font-mono text-xs">{data.folder}</code>
			</p>
			{data.skills.map((s) => (
				<article key={s.name} className="min-w-0 rounded-xl border bg-card p-4 text-sm">
					<span className="outside block font-mono font-medium">{s.name}</span>
					<span className="outside block text-muted-foreground">{s.description}</span>
				</article>
			))}
			{data.wrong.map((s) => (
				<article key={s.name} className="min-w-0 rounded-xl border bg-card p-4 text-sm">
					<span className="flex items-start gap-3">
						<span className="outside min-w-0 flex-1 font-mono font-medium">{s.name}</span>
						<Badge variant="destructive">{say().skills.wrong}</Badge>
					</span>
					<span className="block text-muted-foreground">{s.why}</span>
				</article>
			))}
			{data.skills.length + data.wrong.length === 0 && <Quiet>{say().skills.empty}</Quiet>}
		</section>
	);
}

export function ScriptsPage() {
	const { data, isError, refetch } = useScripts();
	const [open, setOpen] = useState<string>();
	return (
		<Page title={say().nav.scripts} note={say().scripts.note}>
			{isError && <Problem retry={refetch} />}
			{data?.scripts.map((s) => (
				<article key={s.name} className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 text-sm">
					<button
						type="button"
						className="flex cursor-pointer items-start gap-3 text-start"
						aria-expanded={open === s.name}
						onClick={() => setOpen(open === s.name ? undefined : s.name)}
					>
						<span className="min-w-0 flex-1">
							<span className="outside block font-mono font-medium">{s.name}</span>
							<span className="outside block text-muted-foreground">{s.about}</span>
						</span>
						<Badge variant="secondary">{s.language}</Badge>
						<span className="text-xs text-muted-foreground">{when(s.at)}</span>
					</button>
					{open === s.name && <Opened script={s} />}
				</article>
			))}
			{data?.scripts.length === 0 && <Quiet>{say().scripts.empty}</Quiet>}
			<SkillList />
		</Page>
	);
}
