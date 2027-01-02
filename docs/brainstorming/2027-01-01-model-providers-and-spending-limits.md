# Model providers, Claude access and spending limits

Date: January 1, 2027. Status: accepted design; the first delivery, Claude through OpenRouter, is implemented, and its paid checks with Haiku and Sonnet passed on January 2, 2027: the application's cost equalled OpenRouter's for every call compared. The second delivery, OpenCode Go, is not started. The user accepted it on 2027-01-01. As each delivery is implemented, its current technical obligations move to [TECH](../../context/TECH.md) and [.env.example](../../.env.example), and its delivery state goes in [ROADMAP](../ROADMAP.md). This dated record keeps the evidence, the decision rationale and the handoff boundary.

## Destination and boundaries

The administrator chooses, for each model, the service that answers. Spending is always counted correctly, and the application does not rebuild what Pi or the AI SDK already does.

In scope, in two separate deliveries:

- **Claude through OpenRouter:** the operator's own Anthropic key is registered in OpenRouter (bring your own key, BYOK). The delivery covers the real cost of each call, complete prices, a price ceiling approved per model, and a distinct outcome when a spending limit is reached. The planned models are Claude Haiku 5.5 and Claude Sonnet 5.6.
- **OpenCode Go:** a second service, usable by the application on a local deployment only and paid for by the operator's subscription.

Out of scope:

- a direct connection to the Claude API;
- Claude Opus;
- automatic switching from one service to another;
- an application-owned dollar counter for dossiers;
- opening every provider Pi knows.

## Verified research foundation

These were observed on the merged `main` at `ad113257`, in Pi 1.11.0, in OpenCode 2.7.0 and in the official documentation on 2027-01-01.

**OpenRouter is wired in directly.** Agent calls build an OpenRouter model and read its key in [piMission.ts](../../convex/integrations/piMission.ts), [piModelProfiles.ts](../../convex/integrations/piModelProfiles.ts) and [piGeneration.ts](../../convex/integrations/piGeneration.ts). Structured one-shot calls use the OpenRouter adapter of the AI SDK in [modelTransport.ts](../../convex/integrations/modelTransport.ts). The catalogue, the interrupted-call lookup and the [qualification relay](../../convex/integrations/qualificationRelayFetch.ts) also name OpenRouter addresses.

**What the libraries already provide.** Pi ships OpenRouter and OpenCode Go connections, with authentication, formats, session header, models and tiered prices. It also computes the cost of a BYOK call. The AI SDK has an official adapter for OpenAI-compatible services. Neither owns spending ceilings, provider receipts or recovery after an interruption, which remain the application's responsibility.

**The application would record BYOK calls as free.** One authorized Haiku call through the operator's key returned `cost: 0`, `is_byok: true` and `upstream_inference_cost: 0.0000041`. The application keeps only `cost`. Pi's `applyOpenRouterReportedCost` returned the correct 0.0000041 dollars for the same response. The lookup of an interrupted call has the same defect: it returned `total_cost: 0` with the real amount in `upstream_inference_cost`.

**OpenRouter budgets count BYOK calls with a delay.** The workspace budgets did not include the trial call about ten seconds after it, and did include it a few minutes later. A separate monthly limit on the API key does not count BYOK spending.

**Prices are incomplete and one ceiling applies to every model.** The ceiling in [resourcePolicy.ts](../../convex/resourcePolicy.ts) is 0.15 dollars for input and 0.60 for output, per million tokens. The catalogue keeps neither the cache-write price nor the long-request price.

| Model | Input | Output | Cache write | Under the current ceiling |
| --- | --- | --- | --- | --- |
| Claude Haiku 5.5, below 100,000 input tokens | 0.10 | 0.50 | 0.125 | Yes |
| Claude Haiku 5.5, from 100,000 input tokens | 0.50 | 2.50 | 0.625 | No, but the catalogue does not see it |
| Claude Sonnet 5.6 | 2 | 10 | 2.50 | No |

**Dossiers have no dollar limit.** Dollar reservations apply only to qualification campaigns, in [providerCallReceipts.ts](../../convex/execution/providerCallReceipts.ts). The low price ceiling was the only financial protection of an ordinary dossier.

