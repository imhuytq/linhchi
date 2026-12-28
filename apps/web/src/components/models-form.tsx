import { type FormEvent, useState } from "react";
import { Field, Section, useSave } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { say } from "@/i18n/say";
import type { ModelOption, ModelsInfo } from "@/lib/data";

type Part = "writer" | "decider";
type Mode = ModelsInfo["mode"];

const price = ({ name, id, input, output }: ModelOption, part: Part) => {
	const words = say().models;
	const label = name || id;
	return input > 0 ? `${label} · ${part === "writer" ? words.prices(input, output) : words.price(input)}` : label;
};

/** Chooses the model for one part. The server tries it out before it takes it over. */
function ModelForm({ part, info }: { part: Part; info: ModelsInfo }) {
	const words = say().models;
	const { save, busy } = useSave();
	const options = part === "writer" ? ("writers" as const) : ("deciders" as const);
	const providers = info.providers.filter((p) => p[options].length > 0);
	const chosen = info[part] ?? { provider: providers[0]!.id, model: providers[0]![options][0]!.id };
	const [{ provider, model }, setChoice] = useState(chosen);
	const [key, setKey] = useState("");
	const [account, setAccount] = useState("");
	const [mode, setMode] = useState<Mode>(info.mode);
	const from = providers.find((p) => p.id === provider) ?? providers[0]!;
	const off = part === "decider" && mode === "off";
	const submit = (event: FormEvent) => {
		event.preventDefault();
		const body = { part, provider, model, key, account, ...(part === "decider" ? { mode } : {}) };
		save("/models", body, () => setKey(""), say().saved);
	};
	return (
		<form onSubmit={submit} className="flex flex-col gap-4 rounded-xl border bg-card p-4">
			<p className="text-muted-foreground">{part === "writer" ? words.writerNote : words.deciderNote}</p>
			<div className="grid gap-4 sm:grid-cols-2">
				{part === "decider" && (
					<div className="sm:col-span-2">
						<Field label={words.use} hint={words.modeHints[mode]}>
							{(id) => (
								<NativeSelect id={id} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
									{(["off", "try", "on"] as const).map((m) => (
										<NativeSelectOption key={m} value={m}>
											{words.modes[m]}
										</NativeSelectOption>
									))}
								</NativeSelect>
							)}
						</Field>
					</div>
				)}
				{!off && (
					<>
						<Field label={words.provider}>
							{(id) => (
								<NativeSelect
									id={id}
									value={provider}
									onChange={(e) => {
										const next = providers.find((p) => p.id === e.target.value)!;
										setChoice({ provider: next.id, model: next[options][0]!.id });
										setKey("");
										setAccount("");
									}}
								>
									{providers.map((p) => (
										<NativeSelectOption key={p.id} value={p.id}>
											{p.title}
										</NativeSelectOption>
									))}
								</NativeSelect>
							)}
						</Field>
						<Field label={words.model}>
							{(id) => (
								<NativeSelect id={id} value={model} onChange={(e) => setChoice({ provider, model: e.target.value })}>
									{from[options].map((m) => (
										<NativeSelectOption key={m.id} value={m.id}>
											{price(m, part)}
										</NativeSelectOption>
									))}
								</NativeSelect>
							)}
						</Field>
						<Field label={words.key(from.title)}>
							{(id) => (
								<Input
									id={id}
									type="password"
									autoComplete="off"
									value={key}
									required={!from.hasKey}
									placeholder={from.hasKey ? words.stored : ""}
									onChange={(e) => setKey(e.target.value)}
								/>
							)}
						</Field>
						{from.account !== null && (
							<Field label={words.account}>
								{(id) => (
									<Input
										id={id}
										autoComplete="off"
										value={account || from.account || ""}
										required
										onChange={(e) => setAccount(e.target.value)}
									/>
								)}
							</Field>
						)}
					</>
				)}
			</div>
			{part === "decider" && !off && <p className="text-xs text-muted-foreground">{words.sent(from.title)}</p>}
			<Button type="submit" className="self-start" disabled={busy}>
				{busy && !off ? words.trying : say().save}
			</Button>
		</form>
	);
}

/** How the model that decides did next to the one that writes. */
function Compared({ rows }: { rows: ModelsInfo["compared"] }) {
	const words = say().models;
	const skip = rows.find((r) => r.purpose === "requests" && r.question === "skip");
	const others = rows.filter((r) => r.compared > 0 && r.question !== "skip");
	return (
		<div className="flex flex-col gap-2 rounded-xl border bg-card p-4">
			<h3 className="font-medium">{words.sofar}</h3>
			{rows.length === 0 && <p className="text-muted-foreground">{words.nothingYet}</p>}
			{skip && <p>{words.skipped(skip.total, skip.yes, skip.compared, skip.compared - skip.right)}</p>}
			{others.length > 0 && (
				<table className="w-full">
					<thead className="text-xs text-muted-foreground">
						<tr>
							<th className="py-1 text-start font-normal">{words.question}</th>
							<th className="py-1 text-end font-normal">{words.sure}</th>
							<th className="py-1 text-end font-normal">{words.same}</th>
						</tr>
					</thead>
					<tbody className="divide-y border-y tabular-nums">
						{others.map((r) => (
							<tr key={`${r.purpose} ${r.question}`}>
								<th scope="row" className="py-1.5 text-start font-normal">
									{words.questions[r.question] ?? r.question}
								</th>
								<td className="py-1.5 text-end">
									{r.compared}/{r.total}
								</td>
								<td className="py-1.5 text-end">{Math.round((r.right / r.compared) * 100)}%</td>
							</tr>
						))}
					</tbody>
				</table>
			)}
		</div>
	);
}

export function ModelsForm({ info }: { info: ModelsInfo }) {
	const words = say().models;
	return (
		<>
			<Section title={words.writer}>
				<ModelForm part="writer" info={info} />
			</Section>
			<Section title={words.decider}>
				<ModelForm part="decider" info={info} />
				{info.decider && (info.mode !== "off" || info.compared.length > 0) && <Compared rows={info.compared} />}
			</Section>
		</>
	);
}
