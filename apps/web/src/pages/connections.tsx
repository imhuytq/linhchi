import { ChevronDownIcon, ExternalLinkIcon, PlusIcon, XIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Choices, Field, RemoveButton, Section, useSave } from "@/components/form";
import { Markdown } from "@/components/markdown";
import { Page, Problem, Quiet } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { say } from "@/i18n/say";
import { type AccountInfo, type PluginField, type PluginInfo, useAccounts, usePlugins } from "@/lib/data";
import { fullTime } from "@/lib/text";

type Values = Record<string, string | string[]>;
type Tool = AccountInfo["tools"][number];

const shown = (value: string | number | string[] | null | undefined) =>
	Array.isArray(value) ? value : value == null ? "" : String(value);
const start = (plugin: PluginInfo, settings: AccountInfo["settings"] = {}): Values =>
	Object.fromEntries(
		plugin.fields.map((f) => {
			const value = f.type === "secret" ? "" : shown(settings[f.key] ?? f.default);
			return [f.key, f.type === "choices" && value === "" ? [] : value];
		}),
	);

function PluginFields({
	fields,
	values,
	stored = [],
	onChange,
}: {
	fields: PluginField[];
	values: Values;
	/** Secrets that are there already. */
	stored?: string[];
	onChange: (values: Values) => void;
}) {
	const words = say().connections;
	const set = (key: string, value: string | string[]) => onChange({ ...values, [key]: value });
	return fields.map((f) => {
		const value = values[f.key] ?? "";
		if (f.type === "choices")
			return (
				<Choices
					key={f.key}
					label={f.label}
					all={f.options}
					chosen={Array.isArray(value) ? value : []}
					onChange={(chosen) => set(f.key, chosen)}
				/>
			);
		const kept = stored.includes(f.key);
		return (
			<Field
				key={f.key}
				label={f.optional ? `${f.label} (${words.optional})` : f.label}
				{...(f.help ? { hint: f.help } : {})}
			>
				{(id) =>
					f.type === "choice" ? (
						<NativeSelect id={id} value={String(value)} onChange={(e) => set(f.key, e.target.value)}>
							{f.options.map((o) => (
								<NativeSelectOption key={o.value} value={o.value}>
									{o.label}
								</NativeSelectOption>
							))}
						</NativeSelect>
					) : (
						<Input
							id={id}
							type={f.type === "secret" ? "password" : f.type === "url" ? "url" : "text"}
							inputMode={f.type === "number" ? "numeric" : undefined}
							autoComplete={f.type === "secret" ? "new-password" : "off"}
							spellCheck={false}
							required={!f.optional && !kept}
							placeholder={kept ? words.stored : undefined}
							value={String(value)}
							onChange={(e) => set(f.key, e.target.value)}
						/>
					)
				}
			</Field>
		);
	});
}

/** The app that the owner registers with a service, once for all accounts of it. */
function AppForm({ plugin, onDone }: { plugin: PluginInfo; onDone?: () => void }) {
	const words = say().connections;
	const { save, busy } = useSave();
	const [id, setId] = useState("");
	const [secret, setSecret] = useState("");
	const submit = (event: FormEvent) => {
		event.preventDefault();
		save(`/plugins/${plugin.id}/app`, { client_id: id, client_secret: secret }, onDone, say().saved);
	};
	return (
		<form onSubmit={submit} className="flex flex-col gap-3">
			<h3 className="font-medium">{words.appTitle}</h3>
			<Markdown text={plugin.app!.help} />
			<Field label={words.appId}>
				{(field) => (
					<Input
						id={field}
						required
						autoComplete="off"
						spellCheck={false}
						value={id}
						onChange={(e) => setId(e.target.value)}
					/>
				)}
			</Field>
			<Field label={words.appSecret}>
				{(field) => (
					<Input
						id={field}
						required
						type="password"
						autoComplete="new-password"
						value={secret}
						onChange={(e) => setSecret(e.target.value)}
					/>
				)}
			</Field>
			<Button type="submit" className="self-start" disabled={busy}>
				{say().save}
			</Button>
		</form>
	);
}

