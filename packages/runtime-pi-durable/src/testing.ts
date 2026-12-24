/**
 * Testing helpers built on @earendil-works/pi-ai's fauxProvider with complete
 * Usage shapes so pi-durable never produces NaN totals.
 */

import {
  type FauxProviderHandle,
  type Models,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";

export { fauxAssistantMessage, fauxText, fauxToolCall };

export function createTestModels(opts?: {
  provider?: string;
  modelId?: string;
}): { models: Models; faux: FauxProviderHandle; modelRef: { provider: string; modelId: string } } {
  const provider = opts?.provider ?? "keel-faux";
  const modelId = opts?.modelId ?? "test-fast";
  const faux = fauxProvider({
    provider,
    models: [
      {
        id: modelId,
        name: "Keel Test Fast",
        reasoning: false,
        contextWindow: 128000,
        maxTokens: 4096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  return {
    models,
    faux,
    modelRef: { provider, modelId },
  };
}
