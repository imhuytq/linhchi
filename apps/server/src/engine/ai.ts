import {
	type Api,
	type ClassifierApi,
	type ClassifierModel,
	createModels,
	type JsonObject,
	type Model,
	type MutableModels,
	type Provider,
} from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { ModelDetail, ModelOption, ModelsInfo } from "@linhchi/api";
import type { Vault } from "../accounts/vault.ts";
import { say } from "../i18n/say.ts";
import { log } from "../log.ts";
import type { Purpose, Spending } from "../spending.ts";
import type { Store } from "../store.ts";
import { hideSecrets, line } from "../text.ts";
import { asker, type Classify } from "./ask.ts";
import { type Answers, type Decider, MODES, type Mode, type Questions } from "./decider.ts";
import type { EngineOptions } from "./engine.ts";
import { LEAST_CONTEXT, OWN, type OwnModel, ownModel, ownProvider, served, trimAddress } from "./own.ts";
import { failed, toolCalls } from "./transcript.ts";

/** What some services need besides a key. Most become part of an address, so their form is checked. `env`: the name Pi knows it under. */
const DETAILS: Record<ModelDetail, { env?: string; form: RegExp; optional?: true }> = {
	account: { env: "CLOUDFLARE_ACCOUNT_ID", form: /^[0-9a-f]{32}$/ },
	gateway: { env: "CLOUDFLARE_GATEWAY_ID", form: /^[a-z0-9_-]{1,64}$/i },
	resource: { env: "AZURE_OPENAI_RESOURCE_NAME", form: /^[a-z0-9][a-z0-9-]{0,62}$/i },
	region: { env: "AWS_REGION", form: /^[a-z]{2}(-[a-z]+)+-\d$/ },
	address: { form: /^https?:\/\/[^\s/?#@]+(\/[^\s?#@]*)?$/i },
	context: { form: /^\d{4,8}$/, optional: true },
};
const NEEDS: Record<string, ModelDetail[]> = {
	"cloudflare-workers-ai": ["account"],
	"cloudflare-ai-gateway": ["account", "gateway"],
	azure: ["resource"],
	"amazon-bedrock": ["region"],
	[OWN]: ["address", "context"],
};
const needs = (provider: string) => NEEDS[provider] ?? [];
/** The file in secrets/ that holds the key. */
const secretOf = (provider: string) =>
	provider === "cloudflare-workers-ai" ? "cloudflare-api-token" : `${provider}-api-key`;

/** Who the models are from, which ones each has and what they cost is for Pi to know. Copilot has no keys, only a sign-in. */
const allProviders = (): Provider[] => builtinProviders().filter((p) => p.auth.apiKey && p.id !== "github-copilot");
const titleOf = (provider: Provider) => (provider.id === OWN ? say().models.own : provider.name);

interface Choice {
	provider: string;
	model: string;
}
type Details = Partial<Record<ModelDetail, string>>;
/** What the owner chose. Keys are not here but in secrets/. */
interface Chosen {
	writer?: Choice;
	decider?: Choice;
	mode?: Mode;
	/** By provider. */
	details?: Record<string, Details>;
	/** What runs on the owner's server, as it was when it was chosen. */
	own?: OwnModel;
}
const CHOSEN = "models";

type Writer = Model<Api>;
type DecisionModel = ClassifierModel<ClassifierApi>;
interface Access {
	apiKey: string;
	env: Record<string, string>;
}

export interface ModelChange {
	part: "writer" | "decider";
	provider: string;
	/** May be empty for a server of the owner that has only one. */
	model: string;
	/** Left out: the one that is stored. */
	key?: string;
	details?: Details;
	mode?: Mode;
}
/** A choice that cannot be used, worded for the owner. */
export class BadChoice extends Error {}

export interface AiOptions {
	store: Pick<Store, "setting" | "setSetting">;
	vault: Pick<Vault, "key" | "setKey" | "dropKey">;
	spending: Spending;
	/** Used until the owner chooses another. */
	usual: Choice;
}

/** The model answered, but without calling the tool. */
const NO_CALL = "no call";
const DECIDE_MS = 15_000;
/** What is sent where no key is needed, as Pi insists on one. */
const NO_KEY = "none";
/** Characters of a token, on the safe side for Vietnamese. */
const PER_TOKEN = 2.5;

/** The two models the owner chose: one that writes, for every answer and text, and perhaps one that only decides. */
export class Ai implements Decider {
	readonly #o: AiOptions;
	readonly #models: MutableModels = createModels({ identity: { userAgent: "short", attribution: null } });
	readonly #keys = new Map<string, string>();
	#chosen: Chosen;

	private constructor(options: AiOptions, chosen: Chosen) {
		this.#o = options;
		this.#models.setProvider(ownProvider(chosen.own));
		for (const p of allProviders()) this.#models.setProvider(p);
		this.#chosen = chosen;
	}

	static async open(options: AiOptions): Promise<Ai> {
		// Until December 2026 only the account id at Cloudflare was kept, by itself.
		const { accounts, ...chosen } =
			(await options.store.setting<Chosen & { accounts?: Record<string, string> }>(CHOSEN)) ?? {};
		for (const [id, account] of Object.entries(accounts ?? {}))
			chosen.details = { [id]: { account }, ...chosen.details };
		// There was a trial then too, in which nothing it said counted.
		if (chosen.mode && !isMode(chosen.mode)) chosen.mode = "off";
		const ai = new Ai(options, chosen);
		for (const { id } of ai.#models.getProviders()) {
			const key = await options.vault.key(secretOf(id));
			if (key) ai.#keys.set(id, key);
		}
		return ai;
	}

	/** Why the assistant cannot write, for the owner; undefined when it can. */
	problem(): string | undefined {
		const { provider, model } = this.#writerChoice;
		if (!this.#models.getModel(provider, model)) return say().config.model(model);
		return this.#keys.has(provider) || provider === OWN ? undefined : say().config.missing(secretOf(provider));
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
		const apiKey = this.#keys.get(provider) ?? (provider === OWN ? NO_KEY : undefined);
		if (!apiKey) throw new Error("No key for this model");
		return { apiKey, env: environment(provider, this.#chosen.details?.[provider]) };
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

	info(): ModelsInfo {
		const options = (found: readonly (Writer | DecisionModel)[]): ModelOption[] =>
			found.map((m) => ({
				id: m.id,
				name: m.name,
				input: m.cost.input,
				output: m.cost.output,
				context: m.contextWindow,
			}));
		return {
			providers: this.#models.getProviders().map((p) => ({
				id: p.id,
				title: titleOf(p),
				own: p.id === OWN,
				hasKey: this.#keys.has(p.id),
				details: needs(p.id).map((id) => ({
					id,
					value: this.#chosen.details?.[p.id]?.[id] ?? "",
					optional: DETAILS[id].optional ?? false,
				})),
				writers: options(this.#models.getModels(p.id)),
				deciders: options(this.#models.getModelsOfType("classifier", p.id)),
			})),
			writer: this.#writerChoice,
			decider: this.#chosen.decider ?? null,
			mode: this.mode,
		};
	}

	/** Takes over a choice once a short trial call has shown that it works. Throws BadChoice. */
	async change(change: ModelChange): Promise<void> {
		const words = say().models;
		const { part, provider } = change;
		const from = this.#models.getProvider(provider);
		if (part === "decider" && change.mode === "off") return this.#save({ ...this.#chosen, mode: "off" });
		if (part === "writer" && provider === OWN) return this.#changeOwn(change);
		const model =
			part === "writer"
				? this.#models.getModel(provider, change.model)
				: this.#models.getModelOfType("classifier", provider, change.model);
		if (!from || !model) throw new BadChoice(say().config.model(change.model));
		const apiKey = change.key || this.#keys.get(provider);
		if (!apiKey) throw new BadChoice(words.noKey(from.name));
		const details: Details = {};
		for (const id of needs(provider)) {
			const value = change.details?.[id] || this.#chosen.details?.[provider]?.[id];
			if (!value || !DETAILS[id].form.test(value)) throw new BadChoice(words.badDetail(from.name, id));
			details[id] = value;
		}

		const access: Access = { apiKey, env: environment(provider, details) };
		const why =
			part === "writer"
				? await this.#tryWriter(model as Writer, access)
				: await this.#tryDecider(model as DecisionModel, access);
		if (why !== undefined)
			throw new BadChoice(words.failed(from.name, line(hideSecrets(why).replaceAll(apiKey, "…"), 300)));

		if (change.key) {
			await this.#o.vault.setKey(secretOf(provider), change.key);
			this.#keys.set(provider, change.key);
		}
		const choice = { provider, model: change.model };
		await this.#save({
			...this.#chosen,
			...(needs(provider).length > 0 ? { details: { ...this.#chosen.details, [provider]: details } } : {}),
			...(part === "writer" ? { writer: choice } : { decider: choice, mode: change.mode ?? this.#chosen.mode ?? "on" }),
		});
	}

	/** The same for a server of the owner, which says itself what it has. */
	async #changeOwn(change: ModelChange): Promise<void> {
		const words = say().models;
		const old = this.#chosen.details?.[OWN];
		const address = trimAddress(change.details?.address || old?.address || "");
		const typed = change.details?.context ?? old?.context ?? "";
		if (!DETAILS.address.form.test(address)) throw new BadChoice(words.badDetail(words.own, "address"));
		if (typed && !DETAILS.context.form.test(typed)) throw new BadChoice(words.badDetail(words.own, "context"));
		// A key goes only to the server that it was given for.
		const key = change.key || (address === old?.address ? this.#keys.get(OWN) : undefined);
		const safe = (why: string) => line(hideSecrets(key ? why.replaceAll(key, "…") : why), 300);

		const found = await served(address, key).catch((error) => {
			throw new BadChoice(words.unreachable(address, safe(reason(error))));
		});
		if (found === 401 || found === 403) throw new BadChoice(words.keyRefused(address));
		if (typeof found === "number") throw new BadChoice(words.noList(address, found));
		const names = found.map((m) => m.id);
		const chosen = change.model ? found.find((m) => m.id === change.model) : found.length === 1 ? found[0] : undefined;
		if (!chosen) throw new BadChoice(words.which(names.slice(0, 20)));
		const context = Number(typed) || chosen.context;
		if (!context) throw new BadChoice(words.contextNeeded);
		if (context < LEAST_CONTEXT) throw new BadChoice(words.contextSmall(context, LEAST_CONTEXT));
		if (chosen.context && context > chosen.context) throw new BadChoice(words.contextBig(chosen.context));

		const own: OwnModel = { id: chosen.id, address, context };
		const why = await this.#tryOwn(ownModel(own), { apiKey: key ?? NO_KEY, env: {} });
		if (why !== undefined) throw new BadChoice(why === NO_CALL ? words.noTools : words.failed(words.own, safe(why)));

		if (change.key) await this.#o.vault.setKey(secretOf(OWN), change.key);
		else if (!key) await this.#o.vault.dropKey(secretOf(OWN));
		if (key) this.#keys.set(OWN, key);
		else this.#keys.delete(OWN);
		await this.#save({
			...this.#chosen,
			own,
			details: { ...this.#chosen.details, [OWN]: { address, ...(typed ? { context: typed } : {}) } },
			writer: { provider: OWN, model: own.id },
		});
		this.#models.setProvider(ownProvider(own));
	}

	/** The assistant works with tools, and many a server has to be told first how its model calls them. */
	async #tryOwn(model: Writer, access: Access): Promise<string | undefined> {
		const messages = [
			{ role: "user" as const, content: 'Call the tool "check" with word set to "ok".', timestamp: Date.now() },
		];
		const parameters = {
			type: "object" as const,
			properties: { word: { type: "string" as const } },
			required: ["word"],
		};
		const tools = [{ name: "check", description: "Checks that tools can be called.", parameters }];
		// It may think first, and be slow.
		const options = { ...access, maxTokens: 4000, signal: AbortSignal.timeout(120_000) };
		const answer = await this.#models.completeSimple(model, { messages, tools }, options);
		await this.#o.spending.add("check", answer);
		if (failed(answer)) return answer.errorMessage ?? "?";
		return toolCalls(answer).some((c) => c.name === "check") ? undefined : NO_CALL;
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

const environment = (provider: string, details: Details = {}): Record<string, string> =>
	Object.fromEntries(needs(provider).flatMap((id) => (DETAILS[id].env ? [[DETAILS[id].env, details[id] ?? ""]] : [])));
/** fetch() hides why behind "fetch failed". */
const reason = (error: unknown) => {
	const { message, cause } = error as Error & { cause?: { code?: string; message?: string } };
	return cause?.code ?? cause?.message ?? message;
};
export const isMode = (value: unknown): value is Mode => MODES.includes(value as Mode);
