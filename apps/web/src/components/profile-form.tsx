import { PlusIcon, XIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Field, Section, useSave } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { say, speak } from "@/i18n/say";
import { WEEK } from "@/lib/cron";
import { client, type ProfileInfo, type ProfileSaved, type SessionInfo } from "@/lib/data";

type Google = ProfileInfo["google"][number];
const GROUPS = ["gmail", "calendar", "files"] as const;
const ZONES = Intl.supportedValuesOf("timeZone");

/** Several of a few choices, as buttons that stay pressed. */
function Choices<T extends string | number>({
	label,
	all,
	chosen,
	onChange,
}: {
	label: string;
	all: { value: T; label: string }[];
	chosen: T[];
	onChange: (chosen: T[]) => void;
}) {
	return (
		<fieldset className="flex flex-wrap gap-2">
			<legend className="pb-1.5 font-medium">{label}</legend>
			{all.map(({ value, label: name }) => {
				const on = chosen.includes(value);
				return (
					<Button
						key={value}
						type="button"
						size="sm"
						variant={on ? "default" : "outline"}
						aria-pressed={on}
						onClick={() => onChange(on ? chosen.filter((v) => v !== value) : [...chosen, value])}
					>
						{name}
					</Button>
				);
			})}
		</fieldset>
	);
}

/** Something that not everyone has. */
function Optional({
	id,
	label,
	on,
	onChange,
	children,
}: {
	id: string;
	label: string;
	on: boolean;
	onChange: (on: boolean) => void;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center gap-2">
				<Switch id={id} checked={on} onCheckedChange={onChange} />
				<label htmlFor={id} className="font-medium">
					{label}
				</label>
			</div>
			{on && <div className="grid gap-3 sm:grid-cols-2">{children}</div>}
		</div>
	);
}

