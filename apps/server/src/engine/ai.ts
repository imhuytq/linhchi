import {
	type Api,
	type ClassifierApi,
	type ClassifierModel,
	createModels,
	type JsonObject,
	type Model,
	type Models,
	type Provider,
} from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { cloudflareWorkersAIProvider } from "@earendil-works/pi-ai/providers/cloudflare-workers-ai";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { typesafeProvider } from "@earendil-works/pi-ai/providers/typesafe";
import type { ModelOption, ModelsInfo } from "@linhchi/api";
import type { Vault } from "../accounts/vault.ts";
import { say } from "../i18n/say.ts";
import { log } from "../log.ts";
import type { Purpose, Spending } from "../spending.ts";
import type { Store } from "../store.ts";
import { hideSecrets, line } from "../text.ts";
import { asker, type Classify } from "./ask.ts";
import {
	type Answers,
	type Decider,
	type Decisions,
	MODES,
	type Mode,
	type Outcome,
	type Questions,
} from "./decider.ts";
import type { EngineOptions } from "./engine.ts";

interface ProviderEntry {
	id: string;
	title: string;
	/** The file in secrets/ that holds the key. */
	secret: string;
	make(): Provider;
	/** Its address holds the id of the owner's account. */
	account?: true;
}
/** Who the models are from. Which models each one has, and what they cost, is for Pi to know. */
const PROVIDERS: readonly ProviderEntry[] = [
	{ id: "anthropic", title: "Anthropic", secret: "anthropic-api-key", make: anthropicProvider },
	{ id: "openai", title: "OpenAI", secret: "openai-api-key", make: openaiProvider },
	{ id: "google", title: "Google", secret: "google-api-key", make: googleProvider },
	{
		id: "cloudflare-workers-ai",
		title: "Cloudflare Workers AI",
		secret: "cloudflare-api-token",
		make: cloudflareWorkersAIProvider,
		account: true,
	},
	{ id: "typesafe", title: "TypeSafe", secret: "typesafe-api-key", make: typesafeProvider },
	{ id: "openrouter", title: "OpenRouter", secret: "openrouter-api-key", make: openrouterProvider },
];

interface Choice {
	provider: string;
	model: string;
}
/** What the owner chose. Keys are not here but in secrets/. */
interface Chosen {
	writer?: Choice;
	decider?: Choice;
	mode?: Mode;
	/** By provider. */
	accounts?: Record<string, string>;
}
const CHOSEN = "models";

type Writer = Model<Api>;
type DecisionModel = ClassifierModel<ClassifierApi>;
interface Access {
	apiKey: string;
	env?: Record<string, string>;
}

export interface ModelChange {
	part: "writer" | "decider";
	provider: string;
	model: string;
	/** Left out: the one that is stored. */
	key?: string;
	account?: string;
	mode?: Mode;
}
/** A choice that cannot be used, worded for the owner. */
export class BadChoice extends Error {}

export interface AiOptions {
	store: Pick<Store, "setting" | "setSetting">;
	vault: Pick<Vault, "key" | "setKey">;
	spending: Spending;
	decisions: Decisions;
	/** Used until the owner chooses another. */
	usual: Choice;
	models?: Models;
}

const DECIDE_MS = 15_000;
/** Characters of a token, on the safe side for Vietnamese. */
const PER_TOKEN = 2.5;

const allProviders = (): Models => {
	const models = createModels({ identity: { userAgent: "short", attribution: null } });
	for (const p of PROVIDERS) models.setProvider(p.make());
	return models;
};

/** The two models the owner chose: one that writes, for every answer and text, and perhaps one that only decides. */
export class Ai implements Decider {
	readonly #o: AiOptions;
	readonly #models: Models;
	readonly #keys = new Map<string, string>();
	#chosen: Chosen;

	private constructor(options: AiOptions, chosen: Chosen) {
		this.#o = options;
		this.#models = options.models ?? allProviders();
		this.#chosen = chosen;
	}

	static async open(options: AiOptions): Promise<Ai> {
		const ai = new Ai(options, (await options.store.setting<Chosen>(CHOSEN)) ?? {});
		for (const { id, secret } of PROVIDERS) {
			const key = await options.vault.key(secret);
			if (key) ai.#keys.set(id, key);
		}
		return ai;
	}

	/** Why the assistant cannot write, for the owner; undefined when it can. */
	problem(): string | undefined {
		const { provider, model } = this.#writerChoice;
		if (!this.#models.getModel(provider, model)) return say().config.model(model);
		return this.#keys.has(provider) ? undefined : say().config.missing(entry(provider)!.secret);
	}

	get #writerChoice(): Choice {
		return this.#chosen.writer ?? this.#o.usual;
	}

	get writer(): Writer {
		const { provider, model } = this.#writerChoice;
		const found = this.#models.getModel(provider, model);
		if (!found) throw new Error(say().config.model(model));
		return found;
	}

