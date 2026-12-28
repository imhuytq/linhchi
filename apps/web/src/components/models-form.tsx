import { type FormEvent, useState } from "react";
import { Field, Rows, Save, Search, useSave } from "@/components/form";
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

const named = (providers: ModelsInfo["providers"]) => providers.map((p) => ({ value: p.id, label: p.title }));

export const ModelsForm = ({ info }: { info: ModelsInfo }) => (
	<div className="flex flex-col gap-4">
		{/* Begins anew once another was chosen, as the server may have filled in what was left empty. */}
		<ModelForm key={`${info.writer.provider} ${info.writer.model}`} part="writer" info={info} />
		<ModelForm part="decider" info={info} />
	</div>
);

/** Chooses the model for one part. The server tries it out before it takes it over. */
function ModelForm({ part, info }: { part: Part; info: ModelsInfo }) {
	const words = say().models;
	const { save, busy } = useSave();
	const options = part === "writer" ? ("writers" as const) : ("deciders" as const);
	const providers = info.providers.filter((p) => (p.own ? part === "writer" : p[options].length > 0));
	const chosen = info[part] ?? { provider: providers[0]!.id, model: providers[0]![options][0]?.id ?? "" };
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
	const extras = from.details.map((d) => (
		<Field key={d.id} label={words.details[d.id]} hint={words.detailHints[d.id]}>
			{(id) => (
				<Input
					id={id}
					autoComplete="off"
					value={details[d.id] ?? d.value}
					required={!d.optional}
					// What the server said itself.
					placeholder={d.id === "context" ? String(from.writers[0]?.context ?? "") : ""}
					onChange={(e) => setDetails({ ...details, [d.id]: e.target.value })}
				/>
			)}
		</Field>
	));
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
						{!off && (
							<>
								<Search
									label={words.provider}
									hint={part === "decider" ? words.sent(from.title) : undefined}
									value={provider}
									all={[
										{ label: words.yours, options: named(providers.filter((p) => p.own)) },
										{ label: words.keyed, options: named(providers.filter((p) => !p.own && p.hasKey)) },
										{ label: words.others, options: named(providers.filter((p) => !p.own && !p.hasKey)) },
									]}
									onChange={(id) => {
										const next = providers.find((p) => p.id === id)!;
										setChoice({ provider: next.id, model: next[options][0]?.id ?? "" });
										setKey("");
										setDetails({});
									}}
								/>
								{from.own && extras}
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
								<Field
									label={from.own ? words.ownKey : words.key(from.title)}
									hint={from.own ? words.ownKeyHint : undefined}
								>
									{(id) => (
										<Input
											id={id}
											type="password"
											autoComplete="off"
											value={key}
											required={!from.hasKey && !from.own}
											placeholder={from.hasKey ? words.stored : ""}
											onChange={(e) => setKey(e.target.value)}
										/>
									)}
								</Field>
								{!from.own && extras}
							</>
						)}
						<Save busy={busy}>{busy && !off ? words.trying : undefined}</Save>
					</Rows>
				</form>
			</CardContent>
		</Card>
	);
}
