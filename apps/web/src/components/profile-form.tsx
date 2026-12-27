import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { Choices, Field, Section, useSave } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { say, speak } from "@/i18n/say";
import { WEEK } from "@/lib/cron";
import { client, type ProfileInfo, type SessionInfo } from "@/lib/data";

const ALWAYS = { workdays: [0, 1, 2, 3, 4, 5, 6], opens: "00:00", closes: "24:00" };
const HOURS = { workdays: [1, 2, 3, 4, 5], opens: "09:00", closes: "18:00" };
const ZONES = Intl.supportedValuesOf("timeZone");

/** Who the assistant works for. The server says what is wrong with a field. */
export function ProfileForm({ profile }: { profile: ProfileInfo }) {
	const words = say().profile;
	const { save, busy } = useSave();
	const [p, setP] = useState(profile);
	const set = (part: Partial<ProfileInfo>) => setP((old) => ({ ...old, ...part }));
	const always = p.workdays.length === 7 && p.opens === ALWAYS.opens && p.closes === ALWAYS.closes;
	const text = (key: "assistant" | "owner" | "timeZone", label: string, hint?: string) => (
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
		save("/profile", p, () => {
			void client.invalidateQueries({ queryKey: ["session"] }).then(() => {
				// Said in the new language, which the page itself takes over only when it is drawn again.
				const session = client.getQueryData<SessionInfo>(["session"]);
				if (session) speak(session);
				toast.success(say().saved);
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
						<Field label={words.disturb} hint={words.disturbHint}>
							{(id) => (
								<NativeSelect
									id={id}
									value={always ? "always" : "hours"}
									onChange={(e) => set(e.target.value === "always" ? ALWAYS : HOURS)}
								>
									<NativeSelectOption value="always">{words.always}</NativeSelectOption>
									<NativeSelectOption value="hours">{words.onlyHours}</NativeSelectOption>
								</NativeSelect>
							)}
						</Field>
					</div>
					{!always && (
						<>
							<div className="grid gap-4 sm:grid-cols-2">
								<Field label={words.opens}>
									{(id) => (
										<Input
											id={id}
											type="time"
											required
											value={p.opens}
											onChange={(e) => set({ opens: e.target.value })}
										/>
									)}
								</Field>
								<Field label={words.closes}>
									{(id) => (
										<Input
											id={id}
											type="time"
											required
											// The end of the day has no time of its own in such a field.
											value={p.closes === "24:00" ? "00:00" : p.closes}
											onChange={(e) => set({ closes: e.target.value === "00:00" ? "24:00" : e.target.value })}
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
						</>
					)}
					<Field label={words.about} hint={words.aboutHint}>
						{(id) => (
							<Textarea id={id} value={p.about} maxLength={4000} onChange={(e) => set({ about: e.target.value })} />
						)}
					</Field>
				</div>
			</Section>
			<Button type="submit" className="self-start" disabled={busy}>
				{say().save}
			</Button>
		</form>
	);
}
