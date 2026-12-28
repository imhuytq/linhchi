import type { Api, AssistantMessage, Model, Models } from "@earendil-works/pi-ai";
import { log } from "../log.ts";
import { failed, messageText } from "./transcript.ts";

export interface Image {
	data: string;
	mimeType: string;
}

/** One model call without tools. Rejects when the model could not be reached. */
export type Classify = (system: string, request: string, images?: Image[]) => Promise<string>;

export function asker(
	models: Models,
	model: Model<Api>,
	access: { apiKey: string; env?: Record<string, string> },
	spent: (answer: AssistantMessage) => Promise<void>,
): Classify {
	return async (system, request, images = []) => {
		const timestamp = Date.now();
		const answer = await models.completeSimple(
			model,
			{
				messages: [
					{ role: "system", content: system, timestamp },
					{
						role: "user",
						content: [
							{ type: "text", text: request },
							...images.map((image) => ({ type: "image" as const, ...image })),
						],
						timestamp,
					},
				],
			},
			{ ...access, reasoning: "low", maxTokens: 8000, signal: AbortSignal.timeout(120_000) },
		);
		await spent(answer);
		if (failed(answer)) throw new Error("Model call failed");
		log("model.asked", {
			input: answer.usage.input + answer.usage.cacheRead + answer.usage.cacheWrite,
			output: answer.usage.output,
			usd: Math.round(answer.usage.cost.total * 10_000) / 10_000,
		});
		return messageText(answer);
	};
}