/** Who the assistant works for, and with which accounts. The server says what is wrong with a field. */
export function ProfileForm({ profile }: { profile: ProfileInfo }) {
	const words = say().profile;
	const { save, busy } = useSave();
	const [p, setP] = useState(profile);
	const set = (part: Partial<ProfileInfo>) => setP((old) => ({ ...old, ...part }));
	const setGoogle = (at: number, part: Partial<Google>) =>
		set({ google: p.google.map((g, i) => (i === at ? { ...g, ...part } : g)) });
	const text = (key: "assistant" | "owner" | "timeZone" | "reviewBots" | "slackKey", label: string, hint?: string) => (
		<Field label={label} {...(hint ? { hint } : {})}>
			{(id) => (
				<Input
					id={id}
					value={p[key]}
					list={key === "timeZone" ? "zones" : undefined}
					onChange={(e) => set({ [key]: e.target.value })}
				/>
			)}
		</Field>
	);
	const submit = (event: FormEvent) => {
		event.preventDefault();
		save("/profile", p, (answer) => {
			void client.invalidateQueries({ queryKey: ["session"] }).then(() => {
				// Said in the new language, which the page itself takes over only when it is drawn again.
				const session = client.getQueryData<SessionInfo>(["session"]);
				if (session) speak(session);
				if ((answer as ProfileSaved).restart) toast.warning(say().profile.restart);
				else toast.success(say().saved);
			});
		});
	};
	return (
		<form onSubmit={submit} className="flex flex-col gap-3">
			<Section title={words.you}>
				<div className="flex flex-col gap-4 rounded-xl border bg-card p-4">
					<div className="grid gap-4 sm:grid-cols-2">
						<Field label={words.language}>
							{(id) => (
								<NativeSelect
									id={id}
									value={p.language}
									onChange={(e) => set({ language: e.target.value as ProfileInfo["language"] })}
								>
									<NativeSelectOption value="vi">Tiếng Việt</NativeSelectOption>
									<NativeSelectOption value="en">English</NativeSelectOption>
								</NativeSelect>
							)}
						</Field>
						{text("timeZone", words.timeZone)}
						<datalist id="zones">
							{ZONES.map((z) => (
								<option key={z} value={z} />
							))}
						</datalist>
						{text("assistant", words.assistant)}
						{text("owner", words.owner)}
						{p.language === "vi" && (
							<>
								<Field label={words.self}>
									{(id) => (
										<Input
											id={id}
											value={p.calls.self}
											onChange={(e) => set({ calls: { ...p.calls, self: e.target.value } })}
										/>
									)}
								</Field>
								<Field label={words.calls}>
									{(id) => (
										<Input
											id={id}
											value={p.calls.owner}
											onChange={(e) => set({ calls: { ...p.calls, owner: e.target.value } })}
										/>
									)}
								</Field>
							</>
						)}
						<Field label={words.opens} hint={words.hoursHint}>
							{(id) => (
								<Input id={id} type="time" required value={p.opens} onChange={(e) => set({ opens: e.target.value })} />
							)}
						</Field>
						<Field label={words.closes}>
							{(id) => (
								<Input
									id={id}
									type="time"
									required
									value={p.closes}
									onChange={(e) => set({ closes: e.target.value })}
								/>
							)}
						</Field>
					</div>
					<Choices
						label={words.workdays}
						all={WEEK.map((d) => ({ value: d, label: say().weekdays[d]! }))}
						chosen={p.workdays}
						onChange={(workdays) => set({ workdays })}
					/>
					<Field label={words.about} hint={words.aboutHint}>
						{(id) => (
							<Textarea id={id} value={p.about} maxLength={4000} onChange={(e) => set({ about: e.target.value })} />
						)}
					</Field>
				</div>
			</Section>
			<Section title={words.accounts}>
				<div className="flex flex-col gap-4 rounded-xl border bg-card p-4">
					<p className="text-xs text-muted-foreground">{words.accountsNote}</p>
					<h3 className="font-medium">{words.google}</h3>
					{p.google.map((g, i) => (
						<div key={i} className="flex flex-col gap-3 border-b pb-4">
							<div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] items-end gap-3">
								<Field label={words.googleName}>
									{(id) => (
										<Input id={id} value={g.name} onChange={(e) => setGoogle(i, { name: e.target.value.trim() })} />
									)}
								</Field>
								<Field label={words.googleEmail}>
									{(id) => (
										<Input
											id={id}
											type="email"
											value={g.email}
											onChange={(e) => setGoogle(i, { email: e.target.value.trim() })}
										/>
									)}
								</Field>
								<Button
									type="button"
									size="icon-sm"
									variant="ghost"
									aria-label={words.removeGoogle(g.name)}
									onClick={() => set({ google: p.google.filter((_, at) => at !== i) })}
								>
									<XIcon />
								</Button>
							</div>
							<Choices
								label={words.googleGroups}
								all={GROUPS.map((value) => ({ value, label: words.groups[value] }))}
								chosen={g.groups}
								onChange={(groups) => setGoogle(i, { groups })}
							/>
						</div>
					))}
					<Button
						type="button"
						variant="outline"
						className="self-start"
						onClick={() => set({ google: [...p.google, { name: "", email: "", groups: [...GROUPS] }] })}
					>
						<PlusIcon /> {words.addGoogle}
					</Button>
					{text("slackKey", words.slackKey)}
					{text("reviewBots", words.reviewBots, words.reviewBotsHint)}
					<Optional
						id="ledger"
						label={words.ledger}
						on={p.ledger !== null}
						onChange={(on) => set({ ledger: on ? (profile.ledger ?? { url: "", web: "" }) : null })}
					>
						<Field label={words.ledgerUrl}>
							{(id) => (
								<Input
									id={id}
									value={p.ledger!.url}
									onChange={(e) => set({ ledger: { ...p.ledger!, url: e.target.value } })}
								/>
							)}
						</Field>
						<Field label={words.ledgerWeb}>
							{(id) => (
								<Input
									id={id}
									value={p.ledger!.web}
									onChange={(e) => set({ ledger: { ...p.ledger!, web: e.target.value } })}
								/>
							)}
						</Field>
					</Optional>
					<Optional
						id="cloud"
						label={words.cloud}
						on={p.cloud !== null}
						onChange={(on) => set({ cloud: on ? (profile.cloud ?? { project: "", serviceAccount: "" }) : null })}
					>
						<Field label={words.cloudProject}>
							{(id) => (
								<Input
									id={id}
									value={p.cloud!.project}
									onChange={(e) => set({ cloud: { ...p.cloud!, project: e.target.value } })}
								/>
							)}
						</Field>
						<Field label={words.cloudAccount}>
							{(id) => (
								<Input
									id={id}
									value={p.cloud!.serviceAccount}
									onChange={(e) => set({ cloud: { ...p.cloud!, serviceAccount: e.target.value } })}
								/>
							)}
						</Field>
					</Optional>
				</div>
			</Section>
			<Button type="submit" className="self-start" disabled={busy}>
				{say().save}
			</Button>
		</form>
	);
}
