import { PlusIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { Field, RemoveButton, Rows, Save, Search, useSave } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { say } from "@/i18n/say";
import type { ModelsInfo } from "@/lib/data";

type Provider = ModelsInfo["providers"][number];

/** The keys, one for each provider, whatever its models are used for. A key can be replaced, but never read again. */
export function ProvidersForm({ info }: { info: ModelsInfo }) {
	const words = say().models;
	const [open, setOpen] = useState<string>();
	const close = () => setOpen(undefined);
	const mine = info.providers.filter((p) => p.hasKey || p.ready);
	const others = info.providers.filter((p) => !mine.includes(p));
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
								<Editing all={[p]} onClose={close} />
							) : (
								<ProviderItem provider={p} onEdit={() => setOpen(p.id)} />
							)}
						</li>
					))}
				</ul>
				{open === "" ? (
					<Editing all={others} onClose={close} />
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

/** Fills in what one of the providers needs. */
function Editing({ all, onClose }: { all: Provider[]; onClose: () => void }) {
	const words = say().models;
	const { save, busy } = useSave();
	const [id, setId] = useState(all[0]!.id);
	const [key, setKey] = useState("");
	const [details, setDetails] = useState<Record<string, string>>({});
	const from = all.find((p) => p.id === id) ?? all[0]!;
	const submit = (event: FormEvent) => {
		event.preventDefault();
		save(`/models/providers/${from.id}`, { key, details }, onClose, say().saved);
	};
	return (
		<form onSubmit={submit} className="rounded-lg border p-4">
			<Rows>
				{all.length > 1 ? (
					<Search
						label={words.provider}
						value={from.id}
						all={all.map((p) => ({ value: p.id, label: p.title }))}
						onChange={(next) => {
							setId(next);
							setKey("");
							setDetails({});
						}}
					/>
				) : (
					<p className="font-medium text-sm">{from.title}</p>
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