**Spending refusals are not recognized.** Every 401, 402 and 403 response becomes `access_unavailable`. OpenRouter describes a spending refusal with `error.metadata.limit_source` (`openrouter_workspace_budget`, `openrouter_guardrail_budget` or `openrouter_key_limit`) and `resets_at`. The analyst copy in [workbench.ts](../../src/lib/presentation/workbench.ts) also treats any code containing `budget` as a preparation limit and asks for a narrower request, which would be wrong advice here.

**OpenCode Go reports cost and quota.** Within the subscription, a completed response reports `cost: 0`, its list price, the allowance it consumed and who paid (`billing_source`). A usage endpoint returns whole percentages for the five-hour, weekly and monthly limits, with their reset times. OpenCode itself uses the reported cost, falls back to catalogue prices, and records no cost for a step that ends without final usage. No documented way to recover the cost of an interrupted Go call was found.

**Conditions of use.** The monthly API credits of the Claude Max, Ultra and Team plans cover the Claude API and expire each cycle. No prohibition on using them through OpenRouter was found. OpenCode describes Go as designed for coding agents and asks for typical coding agent traffic. The application's analyses are not coding traffic, even on a local machine; the user accepted that uncertainty for local use.

## Alternatives and decision

| Approach | Mechanism | When it wins | Failure condition | Disposition |
| --- | --- | --- | --- | --- |
| One service per model | Each catalogue entry names its service. Agents use Pi's connections and one-shot calls use AI SDK adapters. One shared owner describes what differs between services. | Two or three services with verified cost reporting. | Each added service needs its cost, refusals and terms verified. | **Accepted** |
| OpenRouter only, with BYOK | Correct costs and prices, then add Claude. Go stays limited to the campaign reviewer. | The shortest path to the Claude credits. | The application still depends on one service. | Kept as the first delivery |
| Every Pi provider | Any provider Pi knows can be selected. | Services change often. | Cost and refusal reporting differ, so limits become unreliable. | Ruled out |
| Pi for every call | Remove the AI SDK. | One call path to maintain. | No equivalent of response-format enforcement was found in Pi; one-shot calls would need rework and requalification. | Ruled out |

## Architecture and components

**Ownership.**

| Concern | Owner |
| --- | --- |
| Agent connection, request format, session | Pi provider factories |
| Structured one-shot calls | AI SDK: the OpenRouter adapter, and the OpenAI-compatible adapter for Go |
| Cost of OpenRouter responses | Pi's cost function, reused for agents, one-shot calls and the interrupted-call lookup |
| Differences between services (key, price source, cost reading, permitted deployment) | One application module; workflow and domain code never name a service |
| Campaign ceilings, receipts, recovery | The application, unchanged |
| Dollar limit for dossiers | OpenRouter workspace budgets |

**Service choice.** The same model served by two services is two catalogue entries. A mission keeps the entry it started with. A failing service stops the work with a clear cause and never triggers another service. Evaluation results are compared only within the same service.

**Prices.** The catalogue stores input, output, cache-read, cache-write and long-request prices, and passes them to Pi. The administrator sees the prices and approves a ceiling when adding a model. A later increase above that ceiling is refused until approved again. Existing models keep their current ceiling as already approved. Campaign reservations use the highest applicable price of the model instead of a global ceiling. At full capacity, that is about 0.95 dollars per Haiku call and 3.80 per Sonnet call; the existing smaller declared context window can reduce it.

**Model list (decided January 2, 2027).** The application reads OpenRouter's catalogue with the server's key. OpenRouter then returns only the models and provider offers that the account's guardrails allow: on that date, 8 text models instead of 490, and 5 offers of DeepSeek V4.1 Flash 1017 instead of 54. The administrator picks a model from this list. Approval covers the highest price among those offers, because approving the cheapest one would exclude the other hosts and leave no backup. OpenRouter documents the filtered model list; the filtering of a model's offers was observed, not documented.

**Earlier history summaries (decided January 2, 2027).** Claude Haiku 5.5 costs five times more from 100,000 input tokens. Among 533 recorded agent calls of the local database, 111 (21%) reached that size. An administrator can therefore choose, per model, the size above which older history is summarized; without a choice, Pi still summarizes when the window is nearly full. The screen suggests 80% of the long-request boundary. The saving on a real Haiku dossier, and any effect of earlier summaries on answer quality, are not measured yet.

