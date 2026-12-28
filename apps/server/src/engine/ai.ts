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
import { LEAST_CONTEXT, OWN, type OwnModel, ownModel, ownProvider, type Served, served, trimAddress } from "./own.ts";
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

type Part = "writer" | "decider";
/** What is left out stays as it is stored. */
export interface GivenAccess {
	key?: string;
	details?: Details;
}
export interface ModelChange extends GivenAccess {
	part: Part;
	provider: string;
	/** May be empty for a server of the owner that has only one. */
	model: string;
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

/** What a server of the owner answered, and how it was reached. */
interface Reached {
	key: string | undefined;
	found: Served[];
	details: Details;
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
				ready: this.#isReady(p.id),
				usedBy: this.#usedBy(p.id),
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

	/** The parts that work with a provider now. */
	#usedBy(provider: string): Part[] {
		return [
			...(this.#writerChoice.provider === provider ? (["writer"] as const) : []),
			...(this.mode === "on" && this.#chosen.decider?.provider === provider ? (["decider"] as const) : []),
		];
	}

	#isReady(provider: string): boolean {
		const has = this.#chosen.details?.[provider];
		return (
			(provider === OWN || this.#keys.has(provider)) && needs(provider).every((id) => has?.[id] || DETAILS[id].optional)
		);
	}

	#provider(id: string): Provider {
		const found = this.#models.getProvider(id);
		if (!found) throw new BadChoice(say().models.noProvider);
		return found;
	}

	/** How to reach a service with what was given, and otherwise with what is stored. */
	#accessWith(from: Provider, given: GivenAccess): { access: Access; details: Details } {
		const words = say().models;
		const apiKey = given.key || this.#keys.get(from.id);
		if (!apiKey) throw new BadChoice(words.noKey(from.name));
		const details: Details = {};
		for (const id of needs(from.id)) {
			const value = given.details?.[id] || this.#chosen.details?.[from.id]?.[id];
			if (!value || !DETAILS[id].form.test(value)) throw new BadChoice(words.badDetail(from.name, id));
			details[id] = value;
		}
		return { access: { apiKey, env: environment(from.id, details) }, details };
	}

