import { type FormEvent, useState } from "react";
import { Field, Rows, Save, Search, useSave } from "@/components/form";
import { ProvidersForm } from "@/components/providers-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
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

export const ModelsForm = ({ info }: { info: ModelsInfo }) => (
	<div className="flex flex-col gap-4">
		<ProvidersForm info={info} />
		{/* Begins anew once another was chosen, as the server may have filled in what was left empty. */}
		<ModelForm key={`${info.writer.provider} ${info.writer.model}`} part="writer" info={info} />
		<ModelForm part="decider" info={info} />
	</div>
);

/** Chooses the model for one part, from the providers above. The server tries it out before it takes it over. */
function ModelForm({ part, info }: { part: Part; info: ModelsInfo }) {
	const words = say().models;
	const { save, busy } = useSave();
	const options = part === "writer" ? ("writers" as const) : ("deciders" as const);
	const able = info.providers.filter((p) => (p.own ? part === "writer" : p[options].length > 0));
	const providers = able.filter((p) => p.ready);
	const [choice, setChoice] = useState(info[part]);
	const [mode, setMode] = useState<Mode>(info.mode);
	// The one that was chosen may be gone meanwhile.
	const from = providers.find((p) => p.id === choice?.provider) ?? providers[0];
	const provider = from?.id ?? "";
	const model = choice?.provider === provider ? choice.model : (from?.[options][0]?.id ?? "");
	const off = part === "decider" && mode === "off";
	const submit = (event: FormEvent) => {
		event.preventDefault();
		const body = { part, provider, model, ...(part === "decider" ? { mode } : {}) };
		save("/models", body, undefined, say().saved);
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
							<Field label={words.use} hint={words.modeHints[mode]}>
								{(id) => <Switch id={id} isSelected={mode === "on"} onChange={(on) => setMode(on ? "on" : "off")} />}
							</Field>
						)}
						{!off && !from && (
							<p className="text-sm">{words.noneReady(able.slice(0, 6).map((p) => p.service.title))}</p>
						)}
						{!off && from && (
							<>
								<Search
									label={words.provider}
									hint={part === "decider" ? words.sent(from.title) : undefined}
									value={provider}
									all={providers.map((p) => ({ value: p.id, label: p.title }))}
									onChange={(id) => {
										const next = providers.find((p) => p.id === id)!;
										setChoice({ provider: next.id, model: next[options][0]?.id ?? "" });
									}}
								/>
								{from.own ? (
									<Field label={words.model} hint={words.ownModelHint}>
										{(id) => (
											<Input
												id={id}
												autoComplete="off"
												value={model}
												onChange={(e) => setChoice({ provider, model: e.target.value })}
											/>
										)}
									</Field>
								) : (
									<Search
										// The list belongs to the provider.
										key={provider}
										label={words.model}
										hint={words.modelHint}
										value={model}
										all={from[options].map((m) => ({ value: m.id, label: m.name || m.id, about: about(m, part) }))}
										onChange={(id) => setChoice({ provider, model: id })}
									/>
								)}
							</>
						)}
						{(off || from) && <Save busy={busy}>{busy && !off ? words.trying : undefined}</Save>}
					</Rows>
				</form>
			</CardContent>
		</Card>
	);
}
