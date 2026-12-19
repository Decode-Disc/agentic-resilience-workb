import { injectJsonInstructionIntoMessages } from "@ai-sdk/provider-utils";
import type { LanguageModelMiddleware } from "ai";

/**
 * States a structured call's response schema, with its field names and descriptions, in the system message. Many
 * providers use `response_format` only to constrain decoding, so without it the model has to guess its output
 * contract; `response_format` remains the enforcement mechanism. Every structured-output call applies this
 * middleware, which `scripts/check-model-contracts.ts` enforces.
 */
export const responseContractMiddleware: LanguageModelMiddleware = {
    transformParams: async ({ params }) =>
        params.responseFormat?.type === "json" && params.responseFormat.schema
            ? {
                  ...params,
                  prompt: injectJsonInstructionIntoMessages({
                      messages: params.prompt,
                      schema: params.responseFormat.schema,
                  }),
              }
            : params,
};
