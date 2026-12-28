import {
	BrainIcon,
	CalendarClockIcon,
	CoinsIcon,
	type LucideIcon,
	MessagesSquareIcon,
	PauseIcon,
	PlugIcon,
	PlusIcon,
	SettingsIcon,
	TerminalIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router";
import { Broken } from "@/components/broken";
import { useSave } from "@/components/form";
import { Problem } from "@/components/page";
import { Button } from "@/components/ui/button";
import { say, speak } from "@/i18n/say";
import { useApprovals, useConnected, useDesk, useEvents, usePause, useSession, useTopics } from "@/lib/data";
import { when } from "@/lib/text";
import { cn } from "@/lib/utils";
import { useWide } from "@/lib/wide";
import { Back, ChannelLink, ChannelPage, EverythingPage, isMine, NewChannelPage, Proposal } from "@/pages/channel";
import { OtherPage, OthersPage, useOthers } from "@/pages/chats";
import { ConnectionsPage } from "@/pages/connections";
import { CostsPage } from "@/pages/costs";
import { MemoryPage } from "@/pages/memory";
import { SchedulesPage } from "@/pages/schedules";
import { ScriptsPage } from "@/pages/scripts";
import { SettingsPage } from "@/pages/settings";
import { SignIn } from "@/pages/sign-in";

type Words = ReturnType<typeof say>;
const MORE: { to: string; icon: LucideIcon; name: Exclude<keyof Words["nav"], "main" | "others" | "back"> }[] = [
	{ to: "/schedules", icon: CalendarClockIcon, name: "schedules" },
	{ to: "/memory", icon: BrainIcon, name: "memory" },
	{ to: "/scripts", icon: TerminalIcon, name: "scripts" },
	{ to: "/costs", icon: CoinsIcon, name: "costs" },
	{ to: "/connections", icon: PlugIcon, name: "connections" },
	{ to: "/settings", icon: SettingsIcon, name: "settings" },
];

const Item = ({ to, icon: Icon, children }: { to: string; icon: LucideIcon; children: ReactNode }) => (
	<NavLink
		to={to}
		className={({ isActive }) =>
			cn(
				"flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-muted-foreground hover:text-foreground md:py-1.5",
				isActive && "font-medium text-foreground md:bg-sidebar-accent",
			)
		}
	>
		<Icon className="size-4" aria-hidden />
		{children}
	</NavLink>
);
const Heading = ({ children }: { children: ReactNode }) => (
	<h2 className="px-3 pt-5 pb-1 text-xs font-medium text-muted-foreground">{children}</h2>
);

/** Stops all that the owner did not start. How to go on is said above every page then. */
function PauseButton() {
	const words = say().pause;
	const { data } = usePause();
	const { save, busy } = useSave();
	if (!data || data.since) return null;
	return (
		<Button
			variant="ghost"
			className="h-auto justify-start gap-3 border-0 px-3 py-2.5 font-normal text-muted-foreground md:py-1.5"
			isDisabled={busy}
			onPress={() => save("/pause", { on: true }, undefined, words.paused)}
		>
			<PauseIcon className="size-4" aria-hidden />
			{words.all}
		</Button>
	);
}

function Paused() {
	const words = say().pause;
	const { data } = usePause();
	const { save, busy } = useSave();
	if (!data?.since) return null;
	return (
		<div
			role="status"
			className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-muted px-4 py-1.5 text-xs"
		>
			<span>{words.since(when(data.since))}</span>
			<Button
				size="xs"
				variant="outline"
				isDisabled={busy}
				onPress={() => save("/pause", { on: false }, undefined, words.resumed)}
			>
				{words.resume}
			</Button>
		</div>
	);
}

/** The channels, and below them everything that is set up now and then. */
function List({ assistant }: { assistant: string }) {
	const { nav, channels: words, chat } = say();
	const { data, isError, refetch } = useTopics();
	const requests = useDesk().data?.requests.filter(isMine) ?? [];
	const approvals = useApprovals().data ?? [];
	const others = useOthers();
	const link = (t: NonNullable<typeof data>["topics"][number]) => {
		const open =
			requests.filter((r) => r.topic === t.id).length + approvals.filter((a) => a.thread === t.thread).length;
		return <ChannelLink key={t.id} to={`/c/${t.id}`} title={t.title} open={open} news={t.news} />;
	};
	const closed = data?.topics.filter((t) => t.closed) ?? [];
	const open = data?.topics.filter((t) => !t.closed) ?? [];
	return (
		<nav
			aria-label={nav.main}
			className="flex min-h-0 w-full flex-1 flex-col overflow-y-auto bg-sidebar p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:w-60 md:flex-none md:border-e"
		>
			<p className="px-3 py-2 font-medium">{assistant}</p>
			<ChannelLink
				to="/main"
				title={words.everything}
				open={requests.length + approvals.length}
				news={data?.main.news ?? 0}
			/>
			<Heading>{words.title}</Heading>
			{isError && !data && <Problem retry={refetch} />}
			{open.map(link)}
			{data && open.length === 0 && <p className="px-3 py-1 text-xs text-muted-foreground">{words.none}</p>}
			{data?.proposals.map((idea) => (
				<Proposal key={idea.id} idea={idea} />
			))}
			<Item to="/new" icon={PlusIcon}>
				{words.add}
			</Item>
			{closed.length > 0 && (
				<details className="text-muted-foreground">
					<summary className="cursor-pointer rounded-lg px-3 py-2.5 text-xs hover:text-foreground md:py-1.5">
						{words.closedOnes(closed.length)}
					</summary>
					{closed.map(link)}
				</details>
			)}
			<Heading>{nav.others}</Heading>
			{MORE.map(({ to, icon, name }) => (
				<Item key={to} to={to} icon={icon}>
					{nav[name]}
				</Item>
			))}
			{others.length > 0 && (
				<Item to="/chat" icon={MessagesSquareIcon}>
					{chat.old}
				</Item>
			)}
			<PauseButton />
		</nav>
	);
}

function Shell({ assistant }: { assistant: string }) {
	useEvents(true);
	const connected = useConnected();
	const wide = useWide();
	const { pathname } = useLocation();
	const isList = !wide && pathname === "/";
	// These have the way back in their own first line.
	const hasBack = pathname === "/main" || /^\/(c|chat)\/./.test(pathname);
	return (
		<div className="flex h-dvh flex-col">
			{!connected && (
				<p role="status" className="bg-muted px-4 py-1.5 text-center text-xs">
					{say().offline}
				</p>
			)}
			<Paused />
			<div className="flex min-h-0 flex-1">
				{(wide || isList) && <List assistant={assistant} />}
				{!isList && (
					<main className="flex min-h-0 min-w-0 flex-1 flex-col">
						{!wide && !hasBack && (
							<div className="border-b px-4 py-2">
								<Back />
							</div>
						)}
						<div className="flex min-h-0 flex-1">
							<Broken at={pathname}>
								<Routes>
									{["/", "/main"].map((path) => (
										<Route key={path} path={path} element={<EverythingPage />} />
									))}
									<Route path="/c/:id" element={<ChannelPage />} />
									<Route path="/new" element={<NewChannelPage />} />
									<Route path="/chat" element={<OthersPage />} />
									<Route path="/chat/:id" element={<OtherPage />} />
									<Route path="/schedules" element={<SchedulesPage />} />
									<Route path="/memory" element={<MemoryPage />} />
									<Route path="/scripts" element={<ScriptsPage />} />
									<Route path="/costs" element={<CostsPage />} />
									<Route path="/connections" element={<ConnectionsPage />} />
									<Route path="/settings" element={<SettingsPage />} />
									<Route path="*" element={<Navigate to="/" replace />} />
								</Routes>
							</Broken>
						</div>
					</main>
				)}
			</div>
		</div>
	);
}

export function App() {
	const { data: session, isError, refetch } = useSession();
	if (isError && !session)
		return (
			<main className="flex min-h-dvh flex-col items-center justify-center gap-3 text-sm">
				{say().noServer}
				<Button variant="outline" onPress={() => refetch()}>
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
