import { type FormEvent, type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Field } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { say } from "@/i18n/say";
import { ApiError } from "@/lib/api";
import { type TopicInfo, useSaveTopic } from "@/lib/data";

/** The name of a channel and the sentence that says what belongs there. Without `topic`: for a new one. */
export function ChannelForm({
	topic,
	onDone,
	children,
}: {
	topic?: TopicInfo;
	onDone: (id: number) => void;
	children?: ReactNode;
}) {
	const words = say().channels;
	const [title, setTitle] = useState(topic?.title ?? "");
	const [about, setAbout] = useState(topic?.about ?? "");
	const save = useSaveTopic();
	const submit = (event: FormEvent) => {
		event.preventDefault();
		save.mutate(
			{ ...(topic ? { id: topic.id } : {}), title: title.trim(), about: about.trim() },
			{
				onSuccess: onDone,
				onError: (error) =>
					toast.error(error instanceof ApiError && error.status === 409 ? words.taken : say().notSaved),
			},
		);
	};
	return (
		<form onSubmit={submit} className="flex flex-col gap-4 text-sm">
			<Field label={words.name}>
				{(id) => (
					<Input id={id} required maxLength={60} value={title} onChange={(event) => setTitle(event.target.value)} />
				)}
			</Field>
			<Field label={words.about} hint={words.aboutHint}>
				{(id) => (
					<Textarea
						id={id}
						maxLength={300}
						placeholder={words.aboutExample}
						value={about}
						onChange={(event) => setAbout(event.target.value)}
					/>
				)}
			</Field>
			<div className="flex flex-wrap gap-2">
				<Button type="submit" size="sm" isDisabled={save.isPending || !title.trim()}>
					{topic ? say().save : words.make}
				</Button>
				{children}
			</div>
		</form>
	);
}