**Suggested size withdrawn (January 2, 2027).** The first Haiku dossier ran with the suggested 80,000 tokens and failed. Requests still measured 47,611 to 67,865 tokens right after a summary, so the history was summarized five times in under five minutes; one summary reported a passage as never returned although it had been, and the fifth reached its output limit and stopped the preparation. The screen no longer suggests a size and states these effects as soon as one is entered. Haiku returns to summarizing only when its window is nearly full; the cost of that choice on a complete dossier is not measured yet.

**Claude route.** Claude entries are pinned to the Anthropic endpoint through the existing provider pin, so a request cannot reach another host. The operator's key is set never to fall back to another provider or key.

**Spending limit.** OpenRouter workspace budgets are the only dollar limit for dossiers: 90 dollars per month and 30 per week, BYOK included. The week resets on Monday at 00:00 UTC. The limit can be slightly exceeded because calls in flight finish and spending is counted with a delay. When it is reached:

- the application recognizes the refusal from `limit_source`, never from the message text;
- no automatic retry is made, and completed work is kept;
- the analyst reads that the budget is reached and when work can resume, without amounts;
- the administrator sees which limit was reached, the amounts and the reset time;
- other access refusals keep their own cause.

**OpenCode Go.**

- **Local only:** the server allows Go when it runs on a loopback address, for every person including a browser visitor, and refuses it on a hosted deployment, including for the administrator. It reuses the check behind local campaigns and fixtures. The Go key is never installed in production. A local server shared through a tunnel would let guests use the subscription.
- **Quota as the limit:** the application reads the quota before starting work, and stops with the reset time when it is exhausted, including during the work.
- **Interrupted calls:** they hold no budget in ordinary use. In campaigns, usage is counted at list price and an interrupted call stays counted at its full reservation.
- **Subscription only:** "Use balance" stays off in the OpenCode console. If a response reports a payer other than the subscription, the application stops using Go.
- **First models:** those served in the chat-completions format, such as GLM-5.3-Flash and DeepSeek V4.1 Flash. On Go, Claude Haiku uses another format.

## Operator configuration

- Use a separate OpenRouter workspace for production, so visitors share neither the local budget nor the Claude key.
- A model allowlist must include every model in use, not only Claude, or the others are refused.
- Secrets stay in deployment variables and provider consoles.

## Verification and delivery order

1. **Trial call (done):** the operator's key was used, no OpenRouter credit was spent, and the cost fields above were recorded.
2. **Claude through OpenRouter:** deterministic tests cover BYOK and credit costs, cache prices, the 100,000-token boundary, ceiling approval, and spending refusals with resumption. A dossier with Haiku and a short trial with Sonnet must then show the same cost as OpenRouter.
3. **OpenCode Go:** deterministic tests cover local acceptance, hosted refusal, quota exhaustion and an unexpected payer. A local dossier must then complete with no amount charged.

Administration changes are checked in the browser on desktop and mobile. Automated suites never call a paid service, and every paid trial needs its own authorization.

## Remaining uncertainties

- Whether BYOK calls work when the OpenRouter balance is empty. The trial succeeded with the current account state, and the balance itself was not read.
- Whether OpenRouter compares `max_price` with the base price or the long-request price. Sending the highest approved price avoids depending on the answer.
- Whether OpenCode accepts this traffic under the Go conditions.

## Sources

- OpenRouter: [BYOK](https://openrouter.ai/docs/guides/overview/auth/byok), [workspace budgets](https://openrouter.ai/docs/guides/features/workspaces/workspace-budgets), [budget errors](https://openrouter.ai/docs/api_reference/errors-and-debugging), [usage accounting](https://openrouter.ai/docs/guides/administration/usage-accounting)
- Anthropic: [API credits for subscribers](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers), [credit terms](https://www.anthropic.com/legal/credit-terms)
- OpenCode: [Go](https://opencode.ai/docs/console/go/), [inference cost fields](https://opencode.ai/docs/console/api/inference/), [cost recording in 2.7.0](https://github.com/anomalyco/opencode/blob/0bca64a044e2313bc4120aabb9b7eef995dcee1c/packages/core/src/session/usage.ts)
