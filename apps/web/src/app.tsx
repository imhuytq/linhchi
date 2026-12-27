import {
	BrainIcon,
	CalendarClockIcon,
	ChevronRightIcon,
	CoinsIcon,
	FolderIcon,
	HouseIcon,
	type LucideIcon,
	MenuIcon,
	MessageSquareIcon,
	PlugIcon,
	SettingsIcon,
	ShieldCheckIcon,
	TerminalIcon,
} from "lucide-react";
import { Link, Navigate, NavLink, Route, Routes, useLocation } from "react-router";
import { Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { say, speak } from "@/i18n/say";
import { useApprovals, useConnected, useDesk, useEvents, useSession } from "@/lib/data";
import { cn } from "@/lib/utils";
import { Approvals } from "@/pages/approvals";
import { Chats } from "@/pages/chats";
import { ConnectionsPage } from "@/pages/connections";
import { CostsPage } from "@/pages/costs";
import { MemoryPage } from "@/pages/memory";
import { SchedulesPage } from "@/pages/schedules";
import { ScriptsPage } from "@/pages/scripts";
import { SettingsPage } from "@/pages/settings";
import { SignIn } from "@/pages/sign-in";
import { Today } from "@/pages/today";
import { Topic, Work } from "@/pages/work";

type Words = ReturnType<typeof say>;
/** Beside the daily ones on a computer, behind "More" on a phone. */
const MORE: { to: string; icon: LucideIcon; name: keyof Words["nav"] }[] = [
	{ to: "/schedules", icon: CalendarClockIcon, name: "schedules" },
	{ to: "/memory", icon: BrainIcon, name: "memory" },
	{ to: "/scripts", icon: TerminalIcon, name: "scripts" },
	{ to: "/costs", icon: CoinsIcon, name: "costs" },
	{ to: "/connections", icon: PlugIcon, name: "connections" },
	{ to: "/settings", icon: SettingsIcon, name: "settings" },
];

const More = () => (
	<Page title={say().nav.more}>
		<ul className="divide-y border-y">
			{MORE.map(({ to, icon: Icon, name }) => (
				<li key={to}>
					<Link to={to} className="flex items-center gap-3 px-1 py-3">
						<Icon className="size-5 text-muted-foreground" aria-hidden />
						<span className="flex-1">{say().nav[name]}</span>
						<ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
					</Link>
				</li>
			))}
		</ul>
	</Page>
);

function Tab({
	to,
	icon: Icon,
	label,
	count,
	on,
	className,
}: {
	to: string;
	icon: LucideIcon;
	label: string;
	count?: number;
	/** Also lit for pages that are reached through it. */
	on?: boolean;
	className?: string;
}) {
	return (
		<NavLink
			to={to}
			end={to === "/"}
			className={({ isActive }) =>
				cn(
					"relative flex flex-1 flex-col items-center gap-1 rounded-lg px-1 py-2 text-xs whitespace-nowrap text-muted-foreground hover:text-foreground md:flex-none md:flex-row md:gap-3 md:px-3 md:text-sm",
					(isActive || on) && "font-medium text-foreground md:bg-sidebar-accent",
					className,
				)
			}
		>
			<Icon className="size-5 md:size-4" aria-hidden />
			{label}
			{!!count && (
				<span className="absolute start-1/2 top-1 ms-2 rounded-full bg-primary px-1.5 text-[11px] text-primary-foreground tabular-nums md:static md:ms-auto">
					{count}
				</span>
			)}
		</NavLink>
	);
}

function Shell({ assistant }: { assistant: string }) {
	const { nav, offline } = say();
	useEvents(true);
	const connected = useConnected();
	const { pathname } = useLocation();
	const approvals = useApprovals().data?.length ?? 0;
	const requests = useDesk().data?.requests.filter((r) => r.waitsOn === "owner" || r.drafts.length > 0).length ?? 0;
	return (
		<div className="flex h-dvh flex-col-reverse md:flex-row">
			<nav
				aria-label={nav.main}
				className="flex gap-1 border-t bg-sidebar p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:w-48 md:flex-col md:border-e md:border-t-0"
			>
				<p className="hidden px-3 py-2 font-medium md:block">{assistant}</p>
				<Tab to="/" icon={HouseIcon} label={nav.today} count={requests + approvals} />
				<Tab to="/work" icon={FolderIcon} label={nav.work} />
				<Tab to="/chat" icon={MessageSquareIcon} label={nav.chat} />
				<Tab to="/approvals" icon={ShieldCheckIcon} label={nav.approvals} count={approvals} />
				<Tab
					to="/more"
					icon={MenuIcon}
					label={nav.more}
					on={MORE.some((m) => m.to === pathname)}
					className="md:hidden"
				/>
				{MORE.map(({ name, ...m }, i) => (
					<Tab key={m.to} {...m} label={nav[name]} className={cn("hidden md:flex", i === 0 && "md:mt-4")} />
				))}
			</nav>
			<main className="relative flex min-h-0 min-w-0 flex-1 flex-col">
				{!connected && (
					<p role="status" className="bg-muted px-4 py-1.5 text-center text-xs">
						{offline}
					</p>
				)}
				<div className="flex min-h-0 flex-1">
					<Routes>
						<Route path="/" element={<Today />} />
						<Route path="/work" element={<Work />} />
						<Route path="/work/:id" element={<Topic />} />
						<Route path="/chat" element={<Chats />} />
						<Route path="/chat/:id" element={<Chats />} />
						<Route path="/approvals" element={<Approvals />} />
						<Route path="/schedules" element={<SchedulesPage />} />
						<Route path="/memory" element={<MemoryPage />} />
						<Route path="/scripts" element={<ScriptsPage />} />
						<Route path="/costs" element={<CostsPage />} />
						<Route path="/connections" element={<ConnectionsPage />} />
						<Route path="/settings" element={<SettingsPage />} />
						<Route path="/more" element={<More />} />
						<Route path="*" element={<Navigate to="/" replace />} />
					</Routes>
				</div>
			</main>
		</div>
	);
}

export function App() {
	const { data: session, isError, refetch } = useSession();
	if (isError && !session)
		return (
			<main className="flex min-h-dvh flex-col items-center justify-center gap-3 text-sm">
				{say().noServer}
				<Button variant="outline" onClick={() => refetch()}>
					{say().retry}
				</Button>
			</main>
		);
	if (!session) return null;
	// A new key draws everything anew, in the new words.
	const key = speak(session);
	return session.profile ? (
		<Shell key={key} assistant={session.profile.assistant} />
	) : (
		<SignIn key={key} by={session.by} />
	);
}
