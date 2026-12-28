import { type Api, createProvider, type Model, type Provider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

/** A server of the owner that speaks like OpenAI: vLLM, SGLang, llama.cpp, Ollama, LM Studio and others. */
export const OWN = "own";
/** The persona and the tools alone take several thousand tokens. */
export const LEAST_CONTEXT = 32_000;

export interface OwnModel {
	id: string;
	address: string;
	/** How many tokens it takes in at once. */
	context: number;
}

export const ownModel = ({ id, address, context }: OwnModel): Model<Api> =>
	({
		id,
		name: id,
		api: "openai-completions",
		provider: OWN,
		baseUrl: address,
		// Such a server decides by itself whether its model thinks first.
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: context,
		maxTokens: 16_000,
		compat: {
			supportsStore: false,
			supportsDeveloperRole: false,
			supportsReasoningEffort: false,
			maxTokensField: "max_tokens",
		},
	}) satisfies Model<"openai-completions">;

export const ownProvider = (model?: OwnModel): Provider =>
	createProvider({
		id: OWN,
		name: OWN,
		auth: { apiKey: { name: OWN, resolve: async () => ({ auth: {} }) } },
		models: model ? [ownModel(model)] : [],
		api: { "openai-completions": openAICompletionsApi() },
	});

/** The address as people paste it. */
export const trimAddress = (address: string) =>
	address.replace(/\/+$/, "").replace(/\/(chat\/completions|models)$/, "");

export interface Served {
	id: string;
	/** Told by vLLM and SGLang. */
	context?: number;
}

/** What a server says it has. Rejects when it cannot be reached; a number is the status of a refusal. */
export async function served(address: string, key: string | undefined): Promise<Served[] | number> {
	const response = await fetch(`${address}/models`, {
		headers: key ? { authorization: `Bearer ${key}` } : {},
		redirect: "error", // the key is for this address only
		signal: AbortSignal.timeout(15_000),
	});
	if (!response.ok) return response.status;
	const body = (await response.json().catch(() => undefined)) as { data?: unknown } | undefined;
	if (!Array.isArray(body?.data)) return 404;
	return body.data.flatMap((m: { id?: unknown; max_model_len?: unknown } | null) =>
		typeof m?.id === "string"
			? [{ id: m.id, ...(typeof m.max_model_len === "number" ? { context: m.max_model_len } : {}) }]
			: [],
	);
}
