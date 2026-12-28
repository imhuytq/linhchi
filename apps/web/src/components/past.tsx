import type { ReactNode } from "react";
import {
	Trace,
	TraceCollapsible,
	TraceCollapsibleContent,
	TraceCollapsibleTrigger,
	TraceIcon,
	TraceLine,
	TraceTitle,
} from "@/components/ui/trace";

/** One line about something that is over, which opens to what there was to see. */
export const Past = ({ icon, title, children }: { icon: ReactNode; title: ReactNode; children: ReactNode }) => (
	<Trace>
		<TraceCollapsible>
			<TraceCollapsibleTrigger>
				<TraceLine>
					<TraceIcon>{icon}</TraceIcon>
					<TraceTitle className="outside text-start">{title}</TraceTitle>
				</TraceLine>
			</TraceCollapsibleTrigger>
			<TraceCollapsibleContent>
				<div className="flex flex-col gap-2 ps-6 text-xs">{children}</div>
			</TraceCollapsibleContent>
		</TraceCollapsible>
	</Trace>
);