function NewAccount({
	plugin,
	another,
	onDone,
	onClose,
}: {
	plugin: PluginInfo;
	/** There is one of this service already, so this one needs a name. */
	another: boolean;
	onDone: (id: string) => void;
	onClose: () => void;
}) {
	const words = say().connections;
	const { save, busy } = useSave();
	const [values, setValues] = useState(() => start(plugin));
	const [name, setName] = useState("");
	const [title, setTitle] = useState("");
	const submit = (event: FormEvent) => {
		event.preventDefault();
		save(
			"/accounts",
			{ plugin: plugin.id, name, title, fields: values },
			(answer) => onDone((answer as { id: string }).id),
			words.added,
		);
	};
	return (
		<div className="flex flex-col gap-4 rounded-xl border bg-card p-4 text-sm">
			<div className="flex items-start gap-2">
				<div className="min-w-0 flex-1">
					<h3 className="font-medium">{plugin.title}</h3>
					<p className="text-muted-foreground">{plugin.about}</p>
				</div>
				<Button size="icon-sm" variant="ghost" aria-label={say().cancel} onClick={onClose}>
					<XIcon />
				</Button>
			</div>
			{plugin.unusable ? (
				<p>{plugin.unusable}</p>
			) : plugin.app && !plugin.app.ready ? (
				<AppForm plugin={plugin} />
			) : (
				<form onSubmit={submit} className="flex flex-col gap-3">
					{plugin.help && <Markdown text={plugin.help} />}
					{another && (
						<Field label={words.shortName} hint={words.shortNameHint}>
							{(id) => (
								<Input
									id={id}
									required
									maxLength={20}
									autoCapitalize="none"
									spellCheck={false}
									value={name}
									onChange={(e) => setName(e.target.value.trim().toLowerCase())}
								/>
							)}
						</Field>
					)}
					<PluginFields fields={plugin.fields} values={values} onChange={setValues} />
					<Field label={words.title} hint={words.titleHint}>
						{(id) => <Input id={id} maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} />}
					</Field>
					<Button type="submit" className="self-start" disabled={busy}>
						{words.connect}
					</Button>
				</form>
			)}
		</div>
	);
}

function SignIn({ account }: { account: AccountInfo }) {
	const words = say().connections;
	const { save, busy } = useSave();
	const [open, setOpen] = useState<{ url: string; hint: string }>();
	const [address, setAddress] = useState("");
	const needed = account.state === "sign_in";
	const begin = () => save(`/accounts/${account.id}/sign-in`, {}, (answer) => setOpen(answer as typeof open));
	const finish = (event: FormEvent) => {
		event.preventDefault();
		save(`/accounts/${account.id}/sign-in/finish`, { address }, () => {
			setOpen(undefined);
			setAddress("");
		});
	};
	// Once it is connected there is nothing left to do here; a new sign-in to a connected account closes with the card.
	return (
		<div className="flex flex-col gap-3">
			{account.signInProblem && <p role="alert">{account.signInProblem}</p>}
			{!open && (
				<Button
					className="self-start"
					size="sm"
					variant={needed ? "default" : "outline"}
					disabled={busy}
					onClick={begin}
				>
					{needed ? words.signIn : words.signInAgain}
				</Button>
			)}
			{open && /^https?:/.test(open.url) && (
				<>
					<p>
						{open.hint && `${words.signInAs(open.hint)} `}
						{words.signInWait}
					</p>
					<Button
						className="self-start"
						nativeButton={false}
						render={<a href={open.url} target="_blank" rel="noreferrer" />}
					>
						{words.openSignIn} <ExternalLinkIcon />
					</Button>
					<form onSubmit={finish} className="flex flex-col gap-2">
						<p className="text-xs text-muted-foreground">{words.elsewhere}</p>
						<div className="flex gap-2">
							<Input
								aria-label={words.address}
								autoComplete="off"
								spellCheck={false}
								value={address}
								onChange={(e) => setAddress(e.target.value)}
							/>
							<Button type="submit" variant="outline" disabled={busy || !address.trim()}>
								{words.finish}
							</Button>
						</div>
					</form>
				</>
			)}
		</div>
	);
}

