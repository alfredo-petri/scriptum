# Agent integration

How a translation worker interacts with Scriptum in v0.2.1, and what is still planned for configurable agents.

## Translation operations

1. **Request.** A human calls `requestTranslation` with the post, source language and revision, target language and current target revision (or `null`), an `agent` reference and optional `options` and `limits`. The agent reference (`version`, `instructions`, `skills`, `model`) is frozen in the operation; Scriptum does not resolve or call it.
2. **Deduplicate.** The operation key is organization + requesting actor + post + source language and revision + target language + agent version + generation. Equivalent requests from any channel return the same `operationId` (`created: false`), whatever the property order. The same key with a different payload (options, skills, model, limits or target base) returns `key_conflict` and writes nothing.
3. **Execute.** Enqueue the `operationId` in your own queue. The worker, acting as an `agent` with a `delegationId`, calls `getTranslationJob` to read the frozen source and configuration, calls the model **outside** any Scriptum call, then reports `completeTranslation` with the structured result and usage.
4. **Decide.** A human accepts or rejects the proposal as described in the [editorial workflow](editorial.md#translations).

## Retries and redelivery

Redeliver freely: the operation is durable. If the model call fails, call `getTranslationJob` again. If `completeTranslation` committed but the response was lost, calling it again returns the existing proposal with `created: false` and its current state; the first confirmed result wins, even if the new model output differs. Two workers completing the same operation also produce exactly one proposal and one `proposal.created` event. A failure while persisting rolls back the proposal, its event and the completion together, so the next attempt starts clean.

Transient persistence failures return `unavailable` with `retryable: true`; retry the same intent.

## Regeneration

A retry is not a regeneration. To ask for a different translation on purpose, call `regenerateTranslation` with the previous `operationId`, a new `intentId` and the current source and target revisions. Each `intentId` creates one new operation (reusing the previous agent, options and limits); repeating the same `intentId` returns that operation. Earlier proposals are preserved. If only the target revision moved, a new initial request conflicts: regenerate explicitly. Never turn a timeout or conflict into an automatic regeneration.

## Delegation and permissions

`getTranslationJob` and `completeTranslation` require an agent context with a delegation. Scriptum asks the policy separately for the delegating human (taken from the stored operation, not from the worker), the executor and the delegation, for `source.read` on the source language and `translation.complete` on the target; all three must allow. A context with a `delegationId` reads only through `getTranslationJob`: `getVariant`, `getProposal` and `getPublished` return `access_denied` for it, whatever the policy grants (since 0.2.1). Agents can never accept, reject, approve or publish. Skills and instructions describe how to work; they grant nothing.

## Limits and usage

Each request freezes `maxOutputTokens`, `maxCostMicros` and `timeoutMs` (defaults 8,000, 1,000,000 and 120,000). Enforce them in the worker; Scriptum rejects a completion whose reported usage exceeds them with `invalid_input` and no proposal. Reported usage is stored with the proposal and emitted to your [telemetry port](reference.md#telemetry), without prompts or content.

## Planned

Agent and skill catalogs, provider registry, scheduling, budgets across runs, playground and an authoring MCP server are not shipped. Until then, keep agent configuration in your host and pass its versioned references in each request.
