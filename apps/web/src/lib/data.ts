import type {
	AccountInfo,
	ApprovalInfo,
	ClosedRequest,
	CostInfo,
	DeskButton,
	DeskInfo,
	HeardList,
	MemoryInfo,
	MessageList,
	ModelsInfo,
	PauseInfo,
	PluginInfo,
	ProfileInfo,
	ScheduleInfo,
	ScriptInfo,
	ServerEvent,
	SessionInfo,
	SettingsInfo,
	SkillsInfo,
	ThreadList,
	TopicList,
} from "@linhchi/api";
import {
	type InfiniteData,
	keepPreviousData,
	QueryClient,
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { API, get, post, signedOut } from "./api.ts";

export type * from "@linhchi/api";

const PAGE = 50;

export const client = new QueryClient({
	defaultOptions: {
		queries: {
			// The server says when something changed.
			staleTime: Number.POSITIVE_INFINITY,
			retry: (count, error) => !signedOut(error) && count < 2,
		},
	},
});
client.getQueryCache().subscribe((event) => {
	if (event.type === "updated" && event.action.type === "error" && signedOut(event.action.error))
		void client.invalidateQueries({ queryKey: ["session"] });
});

export const useSession = () => useQuery({ queryKey: ["session"], queryFn: () => get<SessionInfo>("/session") });
export const signIn = async (token: string) => {
	await post("/session", { token });
	await client.invalidateQueries();
};

export const useDesk = () => useQuery({ queryKey: ["desk"], queryFn: () => get<DeskInfo>("/desk") });
const TOPICS = ["desk", "topics"];
/** The channels, with the main conversation. */
export const useTopics = () => useQuery({ queryKey: TOPICS, queryFn: () => get<TopicList>("/topics") });
/** What was settled or noted there; 0: in the main conversation. */
export const useRecent = (topic: number) =>
	useQuery({
		queryKey: ["desk", "recent", topic],
		queryFn: async () => (await get<{ recent: ClosedRequest[] }>(`/topics/${topic}/recent`)).recent,
	});
/** Makes a channel, or changes one. Resolves to its number. */
export const useSaveTopic = () =>
	useMutation({
		mutationFn: async ({ id, ...change }: { id?: number; title?: string; about?: string; closed?: boolean }) =>
			id === undefined
				? (await post<{ id: number }>("/topics", change)).id
				: post(`/topics/${id}`, change).then(() => id),
		onSettled: () => client.invalidateQueries({ queryKey: ["desk"] }),
	});
/** The owner sees this conversation, so nothing in it is new any more. */
export const markSeen = (thread: string) =>
	post(`/threads/${thread}/seen`)
		.then(() => client.invalidateQueries({ queryKey: TOPICS }))
		.catch(() => {});
export const useChoices = (request: number, enabled: boolean) =>
	useQuery({
		queryKey: ["desk", "choices", request],
		queryFn: async () => (await get<{ choices: DeskButton[] }>(`/requests/${request}/choices`)).choices,
		enabled,
	});
export const useApprovals = () =>
	useQuery({
		queryKey: ["approvals"],
		queryFn: async () => (await get<{ approvals: ApprovalInfo[] }>("/approvals")).approvals,
	});
/** What became of the latest; without `thread` in every conversation. */
export const useAnswered = (thread?: string) =>
	useQuery({
		queryKey: ["approvals", "answered", thread ?? ""],
		queryFn: async () =>
			(await get<{ approvals: ApprovalInfo[] }>(`/approvals/answered${thread ? `?thread=${thread}` : ""}`)).approvals,
	});
export const useDiff = (approval: string, enabled: boolean) =>
	useQuery({
		queryKey: ["diff", approval],
		queryFn: async () => (await get<{ diff: string }>(`/approvals/${approval}/diff`)).diff,
		enabled,
	});
export const useThreads = () => useQuery({ queryKey: ["threads"], queryFn: () => get<ThreadList>("/threads") });

// What the assistant may change while working in a chat, or on its own. Fetched again when such a screen opens and after
// each run, and now and then where time alone changes it.
const MANAGED = "managed";
const useManaged = <T>(name: string, path: string, everyMs?: number) =>
	useQuery({
		queryKey: [MANAGED, name],
		queryFn: () => get<T>(path),
		staleTime: 0,
		...(everyMs ? { refetchInterval: everyMs } : {}),
	});
export const useSchedules = () => useManaged<{ schedules: ScheduleInfo[] }>("schedules", "/schedules", 15_000);
export const useMemory = () => useManaged<MemoryInfo>("memory", "/memory");
/** What others said; `find` narrows it down. */
export const useHeard = (find: string) =>
	useQuery({
		queryKey: [MANAGED, "heard", find],
		queryFn: () => get<HeardList>(`/heard?q=${encodeURIComponent(find)}`),
		staleTime: 0,
		placeholderData: keepPreviousData,
	});
export const useScripts = () => useManaged<{ scripts: ScriptInfo[] }>("scripts", "/scripts");
export const useSkills = () => useManaged<SkillsInfo>("skills", "/skills");
export const useScript = (name: string) => useManaged<{ code: string }>(`script ${name}`, `/scripts/${name}`);
export const useSettings = () => useManaged<SettingsInfo>("settings", "/settings");
export const useAccounts = () => useManaged<{ accounts: AccountInfo[] }>("accounts", "/accounts", 15_000);
export const usePlugins = () => useManaged<{ plugins: PluginInfo[] }>("plugins", "/plugins");
export const useModels = () => useManaged<ModelsInfo>("models", "/models");
export const usePause = () => useManaged<PauseInfo>("pause", "/pause");
export const useProfile = () => useManaged<ProfileInfo>("profile", "/profile");
export const useCosts = (days: number) =>
	useQuery({
		queryKey: [MANAGED, "costs", days],
		queryFn: () => get<CostInfo>(`/costs?days=${days}`),
		staleTime: 0,
		placeholderData: keepPreviousData,
	});
/** Sends one change of any of these. */
export const useChange = () =>
	useMutation({
		mutationFn: ({ path, body }: { path: string; body?: object }) => post(path, body),
		onSettled: () => client.invalidateQueries({ queryKey: [MANAGED] }),
	});

const messagesKey = (thread: string) => ["messages", thread];
export function useMessages(thread: string) {
	const query = useInfiniteQuery({
		queryKey: messagesKey(thread),
		queryFn: ({ pageParam }) =>
			get<MessageList>(`/threads/${thread}/messages?limit=${PAGE}${pageParam ? `&before=${pageParam}` : ""}`),
		initialPageParam: 0,
		getNextPageParam: (last) => (last.messages.length === PAGE ? last.messages[0]!.id : undefined),
	});
	const pages = query.data?.pages ?? [];
	return {
		...query,
		messages: pages.flatMap((_, i) => pages[pages.length - 1 - i]!.messages),
		queued: pages[0]?.queued ?? [],
		running: pages[0]?.running ?? false,
	};
}

/** Presses a button of a request or a draft. Resolves to what to tell the owner. */
export const usePress = () =>
	useMutation({
		mutationFn: async (data: string) => (await post<{ said: string }>("/desk/press", { data })).said,
		onSettled: (_said, _error, data) =>
			client.invalidateQueries({ queryKey: [data.startsWith("habit:") ? MANAGED : "desk"] }),
	});
export const useSendDraft = () =>
	useMutation({
		mutationFn: async (draft: { id: number; text: string }) =>
			(await post<{ said: string }>(`/drafts/${draft.id}/send`, { text: draft.text })).said,
		onSettled: () => client.invalidateQueries({ queryKey: ["desk"] }),
	});
export const useDecide = () =>
	useMutation({
		mutationFn: (answer: { id: string; approve: boolean }) =>
			post<{ outcome: "ok" }>(`/approvals/${answer.id}`, { approve: answer.approve }),
		onSettled: () => client.invalidateQueries({ queryKey: ["approvals"] }),
	});

export interface Outgoing {
	thread: string;
	text: string;
	/** The same for every attempt to send this message, so it arrives once. */
	key: string;
	/** The request it is about. */
	request?: number | undefined;
}
export const useSend = () => {
	const cache = useQueryClient();
	return useMutation({
		mutationFn: async ({ thread, text, key, request }: Outgoing) => {
			await post(`/threads/${thread}/messages`, { text, key, ...(request ? { request } : {}) });
			await cache.invalidateQueries({ queryKey: messagesKey(thread) });
			// Writing in a closed channel opens it again.
			for (const key of [["threads"], TOPICS]) void cache.invalidateQueries({ queryKey: key });
		},
	});
};
export const stopThread = (thread: string) => post(`/threads/${thread}/stop`);

// What is being written right now, by conversation. Kept until the finished message has been fetched.

const live = new Map<string, string>();
const watchers = new Set<() => void>();
let connected = true;
const tell = () => {
	for (const watcher of watchers) watcher();
};
const watch = (watcher: () => void) => {
	watchers.add(watcher);
	return () => watchers.delete(watcher);
};
export const useLive = (thread: string) => useSyncExternalStore(watch, () => live.get(thread) ?? "");
export const useConnected = () => useSyncExternalStore(watch, () => connected);

/** Follows the server and fetches again what it says has changed. */
export function useEvents(on: boolean): void {
	useEffect(() => {
		if (!on) return;
		let source: EventSource;
		let retry: ReturnType<typeof setTimeout>;
		const ended = new Set<string>();
		const state = (now: boolean) => {
			connected = now;
			tell();
		};
		const refetchMessages = async (thread: string) => {
			await client.invalidateQueries({ queryKey: messagesKey(thread) });
			if (ended.delete(thread) && live.delete(thread)) tell();
		};
		const on_ = {
			message: (e: ServerEvent & { type: "message" }) => {
				void refetchMessages(e.thread);
				for (const key of [["threads"], TOPICS]) void client.invalidateQueries({ queryKey: key });
			},
			live: (e: ServerEvent & { type: "live" }) => {
				if (e.text === null) {
					ended.add(e.thread);
					return;
				}
				ended.delete(e.thread);
				live.set(e.thread, e.text);
				tell();
			},
			run: (e: ServerEvent & { type: "run" }) => {
				client.setQueryData<InfiniteData<MessageList>>(messagesKey(e.thread), (data) =>
					data ? { ...data, pages: data.pages.map((p) => ({ ...p, running: e.running })) } : data,
				);
				if (!e.running) {
					ended.add(e.thread);
					void client.invalidateQueries({ queryKey: [MANAGED] });
				}
				void refetchMessages(e.thread);
			},
			approval: () => {
				void client.invalidateQueries({ queryKey: ["approvals"] });
				void client.invalidateQueries({ queryKey: ["threads"] });
			},
			desk: () => void client.invalidateQueries({ queryKey: ["desk"] }),
			accounts: () => {
				for (const key of [MANAGED, "desk", "threads"]) void client.invalidateQueries({ queryKey: [key] });
			},
		};
		const open = () => {
			source = new EventSource(`${API}/events`, { withCredentials: true });
			source.addEventListener("ready", () => {
				live.clear();
				state(true);
				// Whatever changed while nobody listened.
				void client.invalidateQueries({ predicate: (query) => query.queryKey[0] !== "session" });
			});
			for (const [type, handle] of Object.entries(on_))
				source.addEventListener(type, (event) => handle(JSON.parse((event as MessageEvent<string>).data)));
			source.onerror = () => {
				state(false);
				// The browser tries again by itself unless the server refused.
				if (source.readyState !== EventSource.CLOSED) return;
				void client.invalidateQueries({ queryKey: ["session"] });
				retry = setTimeout(open, 5000);
			};
		};
		open();
		return () => {
			clearTimeout(retry);
			source.close();
		};
	}, [on]);
}