	get #decider(): DecisionModel | undefined {
		const { decider } = this.#chosen;
		return decider && this.#models.getModelOfType("classifier", decider.provider, decider.model);
	}

	get mode(): Mode {
		const model = this.#decider;
		return model && this.#keys.has(model.provider) ? (this.#chosen.mode ?? "off") : "off";
	}

	#access(provider: string): Access {
		const apiKey = this.#keys.get(provider);
		if (!apiKey) throw new Error("No key for this model");
		const account = this.#chosen.accounts?.[provider];
		return { apiKey, ...(account ? { env: { CLOUDFLARE_ACCOUNT_ID: account } } : {}) };
	}

	readonly stream: EngineOptions["streamFn"] = (model, context, options) =>
		this.#models.streamSimple(model, context, { ...options, ...this.#access(model.provider) });

	/** One call to the model that writes, without tools. */
	ask(purpose: Purpose): Classify {
		return (system, request, images) => {
			const { writer } = this;
			const spent = (answer: Parameters<Spending["add"]>[1]) => this.#o.spending.add(purpose, answer);
			return asker(this.#models, writer, this.#access(writer.provider), spent)(system, request, images);
		};
	}

	async decide(purpose: Purpose, state: JsonObject, questions: Questions): Promise<Answers> {
		const model = this.#decider;
		if (!model) throw new Error("No decision model");
		// Some services cut off what is too long without a word.
		if (JSON.stringify([state, questions]).length / PER_TOKEN > model.contextWindow)
			throw new Error("Too long to decide");
		const result = await this.#classify(model, state, questions, this.#access(model.provider));
		if (result.usage) await this.#o.spending.add(purpose, { model: model.id, usage: result.usage });
		if (result.stopReason !== "stop" || Object.keys(questions).some((q) => !result.answers[q]))
			throw new Error("Decision failed");
		log("model.decided", {
			questions: Object.keys(questions).length,
			input: result.usage?.input ?? 0,
			usd: Math.round((result.usage?.cost.total ?? 0) * 1_000_000) / 1_000_000,
		});
		return result.answers;
	}

	#classify(model: DecisionModel, state: JsonObject, questions: Questions, access: Access) {
		return this.#models.classify(model, { state, questions }, { ...access, signal: AbortSignal.timeout(DECIDE_MS) });
	}

	async record(purpose: Purpose, outcomes: Outcome[]): Promise<void> {
		const model = this.#decider;
		if (model) await this.#o.decisions.add(model.id, purpose, outcomes);
	}

	async info(): Promise<ModelsInfo> {
		const model = this.#decider;
		const options = (found: readonly (Writer | DecisionModel)[]): ModelOption[] =>
			found.map((m) => ({
				id: m.id,
				name: m.name,
				input: m.cost.input,
				output: m.cost.output,
				context: m.contextWindow,
			}));
		return {
			providers: PROVIDERS.map((p) => ({
				id: p.id,
				title: p.title,
				hasKey: this.#keys.has(p.id),
				account: p.account ? (this.#chosen.accounts?.[p.id] ?? "") : null,
				writers: options(this.#models.getModels(p.id)),
				deciders: options(this.#models.getModelsOfType("classifier", p.id)),
			})),
			writer: this.#writerChoice,
			decider: this.#chosen.decider ?? null,
			mode: this.mode,
			compared: model ? await this.#o.decisions.summary(model.id) : [],
		};
	}

	/** Takes over a choice once a short trial call has shown that it works. Throws BadChoice. */
	async change(change: ModelChange): Promise<void> {
		const words = say().models;
		const { part, provider } = change;
		const from = entry(provider);
		if (part === "decider" && change.mode === "off") return this.#save({ ...this.#chosen, mode: "off" });
		const model =
			part === "writer"
				? this.#models.getModel(provider, change.model)
				: this.#models.getModelOfType("classifier", provider, change.model);
		if (!from || !model) throw new BadChoice(say().config.model(change.model));
		const apiKey = change.key || this.#keys.get(provider);
		if (!apiKey) throw new BadChoice(words.noKey(from.title));
		const account = change.account || this.#chosen.accounts?.[provider];
		if (from.account && !/^[0-9a-f]{32}$/.test(account ?? "")) throw new BadChoice(words.noAccount(from.title));

		const access: Access = { apiKey, ...(from.account ? { env: { CLOUDFLARE_ACCOUNT_ID: account! } } : {}) };
		const why =
			part === "writer"
				? await this.#tryWriter(model as Writer, access)
				: await this.#tryDecider(model as DecisionModel, access);
		if (why !== undefined)
			throw new BadChoice(words.failed(from.title, line(hideSecrets(why).replaceAll(apiKey, "…"), 300)));

		if (change.key) {
			await this.#o.vault.setKey(from.secret, change.key);
			this.#keys.set(provider, change.key);
		}
		const choice = { provider, model: change.model };
		await this.#save({
			...this.#chosen,
			...(from.account ? { accounts: { ...this.#chosen.accounts, [provider]: account! } } : {}),
			...(part === "writer"
				? { writer: choice }
				: { decider: choice, mode: change.mode ?? this.#chosen.mode ?? "try" }),
		});
	}

	async #save(chosen: Chosen): Promise<void> {
		await this.#o.store.setSetting(CHOSEN, chosen);
		this.#chosen = chosen;
	}

	/** What went wrong, in the words of the service. */
	async #tryWriter(model: Writer, access: Access): Promise<string | undefined> {
		const messages = [{ role: "user" as const, content: "Answer with: ok", timestamp: Date.now() }];
		const signal = AbortSignal.timeout(30_000);
		const answer = await this.#models.completeSimple(model, { messages }, { ...access, maxTokens: 1000, signal });
		await this.#o.spending.add("check", answer);
		return answer.stopReason === "error" || answer.stopReason === "aborted" ? (answer.errorMessage ?? "?") : undefined;
	}

	async #tryDecider(model: DecisionModel, access: Access): Promise<string | undefined> {
		const question = {
			type: "bool" as const,
			instructions: "Does the message ask somebody to do something?",
			criteria: { true: "It asks for something", false: "It asks for nothing" },
		};
		const result = await this.#classify(
			model,
			{ message: "Please look at the plan today." },
			{ asks: question },
			access,
		);
		if (result.usage) await this.#o.spending.add("check", { model: model.id, usage: result.usage });
		return result.stopReason === "stop" && result.answers.asks ? undefined : (result.errorMessage ?? "?");
	}
}

const entry = (provider: string) => PROVIDERS.find((p) => p.id === provider);
export const isMode = (value: unknown): value is Mode => MODES.includes(value as Mode);
