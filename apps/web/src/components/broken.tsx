import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { say } from "@/i18n/say";

type Props = { children: ReactNode /** Going elsewhere gives the next page a chance. */; at?: string };

/** Without this, a mistake in one page leaves nothing on the screen at all. React has only a class for it. */
export class Broken extends Component<Props, { error: unknown }> {
	override state = { error: undefined as unknown };

	static getDerivedStateFromError(error: unknown) {
		return { error: error ?? "?" };
	}

	override componentDidUpdate(before: Props) {
		if (before.at !== this.props.at && this.state.error !== undefined) this.setState({ error: undefined });
	}

	override render() {
		const { error } = this.state;
		if (error === undefined) return this.props.children;
		return (
			<div role="alert" className="mx-auto flex w-full max-w-2xl flex-col items-start gap-3 p-4 text-sm md:p-6">
				<p className="font-medium">{say().broken}</p>
				<p className="text-muted-foreground">{say().brokenHint}</p>
				<code className="max-w-full rounded-lg bg-muted px-2 py-1 text-xs break-words">{String(error)}</code>
				{/* The page itself may be what is out of date, so it is loaded anew too. */}
				<Button variant="outline" onPress={() => location.reload()}>
					{say().reload}
				</Button>
			</div>
		);
	}
}
