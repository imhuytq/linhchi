import { type FormEvent, useState } from "react";
import { Field, Pick, Rows, Save, Search, useSave } from "@/components/form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { locale, say } from "@/i18n/say";
import type { ModelOption, ModelsInfo } from "@/lib/data";

type Part = "writer" | "decider";
type Mode = ModelsInfo["mode"];

const about = ({ input, output, context }: ModelOption, part: Part) => {
	const { language, words } = locale();
	const tokens = new Intl.NumberFormat(language === "vi" ? "en" : language, { notation: "compact" });
	return [
		// Models that only decide have no price for what they write.
		input > 0 && (part === "writer" ? words.models.prices(input, output) : words.models.price(input)),
		context > 0 && words.models.context(tokens.format(context)),
	]
		.filter(Boolean)
		.join(" · ");
};

const named = (providers: ModelsInfo["providers"]) => providers.map((p) => ({ value: p.id, label: p.title }));

export const ModelsForm = ({ info }: { info: ModelsInfo }) => (
	<div className="flex flex-col gap-4">
		<ModelForm part="writer" info={info} />
		<ModelForm part="decider" info={info} />
		{info.decider && (info.mode !== "off" || info.compared.length > 0) && <Compared rows={info.compared} />}
	</div>
);

/** Chooses the model for one part. The server tries it out before it takes it over. */
function ModelForm({ part, info }: { part: Part; info: ModelsInfo }) {
	const words = say().models;
	const { save, busy } = useSave();
	const options = part === "writer" ? ("writers" as const) : ("deciders" as const);
	const providers = info.providers.filter((p) => p[options].length > 0);
	const chosen = info[part] ?? { provider: providers[0]!.id, model: providers[0]![options][0]!.id };
	const [{ provider, model }, setChoice] = useState(chosen);
	const [key, setKey] = useState("");
	const [details, setDetails] = useState<Record<string, string>>({});
	const [mode, setMode] = useState<Mode>(info.mode);
	const from = providers.find((p) => p.id === provider) ?? providers[0]!;
	const off = part === "decider" && mode === "off";
	const submit = (event: FormEvent) => {
		event.preventDefault();
		const body = { part, provider, model, key, details, ...(part === "decider" ? { mode } : {}) };
		save("/models", body, () => setKey(""), say().saved);
	};
	return (
		<Card>
			<CardHeader>
				<CardTitle>{words[part]}</CardTitle>
				<CardDescription>{part === "writer" ? words.writerNote : words.deciderNote}</CardDescription>
			</CardHeader>
			<CardContent>
				<form onSubmit={submit}>
					<Rows>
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
								<Search
									label={words.provider}
									hint={part === "decider" ? words.sent(from.title) : undefined}
									value={provider}
									all={[
										{ label: words.keyed, options: named(providers.filter((p) => p.hasKey)) },
										{ label: words.others, options: named(providers.filter((p) => !p.hasKey)) },
									]}
									onChange={(id) => {
										const next = providers.find((p) => p.id === id)!;
										setChoice({ provider: next.id, model: next[options][0]!.id });
										setKey("");
										setDetails({});
									}}
								/>
								<Search
									// The list belongs to the provider.
									key={provider}
									label={words.model}
									hint={words.modelHint}
									value={model}
									all={from[options].map((m) => ({ value: m.id, label: m.name || m.id, about: about(m, part) }))}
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
								{from.details.map((d) => (
									<Field key={d.id} label={words.details[d.id]} hint={words.detailHints[d.id]}>
										{(id) => (
											<Input
												id={id}
												autoComplete="off"
												value={details[d.id] ?? d.value}
												required
												onChange={(e) => setDetails({ ...details, [d.id]: e.target.value })}
											/>
										)}
									</Field>
								))}
							</>
						)}
						<Save busy={busy}>{busy && !off ? words.trying : undefined}</Save>
					</Rows>
				</form>
			</CardContent>
		</Card>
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
