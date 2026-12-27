import { XIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Section, useSave } from "@/components/form";
import { Page, Problem } from "@/components/page";
import { ProfileForm } from "@/components/profile-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { say } from "@/i18n/say";
import { type SettingsInfo, useProfile, useSettings } from "@/lib/data";
import { fullTime } from "@/lib/text";

function sourceNote(s: SettingsInfo["sources"][number], { slackLive, services }: SettingsInfo): string {
	const words = say().settings;
	if (s.name === "slack") {
		if (!s.ready) return words.slackMissing;
		if (!s.on) return words.slackOff;
		return slackLive ? words.slackLive(fullTime(slackLive)) : words.slackSearch;
	}
	if (s.ready) return words.googleOn;
	const google = services.find((service) => service.account?.startsWith("google-"));
	return google ? words.googleMissing(google.account!) : words.googleNone;
}

function Skipped({ names }: { names: string[] }) {
	const { save, busy } = useSave();
	const words = say().settings;
	const [name, setName] = useState("");
	const add = (event: FormEvent) => {
		event.preventDefault();
		save("/settings/skipped", { name, on: true }, () => setName(""));
	};
	return (
		<Section title={words.skipped}>
			{names.length > 0 && (
				<ul className="flex flex-wrap gap-2">
					{names.map((n) => (
						<li key={n} className="flex items-center gap-1 rounded-lg border ps-2.5">
							<span className="outside">{n}</span>
							<Button
								size="icon-sm"
								variant="ghost"
								aria-label={words.readAgain(n)}
								disabled={busy}
								onClick={() => save("/settings/skipped", { name: n, on: false })}
							>
								<XIcon />
							</Button>
						</li>
					))}
				</ul>
			)}
			<form onSubmit={add} className="flex gap-2">
				<Input
					aria-label={words.skipName}
					placeholder={words.skipHint}
					value={name}
					maxLength={100}
					onChange={(e) => setName(e.target.value)}
				/>
				<Button type="submit" variant="outline" disabled={busy || !name.trim()}>
					{say().add}
				</Button>
			</form>
		</Section>
	);
}

export function SettingsPage() {
	const words = say().settings;
	const { data, isError, refetch } = useSettings();
	const profile = useProfile();
	const { save, busy } = useSave();
	return (
		<Page title={say().nav.settings} {...(data ? { note: words.model(data.model) } : {})}>
			{(isError || profile.isError) && <Problem retry={() => Promise.all([refetch(), profile.refetch()])} />}
			{data && (
				<>
					<Section title={words.watching}>
						<ul className="divide-y border-y">
							{data.sources.map((s) => (
								<li key={s.name} className="flex items-center gap-3 py-3">
									<div className="min-w-0 flex-1">
										<p>{s.title}</p>
										<p className="text-xs text-muted-foreground">{sourceNote(s, data)}</p>
									</div>
									<Switch
										aria-label={s.title}
										checked={s.on}
										disabled={busy || (!s.ready && !s.on)}
										onCheckedChange={(on) =>
											save(`/settings/sources/${s.name}`, { on }, undefined, on ? words.on : words.off)
										}
									/>
								</li>
							))}
						</ul>
					</Section>
					<Skipped names={data.skipped} />
					<Section title={words.services}>
						<ul className="divide-y border-y">
							{data.services.map((s) => (
								<li key={s.name} className="flex flex-wrap items-center gap-x-3 py-2">
									<span className="min-w-40 flex-1">{s.title}</span>
									<span className={s.state === "ready" ? "text-xs text-muted-foreground" : "text-xs"}>
										{words.states[s.state]}
										{s.state === "ready" && words.tools(s.tools)}
									</span>
									{(s.state === "missing" || s.state === "sign_in") && s.account && (
										<code className="w-full text-xs text-muted-foreground">npm run connect -- {s.account}</code>
									)}
								</li>
							))}
						</ul>
					</Section>
				</>
			)}
			{profile.data && <ProfileForm profile={profile.data} />}
		</Page>
	);
}