	/** Keeps a key that was given, and returns what else is to be saved. */
	async #keep(provider: string, key: string | undefined, details: Details): Promise<Pick<Chosen, "details">> {
		if (key) {
			await this.#o.vault.setKey(secretOf(provider), key);
			this.#keys.set(provider, key);
		}
		return needs(provider).length > 0 ? { details: { ...this.#chosen.details, [provider]: details } } : {};
	}

	/**
	 * Keeps the key of a provider, and what else it needs. What works with it now is tried out first, so a wrong key never
	 * replaces one that works; otherwise that happens when a model of it is chosen. Throws BadChoice.
	 */
	async setAccess(provider: string, given: GivenAccess): Promise<void> {
		const from = this.#provider(provider);
		if (provider === OWN) return this.#setOwnAccess(given);
		const { access, details } = this.#accessWith(from, given);
		for (const part of this.#usedBy(provider)) {
			const why =
				part === "writer" ? await this.#tryWriter(this.writer, access) : await this.#tryDecider(this.#decider!, access);
			if (why !== undefined) throw new BadChoice(say().models.failed(from.name, safely(why, access.apiKey)));
		}
		await this.#save({ ...this.#chosen, ...(await this.#keep(provider, given.key, details)) });
	}

	/** Calls a provider as it is stored. Returns the models that answered. Throws BadChoice. */
	async test(provider: string): Promise<string[]> {
		const words = say().models;
		const from = this.#provider(provider);
		const title = titleOf(from);
		if (provider === OWN) {
			const { own } = this.#chosen;
			if (!own) return (await this.#reach({})).found.map((m) => m.id);
			const access = this.#access(OWN);
			const why = await this.#tryOwn(ownModel(own), access);
			if (why === undefined) return [own.id];
			throw new BadChoice(
				why === NO_CALL ? words.noTools : words.testFailed(title, own.id, safely(why, access.apiKey)),
			);
		}
		const { access } = this.#accessWith(from, {});
		const used = this.#usedBy(provider);
		const writers = this.#models.getModels(provider);
		// Nothing works with it yet: any model shows whether the key is good, so the cheapest one.
		const cheapest =
			writers.filter((m) => m.cost.input > 0).sort((a, b) => a.cost.input - b.cost.input)[0] ?? writers[0];
		const writer = used.includes("writer") ? this.writer : used.length === 0 ? cheapest : undefined;
		const decider = used.includes("decider")
			? this.#decider
			: writer
				? undefined
				: this.#models.getModelsOfType("classifier", provider)[0];
		const tried: string[] = [];
		for (const [model, why] of [
			writer && ([writer, await this.#tryWriter(writer, access)] as const),
			decider && ([decider, await this.#tryDecider(decider, access)] as const),
		].flatMap((t) => (t ? [t] : []))) {
			if (why !== undefined) throw new BadChoice(words.testFailed(title, model.id, safely(why, access.apiKey)));
			tried.push(model.name || model.id);
		}
		return tried;
	}

	/** Deletes the key of a provider, and what else was kept for it. Throws BadChoice while something works with it. */
	async drop(provider: string): Promise<void> {
		const title = titleOf(this.#provider(provider));
		const [part] = this.#usedBy(provider);
		if (part) throw new BadChoice(say().models.inUse(title, part));
		await this.#o.vault.dropKey(secretOf(provider));
		this.#keys.delete(provider);
		const { [provider]: _, ...details } = this.#chosen.details ?? {};
		const { decider, own, ...rest } = this.#chosen;
		await this.#save({
			...rest,
			details,
			...(decider && decider.provider !== provider ? { decider } : {}),
			...(own && provider !== OWN ? { own } : {}),
		});
		if (provider === OWN) this.#models.setProvider(ownProvider());
	}

	/** Takes over a choice once a short trial call has shown that it works. Throws BadChoice. */
	async change(change: ModelChange): Promise<void> {
		const { part, provider } = change;
		if (part === "decider" && change.mode === "off") return this.#save({ ...this.#chosen, mode: "off" });
		if (part === "writer" && provider === OWN) return this.#takeOwn(await this.#reach(change), change.model);
		const model =
			part === "writer"
				? this.#models.getModel(provider, change.model)
				: this.#models.getModelOfType("classifier", provider, change.model);
		if (!model) throw new BadChoice(say().config.model(change.model));
		const from = this.#provider(provider);
		const { access, details } = this.#accessWith(from, change);
		const why =
			part === "writer"
				? await this.#tryWriter(model as Writer, access)
				: await this.#tryDecider(model as DecisionModel, access);
		if (why !== undefined) throw new BadChoice(say().models.failed(from.name, safely(why, access.apiKey)));

		const choice = { provider, model: change.model };
		const kept = await this.#keep(provider, change.key, details);
		await this.#save({
			...this.#chosen,
			...kept,
			...(part === "writer" ? { writer: choice } : { decider: choice, mode: change.mode ?? this.#chosen.mode ?? "on" }),
		});
	}

	/** Asks a server of the owner what it has. */
	async #reach(given: GivenAccess): Promise<Reached> {
		const words = say().models;
		const old = this.#chosen.details?.[OWN];
		const address = trimAddress(given.details?.address || old?.address || "");
		const typed = given.details?.context ?? old?.context ?? "";
		if (!DETAILS.address.form.test(address)) throw new BadChoice(words.badDetail(words.own, "address"));
		if (typed && !DETAILS.context.form.test(typed)) throw new BadChoice(words.badDetail(words.own, "context"));
		// A key goes only to the server that it was given for.
		const key = given.key || (address === old?.address ? this.#keys.get(OWN) : undefined);
		const found = await served(address, key).catch((error) => {
			throw new BadChoice(words.unreachable(address, safely(reason(error), key)));
		});
		if (found === 401 || found === 403) throw new BadChoice(words.keyRefused(address));
		if (typeof found === "number") throw new BadChoice(words.noList(address, found));
		return { key, found, details: { address, ...(typed ? { context: typed } : {}) } };
	}

	/** Whether there is a key at all is news too: the one of another address is not kept. */
	async #keepOwn({ key, details }: Reached): Promise<Pick<Chosen, "details">> {
		if (!key) {
			await this.#o.vault.dropKey(secretOf(OWN));
			this.#keys.delete(OWN);
		}
		return this.#keep(OWN, key, details);
	}

	async #setOwnAccess(given: GivenAccess): Promise<void> {
		const reached = await this.#reach(given);
		if (this.#writerChoice.provider === OWN) {
			// Another server may have another model.
			const { model } = this.#writerChoice;
			return this.#takeOwn(reached, reached.found.some((m) => m.id === model) ? model : "");
		}
		const { own: _, ...chosen } = this.#chosen;
		await this.#save({ ...chosen, ...(await this.#keepOwn(reached)) });
		this.#models.setProvider(ownProvider());
	}

	/** Lets a model of the owner's server write, once it was tried out. Without a name the only one it has. */
	async #takeOwn(reached: Reached, model: string): Promise<void> {
		const words = say().models;
		const { key, found, details } = reached;
		const { address = "", context: typed } = details;
		const names = found.map((m) => m.id);
		const chosen = model ? found.find((m) => m.id === model) : found.length === 1 ? found[0] : undefined;
		if (!chosen) throw new BadChoice(words.which(names.slice(0, 20)));
		const context = Number(typed) || chosen.context;
		if (!context) throw new BadChoice(words.contextNeeded);
		if (context < LEAST_CONTEXT) throw new BadChoice(words.contextSmall(context, LEAST_CONTEXT));
		if (chosen.context && context > chosen.context) throw new BadChoice(words.contextBig(chosen.context));

		const own: OwnModel = { id: chosen.id, address, context };
		const why = await this.#tryOwn(ownModel(own), { apiKey: key ?? NO_KEY, env: {} });
		if (why !== undefined)
			throw new BadChoice(why === NO_CALL ? words.noTools : words.failed(words.own, safely(why, key)));

		const kept = await this.#keepOwn(reached);
		await this.#save({
			...this.#chosen,
			own,
			...kept,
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
/** What a service said, for the owner. It may repeat the key. */
const safely = (why: string, key: string | undefined) => line(hideSecrets(key ? why.replaceAll(key, "…") : why), 300);
/** fetch() hides why behind "fetch failed". */
const reason = (error: unknown) => {
	const { message, cause } = error as Error & { cause?: { code?: string; message?: string } };
	return cause?.code ?? cause?.message ?? message;
};
export const isMode = (value: unknown): value is Mode => MODES.includes(value as Mode);
