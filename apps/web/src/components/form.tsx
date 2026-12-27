import { type ReactNode, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { say } from "@/i18n/say";
import { ApiError } from "@/lib/api";
import { useChange } from "@/lib/data";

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

/** `children` gets the id that ties the label to its input. */
export function Field({
	label,
	hint,
	children,
}: {
	label: string;
	hint?: string;
	children: (id: string) => ReactNode;
}) {
	const id = useId();
	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			<label htmlFor={id} className="font-medium">
				{label}
			</label>
			{children(id)}
			{hint && <p className="text-xs text-muted-foreground">{hint}</p>}
		</div>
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

/** Asks once more before something is gone for good. */
export function RemoveButton({ disabled, onRemove }: { disabled: boolean; onRemove: () => void }) {
	const [asked, setAsked] = useState(false);
	if (!asked)
		return (
			<Button size="sm" variant="ghost" disabled={disabled} onClick={() => setAsked(true)}>
				{say().remove}
			</Button>
		);
	return (
		<>
			<Button size="sm" variant="destructive" disabled={disabled} onClick={onRemove}>
				{say().removeForGood}
			</Button>
			<Button size="sm" variant="ghost" autoFocus onClick={() => setAsked(false)}>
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
