import { useState } from "react";
import { DayChart } from "@/components/day-chart";
import { Section } from "@/components/form";
import { Page, Problem, Quiet } from "@/components/page";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { say } from "@/i18n/say";
import { useCosts } from "@/lib/data";
import { dayName, usd, whole } from "@/lib/text";
import { cn } from "@/lib/utils";

const Tile = ({ label, value }: { label: string; value: string }) => (
	<div className="min-w-0 rounded-xl border bg-card p-3">
		<p className="text-xs text-muted-foreground">{label}</p>
		<p className="text-lg font-semibold">{value}</p>
	</div>
);

export function CostsPage() {
	const words = say().costs;
	const [count, setCount] = useState(30);
	const { data, isError, isPlaceholderData, refetch } = useCosts(count);
	const days = data?.days ?? [];
	const total = days.reduce((sum, d) => sum + d.usd, 0);
	const by = new Map<string, number>();
	for (const d of days)
		for (const [purpose, cost] of Object.entries(d.by)) by.set(purpose, (by.get(purpose) ?? 0) + cost);
	const spent = days.filter((d) => d.calls > 0).reverse();
	return (
		<Page title={say().nav.costs} note={words.note}>
			<NativeSelect aria-label={words.range} value={count} onChange={(event) => setCount(Number(event.target.value))}>
				{[7, 30, 90].map((n) => (
					<NativeSelectOption key={n} value={n}>
						{words.lastDays(n)}
					</NativeSelectOption>
				))}
			</NativeSelect>
			{isError && <Problem retry={refetch} />}
			{data && (
				<div className={cn("flex flex-col gap-3", isPlaceholderData && "opacity-60")}>
					<div className="grid grid-cols-3 gap-2">
						<Tile label={words.today} value={`${usd(days.at(-1)!.usd)} USD`} />
						<Tile label={words.lastDays(days.length)} value={`${usd(total)} USD`} />
						<Tile label={words.calls} value={whole(days.reduce((n, d) => n + d.calls, 0))} />
					</div>
					{spent.length === 0 ? (
						<Quiet>{words.none}</Quiet>
					) : (
						<>
							<Section title={words.byDay}>
								<div className="pt-10">
									<DayChart days={days} />
								</div>
							</Section>
							<Section title={words.byPurpose}>
								<table className="w-full">
									<tbody className="divide-y border-y">
										{[...by]
											.sort((a, b) => b[1] - a[1])
											.map(([purpose, cost]) => (
												<tr key={purpose}>
													<th scope="row" className="py-2 text-start font-normal">
														{words.purposes[purpose] ?? purpose}
													</th>
													<td className="py-2 text-end tabular-nums">{usd(cost)} USD</td>
													<td className="w-14 py-2 text-end text-muted-foreground tabular-nums">
														{total > 0 ? Math.round((cost / total) * 100) : 0}%
													</td>
												</tr>
											))}
									</tbody>
								</table>
							</Section>
							<details className="pt-3 text-sm">
								<summary className="cursor-pointer text-muted-foreground">{words.table}</summary>
								<table className="mt-2 w-full">
									<thead className="text-xs text-muted-foreground">
										<tr>
											<th className="py-1 text-start font-normal">{words.day}</th>
											<th className="py-1 text-end font-normal">{words.calls}</th>
											<th className="py-1 text-end font-normal">USD</th>
										</tr>
									</thead>
									<tbody className="divide-y border-y tabular-nums">
										{spent.map((d) => (
											<tr key={d.day}>
												<td className="py-1.5">{dayName(d.day)}</td>
												<td className="py-1.5 text-end">{d.calls}</td>
												<td className="py-1.5 text-end">{usd(d.usd)}</td>
											</tr>
										))}
									</tbody>
								</table>
							</details>
						</>
					)}
				</div>
			)}
		</Page>
	);
}
