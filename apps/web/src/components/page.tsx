import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { say } from "@/i18n/say";

export function Page({ title, note, children }: { title?: string; note?: string; children: ReactNode }) {
	return (
		<div className="min-w-0 flex-1 overflow-y-auto">
			<div className="mx-auto flex max-w-2xl flex-col gap-3 p-4 md:p-6">
				{title && (
					<header className="pb-1">
						<h1 className="outside text-xl font-medium">{title}</h1>
						{note && <p className="outside text-sm text-muted-foreground">{note}</p>}
					</header>
				)}
				{children}
			</div>
		</div>
	);
}

export const Quiet = ({ children }: { children: ReactNode }) => (
	<p className="py-6 text-sm text-muted-foreground">{children}</p>
);

export const Problem = ({ retry }: { retry: () => unknown }) => (
	<div className="flex items-center gap-3 text-sm">
		{say().notLoaded}
		<Button size="sm" variant="outline" onClick={() => retry()}>
			{say().retry}
		</Button>
	</div>
);
