import {
  type Api,
  createModels,
  createProvider,
  type Model,
} from "@earendil-works/pi-ai"
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy"

export const provider = "openai-compatible"

export function createLlm(options: {
  baseUrl: string
  apiKey: string
  model: string
}) {
  const model: Model<"openai-completions"> = {
    id: options.model,
    name: options.model,
    api: "openai-completions",
    provider,
    baseUrl: options.baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 8192,
  }
  const models = createModels()
  models.setProvider(
    createProvider({
      id: provider,
      name: "OpenAI compatible",
      baseUrl: options.baseUrl,
      auth: {
        apiKey: {
          name: "LLM_API_KEY",
          resolve: async () => ({ auth: { apiKey: options.apiKey } }),
        },
      },
      models: [model],
      api: openAICompletionsApi(),
    }),
  )
  return {
    getModel: (id: string, name: string): Model<Api> | undefined =>
      models.getModel(id, name),
    streamFn: models.streamSimple.bind(models),
  }
}
