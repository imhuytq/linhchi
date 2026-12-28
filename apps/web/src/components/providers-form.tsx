import { PlusIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Field, RemoveButton, Rows, Save, Search, useSave } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { say } from "@/i18n/say";
import type { ModelsInfo } from "@/lib/data";

type Provider = ModelsInfo["providers"][number];

/** The accounts and their keys, whatever their models are used for. A key can be replaced, but never read again. */
export function ProvidersForm({ info }: { info: ModelsInfo }) {
	const words = say().models;
	const [open, setOpen] = useState<string>();
	const close = () => setOpen(undefined);
	const isFirst = (p: Provider) => p.id === p.service.id;
	const mine = info.providers.filter((p) => p.hasKey || p.ready || !isFirst(p));
	// There is only one server of the owner.
	const services = info.providers.filter((p) => isFirst(p) && !(p.own && mine.includes(p)));
	const taken = new Set(mine.map((p) => p.service.id));
	return (
		<Card>
			<CardHeader>
				<CardTitle>{words.providers}</CardTitle>
				<CardDescription>{words.providersNote}</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-3">
				<ul className="flex flex-col gap-2">
					{mine.map((p) => (
						<li key={p.id}>
							{open === p.id ? (
								<Editing account={p} onClose={close} />
							) : (
								<ProviderItem provider={p} onEdit={() => setOpen(p.id)} />
							)}
						</li>
					))}
				</ul>
				{open === "" ? (
					<Adding services={services} taken={taken} onClose={close} />
				) : (
					<Button variant="outline" className="self-start" onPress={() => setOpen("")}>
						<PlusIcon /> {words.addProvider}
					</Button>
				)}
			</CardContent>
		</Card>
	);
}

function ProviderItem({ provider: p, onEdit }: { provider: Provider; onEdit: () => void }) {
	const words = say().models;
	const { save, busy } = useSave();
	const trial = useSave();
	const path = `/models/providers/${p.id}`;
	const address = p.details.find((d) => d.id === "address")?.value;
	const use = !p.ready
		? words.incomplete
		: p.usedBy.length > 0
			? p.usedBy.map((part) => words[part]).join(", ")
			: words.unused;
	return (
		<Item variant="outline">
			<ItemContent>
				<ItemTitle>{p.title}</ItemTitle>
				<ItemDescription className="outside">{[address, use].filter(Boolean).join(" · ")}</ItemDescription>
			</ItemContent>
			<ItemActions className="flex-wrap">
				{p.ready && (
					<Button
						size="sm"
						variant="ghost"
						isDisabled={trial.busy}
						onPress={() => trial.save(`${path}/test`, {}, (answer) => toast.success((answer as { said: string }).said))}
					>
						{trial.busy ? words.trying : words.test}
					</Button>
				)}
				<Button size="sm" variant="ghost" isDisabled={busy} onPress={onEdit}>
					{say().edit}
				</Button>
				{p.usedBy.length === 0 && (
					<RemoveButton disabled={busy} onRemove={() => save(`${path}/remove`, {}, undefined, words.providerRemoved)} />
				)}
			</ItemActions>
		</Item>
	);
}

const Editing = ({ account, onClose }: { account: Provider; onClose: () => void }) => (
	<AccountForm from={account} canName={!account.own} path={`/models/providers/${account.id}`} onClose={onClose}>
		<p className="font-medium text-sm">{account.title}</p>
	</AccountForm>
);

/** `taken`: where the owner has an account already, so another one needs a name. */
function Adding({ services, taken, onClose }: { services: Provider[]; taken: Set<string>; onClose: () => void }) {
	const [id, setId] = useState((services.find((s) => !taken.has(s.id)) ?? services[0]!).id);
	const service = services.find((s) => s.id === id)!;
	const isTaken = taken.has(id);
	// Nothing of the account that is there already.
	const empty: Provider = {
		...service,
		name: "",
		hasKey: false,
		usedBy: [],
		details: service.details.map((d) => ({ ...d, value: "" })),
	};
	return (
		<AccountForm
			// What was typed in belongs to the service.
			key={id}
			from={empty}
			canName={isTaken}
			needsName={isTaken}
			path="/models/providers"
			onClose={onClose}
		>
			<Search
				label={say().models.provider}
				value={id}
				all={services.map((s) => ({ value: s.id, label: s.service.title }))}
				onChange={setId}
			/>
		</AccountForm>
	);
}

/** Fills in what an account needs. */
function AccountForm(props: {
	from: Provider;
	canName: boolean;
	needsName?: boolean;
	path: string;
	onClose: () => void;
	children: ReactNode;
}) {
	const { from, canName, path, onClose } = props;
	const words = say().models;
	const { save, busy } = useSave();
	const [name, setName] = useState(from.name);
	const [key, setKey] = useState("");
	const [details, setDetails] = useState<Record<string, string>>({});
	const submit = (event: FormEvent) => {
		event.preventDefault();
		const body = { provider: from.service.id, key, details, ...(canName ? { name } : {}) };
		save(path, body, onClose, say().saved);
	};
	return (
		<form onSubmit={submit} className="rounded-lg border p-4">
			<Rows>
				{props.children}
				{canName && (
					<Field label={words.name} hint={words.nameHint}>
						{(field) => (
							<Input
								id={field}
								autoComplete="off"
								maxLength={40}
								value={name}
								// Only the first account of a service can do without.
								required={props.needsName || from.id !== from.service.id}
								onChange={(e) => setName(e.target.value)}
							/>
						)}
					</Field>
				)}
				{from.details.map((d) => (
					<Field key={`${from.id} ${d.id}`} label={words.details[d.id]} hint={words.detailHints[d.id]}>
						{(field) => (
							<Input
								id={field}
								autoComplete="off"
								value={details[d.id] ?? d.value}
								required={!d.optional}
								// What the server said itself.
								placeholder={d.id === "context" ? String(from.writers[0]?.context ?? "") : ""}
								onChange={(e) => setDetails({ ...details, [d.id]: e.target.value })}
							/>
						)}
					</Field>
				))}
				<Field label={words.key} hint={from.own ? words.ownKeyHint : undefined}>
					{(field) => (
						<Input
							id={field}
							type="password"
							autoComplete="off"
							value={key}
							required={!from.hasKey && !from.own}
							placeholder={from.hasKey ? words.stored : ""}
							onChange={(e) => setKey(e.target.value)}
						/>
					)}
				</Field>
				<div className="flex gap-2">
					<Save busy={busy}>{busy && (from.own || from.usedBy.length > 0) ? words.trying : undefined}</Save>
					<Button type="button" variant="ghost" onPress={onClose}>
						{say().cancel}
					</Button>
				</div>
			</Rows>
		</form>
	);
}