function Skipped({ account, names }: { account: string; names: string[] }) {
	const { save, busy } = useSave();
	const words = say().connections;
	const [name, setName] = useState("");
	const path = `/accounts/${account}/skipped`;
	const add = (event: FormEvent) => {
		event.preventDefault();
		save(path, { name, on: true }, () => setName(""));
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
								onClick={() => save(path, { name: n, on: false })}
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

function Tools({ account, tools }: { account: string; tools: Tool[] }) {
	const { save, busy } = useSave();
	const words = say().connections;
	const usual = (t: Tool) => (t.choice === null ? words.choices.usualIs(words.access[t.access]) : words.choices.usual);
	return (
		<Collapsible>
			<CollapsibleTrigger className="flex cursor-pointer items-center gap-1 text-muted-foreground hover:text-foreground">
				{words.tools(tools.length)} <ChevronDownIcon className="size-4" aria-hidden />
			</CollapsibleTrigger>
			<CollapsibleContent>
				<ul className="mt-2 divide-y border-y">
					{tools.map((t) => (
						<li key={t.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
							<span className="outside min-w-0 flex-1 basis-40 break-words">{t.title}</span>
							<NativeSelect
								size="sm"
								aria-label={t.title}
								disabled={busy}
								value={t.choice ?? ""}
								onChange={(e) => save(`/accounts/${account}`, { tools: { [t.name]: e.target.value || null } })}
							>
								<NativeSelectOption value="">{usual(t)}</NativeSelectOption>
								<NativeSelectOption value="ask">{words.choices.ask}</NativeSelectOption>
								{t.free && <NativeSelectOption value="read">{words.choices.read}</NativeSelectOption>}
								<NativeSelectOption value="off">{words.choices.off}</NativeSelectOption>
							</NativeSelect>
						</li>
					))}
				</ul>
			</CollapsibleContent>
		</Collapsible>
	);
}

function EditAccount({ account, plugin, onClose }: { account: AccountInfo; plugin: PluginInfo; onClose: () => void }) {
	const words = say().connections;
	const { save, busy } = useSave();
	const [values, setValues] = useState(() => start(plugin, account.settings));
	const [title, setTitle] = useState(account.title);
	const submit = (event: FormEvent) => {
		event.preventDefault();
		save(`/accounts/${account.id}`, { title, fields: values }, onClose, say().saved);
	};
	return (
		<form onSubmit={submit} className="flex flex-col gap-3">
			<Field label={words.title}>
				{(id) => <Input id={id} required maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} />}
			</Field>
			<PluginFields fields={plugin.fields} values={values} stored={account.secrets} onChange={setValues} />
			<div className="flex gap-2">
				<Button type="submit" disabled={busy}>
					{say().save}
				</Button>
				<Button type="button" variant="ghost" onClick={onClose}>
					{say().cancel}
				</Button>
			</div>
		</form>
	);
}

function Opened({ account, plugin }: { account: AccountInfo; plugin: PluginInfo | undefined }) {
	const words = say().connections;
	const { save, busy } = useSave();
	const [editing, setEditing] = useState<"account" | "app">();
	const path = `/accounts/${account.id}`;
	if (editing === "account" && plugin)
		return <EditAccount account={account} plugin={plugin} onClose={() => setEditing(undefined)} />;
	return (
		<>
			{account.signIn && account.enabled && <SignIn key={account.state} account={account} />}
			<div className="flex items-center gap-3">
				<span className="flex-1">{words.use}</span>
				<Switch
					aria-label={words.use}
					checked={account.enabled}
					disabled={busy}
					onCheckedChange={(enabled) => save(path, { enabled })}
				/>
			</div>
			{account.following !== null && (
				<div className="flex items-center gap-3">
					<span className="min-w-0 flex-1">
						{words.follow}
						<span className="block text-xs text-muted-foreground">
							{account.liveSince ? words.live(fullTime(account.liveSince)) : words.followHint}
						</span>
					</span>
					<Switch
						aria-label={words.follow}
						checked={account.following}
						disabled={busy}
						onCheckedChange={(on) => save(`${path}/following`, { on })}
					/>
				</div>
			)}
			{account.skipped && <Skipped account={account.id} names={account.skipped} />}
			{account.webhooks.length > 0 && (
				<Section title={words.webhooks}>
					{account.webhooks.map((w) => (
						<code key={w} className="text-xs break-all">
							{w}
						</code>
					))}
				</Section>
			)}
			{account.tools.length > 0 && <Tools account={account.id} tools={account.tools} />}
			{editing === "app" && plugin?.app && <AppForm plugin={plugin} onDone={() => setEditing(undefined)} />}
			<div className="flex flex-wrap gap-2">
				{plugin && (
					<Button size="sm" variant="outline" onClick={() => setEditing("account")}>
						{say().edit}
					</Button>
				)}
				{plugin?.app && editing !== "app" && (
					<Button size="sm" variant="ghost" onClick={() => setEditing("app")}>
						{words.appChange}
					</Button>
				)}
				<RemoveButton disabled={busy} onRemove={() => save(`${path}/remove`, {}, undefined, words.removed)} />
			</div>
		</>
	);
}

export function ConnectionsPage() {
	const words = say().connections;
	const accounts = useAccounts();
	const plugins = usePlugins();
	const [open, setOpen] = useState<string>();
	const [adding, setAdding] = useState<string>();
	const all = accounts.data?.accounts;
	const chosen = plugins.data?.plugins.find((p) => p.id === adding);
	return (
		<Page title={say().nav.connections} note={words.note}>
			{(accounts.isError || plugins.isError) && (
				<Problem retry={() => Promise.all([accounts.refetch(), plugins.refetch()])} />
			)}
			{all?.length === 0 && <Quiet>{words.empty}</Quiet>}
			{all?.map((a) => {
				const plugin = plugins.data?.plugins.find((p) => p.id === a.plugin);
				const troubled = !["ready", "off", "connecting"].includes(a.state);
				return (
					<article key={a.id} className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4 text-sm">
						<button
							type="button"
							className="flex cursor-pointer items-center gap-3 text-start"
							aria-expanded={open === a.id}
							onClick={() => setOpen(open === a.id ? undefined : a.id)}
						>
							<span className="min-w-0 flex-1">
								<span className="block truncate font-medium">{a.title}</span>
								<span className="block truncate text-xs text-muted-foreground">
									{plugin && plugin.title !== a.title ? `${plugin.title} · ${a.id}` : a.id}
								</span>
							</span>
							<Badge variant={troubled ? "default" : "secondary"}>{a.said}</Badge>
						</button>
						{open === a.id && <Opened account={a} plugin={plugin} />}
					</article>
				);
			})}
			<Section title={words.add}>
				{chosen && all ? (
					<NewAccount
						key={chosen.id}
						plugin={chosen}
						another={all.some((a) => a.id === chosen.id)}
						onClose={() => setAdding(undefined)}
						onDone={(id) => {
							setAdding(undefined);
							setOpen(id);
						}}
					/>
				) : (
					<ul className="grid gap-2 sm:grid-cols-2">
						{plugins.data?.plugins.map((p) => (
							<li key={p.id}>
								<button
									type="button"
									className="flex h-full w-full cursor-pointer items-start gap-2 rounded-xl border p-3 text-start hover:bg-muted/60"
									onClick={() => setAdding(p.id)}
								>
									<PlusIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
									<span className="min-w-0">
										<span className="block font-medium">{p.title}</span>
										<span className="block text-xs text-muted-foreground">{p.about}</span>
									</span>
								</button>
							</li>
						))}
					</ul>
				)}
			</Section>
		</Page>
	);
}
