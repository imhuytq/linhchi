import { createContext, type ReactNode, useContext, useId, useState } from "react";
import { Autocomplete, type Key, useFilter } from "react-aria-components";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@/components/ui/combobox";
import {
	Field as FieldBox,
	FieldContent,
	FieldDescription,
	FieldGroup,
	FieldLabel,
	FieldTitle,
} from "@/components/ui/field";
import { Item, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import {
	Select,
	SelectContent,
	SelectEmpty,
	SelectGroup,
	SelectInput,
	SelectItem,
	SelectLabel,
	SelectList,
	SelectPopover,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { say } from "@/i18n/say";
import { ApiError } from "@/lib/api";
import { useChange } from "@/lib/data";
import { cn } from "@/lib/utils";

/** Sends a change and tells how it went. `then` runs only when it was made. */
export function useSave() {
	const change = useChange();
	return {
		busy: change.isPending,
		save: (path: string, body: object = {}, then?: (answer: unknown) => void, said?: string) =>
			change.mutate(
				{ path, body },
				{
					onSuccess: (answer) => {
						if (said) toast.success(said);
						then?.(answer);
					},
					onError: (error) => {
						const gone = error instanceof ApiError && error.status === 404;
						toast.error((error instanceof ApiError && error.said) || (gone ? say().gone : say().notSaved));
					},
				},
			),
	};
}

const InRows = createContext(false);
/** Fields in two columns where there is room: what each one is about, and next to it its input. */
export const Rows = ({ children }: { children: ReactNode }) => (
	<InRows value={true}>
		<FieldGroup>{children}</FieldGroup>
	</InRows>
);

/** `children` gets the id that ties the label to its input. With `several` there is more than one, each with its own name. */
export function Field({
	label,
	hint,
	several = false,
	children,
}: {
	label: string;
	hint?: string | undefined;
	several?: boolean;
	children: (id: string) => ReactNode;
}) {
	const id = useId();
	const inRows = useContext(InRows);
	const name = several ? <FieldTitle>{label}</FieldTitle> : <FieldLabel htmlFor={id}>{label}</FieldLabel>;
	const about = hint && <FieldDescription>{hint}</FieldDescription>;
	if (!inRows)
		return (
			<FieldBox className="min-w-0">
				{name}
				{children(id)}
				{about}
			</FieldBox>
		);
	return (
		<FieldBox orientation="responsive" className="min-w-0 @md/field-group:gap-6">
			{about ? (
				<FieldContent>
					{name}
					{about}
				</FieldContent>
			) : (
				name
			)}
			<div className="min-w-0 @md/field-group:shrink-0 @md/field-group:basis-1/2">{children(id)}</div>
		</FieldBox>
	);
}

export type Option<T extends string = string> = { value: T; label: string };

type PickProps<T extends string> = {
	label: string;
	value: T;
	/** With `options` for choices that belong together. */
	all: (Option<T> | { label: string; options: Option<T>[] })[];
	onChange: (value: T) => void;
};

/** One of a few choices, without a visible label unless it is within a field, whose `id` it takes. */
export function BarePick<T extends string>({
	label,
	value,
	all,
	onChange,
	id,
	disabled = false,
	className,
}: PickProps<T> & { id?: string; disabled?: boolean; className?: string }) {
	const groups = all.filter((o) => "options" in o);
	const single = all.filter((o) => !("options" in o)) as Option<T>[];
	const item = (o: Option<T>) => (
		<SelectItem key={o.value} id={o.value}>
			{o.label}
		</SelectItem>
	);
	return (
		<Select
			aria-label={label}
			className={cn(id && "w-full", className)}
			value={value}
			isDisabled={disabled}
			onChange={(key) => key !== null && onChange(key as T)}
		>
			<SelectTrigger {...(id ? { id } : { size: "sm" })}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{single.length > 0 && <SelectGroup aria-label={label}>{single.map(item)}</SelectGroup>}
				{groups.map((g) => (
					<SelectGroup key={g.label}>
						<SelectLabel>{g.label}</SelectLabel>
						{g.options.map(item)}
					</SelectGroup>
				))}
			</SelectContent>
		</Select>
	);
}

/** One of a few choices, with its label. */
export const Pick = <T extends string>({ hint, ...props }: PickProps<T> & { hint?: string | undefined }) => (
	<Field label={props.label} hint={hint}>
		{(id) => <BarePick id={id} {...props} />}
	</Field>
);

/** One of many choices, found by typing. With `free`, what was typed counts even when it is not in the list. */
export function Find<T extends string>({
	label,
	hint,
	value,
	all,
	onChange,
	free = false,
}: {
	label: string;
	hint?: string | undefined;
	value: T;
	all: Option<T>[];
	onChange: (value: T) => void;
	free?: boolean;
}) {
	return (
		<Field label={label} hint={hint}>
			{(id) => (
				<Combobox
					aria-label={label}
					allowsEmptyCollection
					{...(free
						? { allowsCustomValue: true, inputValue: value, onInputChange: (text: string) => onChange(text as T) }
						: { value, onChange: (key: Key | null) => key !== null && onChange(key as T) })}
				>
					<ComboboxInput id={id} />
					<ComboboxContent>
						<ComboboxList renderEmptyState={() => <ComboboxEmpty>{say().nothingFound}</ComboboxEmpty>}>
							{all.map((o) => (
								<ComboboxItem key={o.value} id={o.value}>
									{o.label}
								</ComboboxItem>
							))}
						</ComboboxList>
					</ComboboxContent>
				</Combobox>
			)}
		</Field>
	);
}

type Described = Option & { about?: string };
/** One of many choices, with a search field above them. `about` is told below the name. */
export function Search({
	label,
	hint,
	value,
	all,
	onChange,
}: {
	label: string;
	hint?: string | undefined;
	value: string;
	/** With `options` for choices that belong together. */
	all: Described[] | { label: string; options: Described[] }[];
	onChange: (value: string) => void;
}) {
	const { contains } = useFilter({ sensitivity: "base" });
	const item = (o: Described) => (
		<SelectItem key={o.value} id={o.value} textValue={o.label}>
			{o.about ? (
				<Item size="xs" className="p-0">
					<ItemContent>
						<ItemTitle>{o.label}</ItemTitle>
						<ItemDescription>{o.about}</ItemDescription>
					</ItemContent>
				</Item>
			) : (
				o.label
			)}
		</SelectItem>
	);
	const groups = all.filter((g) => "options" in g && g.options.length > 0) as { label: string; options: Described[] }[];
	const single = all.filter((o) => "value" in o);
	return (
		<Field label={label} hint={hint}>
			{(id) => (
				<Select
					aria-label={label}
					className="w-full"
					value={value}
					onChange={(key) => key !== null && onChange(String(key))}
				>
					<SelectTrigger id={id} className={cn(single.some((o) => o.about) && "data-[size=default]:h-auto")}>
						<SelectValue />
					</SelectTrigger>
					<Autocomplete filter={contains}>
						<SelectPopover className="flex flex-col">
							<SelectInput aria-label={say().find} />
							<SelectList renderEmptyState={() => <SelectEmpty>{say().nothingFound}</SelectEmpty>}>
								{single.length > 0 && <SelectGroup aria-label={label}>{single.map(item)}</SelectGroup>}
								{groups.map((g) => (
									<SelectGroup key={g.label}>
										<SelectLabel>{g.label}</SelectLabel>
										{g.options.map(item)}
									</SelectGroup>
								))}
							</SelectList>
						</SelectPopover>
					</Autocomplete>
				</Select>
			)}
		</Field>
	);
}

/** Several of a few choices, as buttons that stay pressed. */
export function Choices<T extends string | number>({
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
		<Field label={label} several>
			{() => (
				<ToggleGroup
					aria-label={label}
					className="flex-wrap"
					variant="outline"
					size="sm"
					selectionMode="multiple"
					selectedKeys={chosen}
					onSelectionChange={(keys) => onChange([...keys] as T[])}
				>
					{all.map(({ value, label: name }) => (
						<ToggleGroupItem key={value} id={value}>
							{name}
						</ToggleGroupItem>
					))}
				</ToggleGroup>
			)}
		</Field>
	);
}

/** The button that sends a form. Turns while it is under way. */
export const Save = ({ busy, children }: { busy: boolean; children?: ReactNode }) => (
	<Button type="submit" className="self-start" isDisabled={busy}>
		{busy && <Spinner aria-hidden data-icon="inline-start" />}
		{children ?? say().save}
	</Button>
);

/** Asks once more before something is gone for good. */
export function RemoveButton({ disabled, onRemove }: { disabled: boolean; onRemove: () => void }) {
	const [asked, setAsked] = useState(false);
	if (!asked)
		return (
			<Button size="sm" variant="ghost" isDisabled={disabled} onPress={() => setAsked(true)}>
				{say().remove}
			</Button>
		);
	return (
		<>
			<Button size="sm" variant="destructive" isDisabled={disabled} onPress={onRemove}>
				{say().removeForGood}
			</Button>
			<Button size="sm" variant="ghost" autoFocus onPress={() => setAsked(false)}>
				{say().cancel}
			</Button>
		</>
	);
}

export const Section = ({ title, children }: { title: string; children: ReactNode }) => (
	<section className="flex flex-col gap-2 pt-3 text-sm">
		<h2 className="font-medium text-muted-foreground">{title}</h2>
		{children}
	</section>
);
