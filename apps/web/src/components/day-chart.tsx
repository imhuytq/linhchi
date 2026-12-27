import { type KeyboardEvent, type PointerEvent, useState } from "react";
import { say } from "@/i18n/say";
import type { CostInfo } from "@/lib/data";
import { dayName, usd } from "@/lib/text";
import { cn } from "@/lib/utils";

/** The next round number: 0.03 → 0.05, 1.2 → 2. */
function roundUp(value: number): number {
	const unit = 10 ** Math.floor(Math.log10(value));
	return [1, 2, 5, 10].map((n) => n * unit).find((n) => n >= value * 0.999)!;
}

/** What each day cost. One day is read out at a time: under the pointer, or with the arrow keys. */
export function DayChart({ days }: { days: CostInfo["days"] }) {
	const [active, setActive] = useState<number>();
	const highest = Math.max(...days.map((d) => d.usd));
	if (highest === 0) return null;
	const top = roundUp(highest);
	const last = days.length - 1;
	const shown = active === undefined ? undefined : days[active];
	const point = (event: PointerEvent<HTMLDivElement>) => {
		const box = event.currentTarget.getBoundingClientRect();
		setActive(Math.min(last, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * days.length))));
	};
	const step = (event: KeyboardEvent) => {
		const by = { ArrowLeft: -1, ArrowRight: 1, Home: -days.length, End: days.length }[event.key];
		if (by === undefined) return;
		event.preventDefault();
		setActive((i) => Math.min(last, Math.max(0, (i ?? last) + by)));
	};
	return (
		<figure className="flex gap-2 text-xs text-muted-foreground">
			<div className="flex h-40 flex-col justify-between text-end tabular-nums" aria-hidden>
				{[top, top / 2, 0].map((v) => (
					<span key={v} className="-my-2 leading-4">
						{usd(v)}
					</span>
				))}
			</div>
			<div className="min-w-0 flex-1">
				<div
					role="slider"
					tabIndex={0}
					aria-label={say().costs.chart}
					aria-valuemin={0}
					aria-valuemax={last}
					aria-valuenow={active ?? last}
					aria-valuetext={`${dayName(days[active ?? last]!.day)}: ${usd(days[active ?? last]!.usd)} USD`}
					className="relative h-40 touch-pan-y rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
					onPointerMove={point}
					onPointerDown={point}
					onPointerLeave={() => setActive(undefined)}
					onFocus={() => setActive((i) => i ?? last)}
					onBlur={() => setActive(undefined)}
					onKeyDown={step}
				>
					{[0, 50, 100].map((at) => (
						<div key={at} className="absolute inset-x-0 border-t" style={{ bottom: `${at}%` }} />
					))}
					<div className="absolute inset-0 flex items-end">
						{days.map((d, i) => (
							<div key={d.day} className="flex h-full min-w-0 flex-1 items-end justify-center px-px">
								<div
									className={cn(
										"w-full max-w-6 rounded-t-[4px] bg-primary",
										active !== undefined && active !== i && "opacity-50",
									)}
									style={{ height: `${(d.usd / top) * 100}%`, minHeight: d.usd > 0 ? 2 : 0 }}
								/>
							</div>
						))}
					</div>
					{shown && active !== undefined && (
						<div
							className="pointer-events-none absolute bottom-full z-10 mb-1 rounded-lg border bg-popover px-2.5 py-1.5 whitespace-nowrap text-popover-foreground shadow-sm"
							style={
								active < days.length / 2
									? { left: `${(active / days.length) * 100}%` }
									: { right: `${((last - active) / days.length) * 100}%` }
							}
						>
							<p className="text-sm font-medium">{usd(shown.usd)} USD</p>
							<p className="text-muted-foreground">
								{dayName(shown.day)} · {say().costs.callCount(shown.calls)}
							</p>
						</div>
					)}
				</div>
				<div className="flex justify-between pt-1.5" aria-hidden>
					<span>{dayName(days[0]!.day)}</span>
					<span>{say().costs.today}</span>
				</div>
			</div>
		</figure>
	);
}
