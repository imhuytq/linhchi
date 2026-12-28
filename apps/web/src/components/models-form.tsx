import { type FormEvent, useState } from "react";
import { Field, Find, Pick, Save, useSave } from "@/components/form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldDescription, FieldGroup } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { say } from "@/i18n/say";
import type { ModelOption, ModelsInfo } from "@/lib/data";

type Part = "writer" | "decider";
type Mode = ModelsInfo["mode"];

const price = ({ input, output }: ModelOption, part: Part) => {
	const words = say().models;
	return input > 0 ? (part === "writer" ? words.prices(input, output) : words.price(input)) : undefined;
};

/** Chooses the model for one part. The server tries it out before it takes it over. */
export function ModelForm({ part, info }: { part: Part; info: ModelsInfo }) {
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
	const chosenModel = from[options].find((m) => m.id === model);
	const off = part === "decider" && mode === "off";
	const submit = (event: FormEvent) => {
		event.preventDefault();
		const body = { part, provider, model, key, account, ...(part === "decider" ? { mode } : {}) };
		save("/models", body, () => setKey(""), say().saved);
	};
	return (
		<div className="flex flex-col gap-4">
			<Card>
				<CardHeader>
					<CardDescription>{part === "writer" ? words.writerNote : words.deciderNote}</CardDescription>
				</CardHeader>
				<CardContent>
					<form onSubmit={submit}>
						<FieldGroup>
							{part === "decider" && (
								<Pick
									label={words.use}
									hint={words.modeHints[mode]}
									value={mode}
									all={(["off", "try", "on"] as const).map((m) => ({ value: m, label: words.modes[m] }))}
									onChange={setMode}
								/>
							)}
							{!off && (
								<>
									<Pick
										label={words.provider}
										value={provider}
										all={providers.map((p) => ({ value: p.id, label: p.title }))}
										onChange={(id) => {
											const next = providers.find((p) => p.id === id)!;
											setChoice({ provider: next.id, model: next[options][0]!.id });
											setKey("");
											setAccount("");
										}}
									/>
									<Find
										// The list belongs to the provider.
										key={provider}
										label={words.model}
										hint={chosenModel && price(chosenModel, part)}
										value={model}
										all={from[options].map((m) => ({ value: m.id, label: m.name || m.id }))}
										onChange={(id) => setChoice({ provider, model: id })}
									/>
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
									{part === "decider" && <FieldDescription>{words.sent(from.title)}</FieldDescription>}
								</>
							)}
							<Save busy={busy}>{busy && !off ? words.trying : undefined}</Save>
						</FieldGroup>
					</form>
				</CardContent>
			</Card>
			{part === "decider" && info.decider && (info.mode !== "off" || info.compared.length > 0) && (
				<Compared rows={info.compared} />
			)}
		</div>
	);
}

/** How the model that decides did next to the one that writes. */
function Compared({ rows }: { rows: ModelsInfo["compared"] }) {
	const words = say().models;
	const skip = rows.find((r) => r.purpose === "requests" && r.question === "skip");
	const others = rows.filter((r) => r.compared > 0 && r.question !== "skip");
	return (
		<Card>
			<CardHeader>
				<CardTitle>{words.sofar}</CardTitle>
				<CardDescription>
					{rows.length === 0 && words.nothingYet}
					{skip && words.skipped(skip.total, skip.yes, skip.compared, skip.compared - skip.right)}
				</CardDescription>
			</CardHeader>
			{others.length > 0 && (
				<CardContent>
					<Table aria-label={words.sofar}>
						<TableHeader>
							<TableHead isRowHeader>{words.question}</TableHead>
							<TableHead className="text-end">{words.sure}</TableHead>
							<TableHead className="text-end">{words.same}</TableHead>
						</TableHeader>
						<TableBody className="tabular-nums">
							{others.map((r) => (
								<TableRow key={`${r.purpose} ${r.question}`} id={`${r.purpose} ${r.question}`}>
									<TableCell className="whitespace-normal">{words.questions[r.question] ?? r.question}</TableCell>
									<TableCell className="text-end">
										{r.compared}/{r.total}
									</TableCell>
									<TableCell className="text-end">{Math.round((r.right / r.compared) * 100)}%</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</CardContent>
			)}
		</Card>
	);
}
