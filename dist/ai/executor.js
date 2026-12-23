import { generateText, isStepCount, wrapLanguageModel } from "ai";
import { END_REASONS, MAX_TOKENS_PER_STEP } from "../core/agents/constants.js";
import { briefing, callIndex, instructionsOf, progressNote, reminder, restored, restoredCall, results, savable, withoutUnanswered, } from "./conversation.js";
import { buildStepTools, mediate, portsOf, retried, RunToolsError, toolAliases, ToolChangedError, untilAborted } from "./tools.js";
/** Repetitions of a model call that failed before any answer, inside the reservation of its step. */
const MODEL_RETRIES = 2;
const RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 60_000;
/** Only these provider answers say that no request was charged, so only they are repeated inside the step. */
const RETRYABLE_STATUS = new Set([429, 503, 529]);
/** Shortest lease that Scriptum grants: the first renewal cannot wait for more than a part of it. */
const SHORTEST_LEASE_MS = 10_000;
const MAX_TIMER_MS = 2_147_483_647;
const isEndReason = (reason) => END_REASONS.includes(reason);
const over = (endReason, code) => ({
    outcome: endReason === "completed" ? "succeeded" : endReason === "cancelled" ? "cancelled" : "failed", endReason, ...(code ? { code } : {}),
});
function refusal({ code, reason }) {
    if (reason === "awaiting_approval")
        return { outcome: "awaiting_approval" };
    return reason !== undefined && isEndReason(reason) ? over(reason) : { outcome: "failed", code: reason ?? code };
}
/** The AI SDK marks an error as retryable when the provider was unreachable, overloaded or limiting the rate. */
const isRetryable = (error) => error instanceof Error && error.isRetryable === true;
/** `retry-after-ms`, `retry-after` in seconds or an HTTP date; above 60 s the executor does not wait inside the step. */
function retryDelay(error, attempt, now) {
    const headers = error.responseHeaders ?? {};
    const header = (name) => Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1]?.trim();
    const numeric = (raw, factor = 1) => {
        if (raw === undefined || !/^\d+(\.\d+)?$/.test(raw))
            return null;
        return Number(raw) * factor;
    };
    const delay = (ms) => ms > MAX_RETRY_DELAY_MS ? "too-long" : ms;
    const milliseconds = numeric(header("retry-after-ms"));
    if (milliseconds !== null)
        return delay(milliseconds);
    const after = header("retry-after");
    const seconds = numeric(after, 1_000);
    if (seconds !== null)
        return delay(seconds);
    if (after !== undefined && /^[A-Za-z]/.test(after)) {
        const date = Date.parse(after);
        if (!Number.isNaN(date))
            return delay(Math.max(0, date - now.getTime()));
    }
    return RETRY_DELAY_MS * 2 ** attempt;
}
const tokens = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_TOKENS_PER_STEP ? value : null;
const aboveAbsoluteCeiling = (value) => typeof value === "number" && Number.isFinite(value) && value > MAX_TOKENS_PER_STEP;
const FINISH_REASONS = ["stop", "length", "content-filter", "tool-calls", "error", "other"];
const finishReasonOf = (reason) => (FINISH_REASONS.includes(reason) ? reason : "other");
/**
 * Input tokens of a step, from the size of what is sent. Text takes three to four bytes per token, so two leave room for
 * dense scripts and the format of the provider; only the output of the step has an exact ceiling.
 */
const estimateTokens = (sent) => Math.ceil(Buffer.byteLength(JSON.stringify(sent), "utf8") / 2);
class Attempt {
    controller = new AbortController();
    options;
    ports;
    claim;
    /** Why this attempt stopped before the run said so. */
    halted = null;
    crash = null;
    outOfTime = false;
    steps = 0;
    usage = null;
    beat;
    deadline;
    leaseUntil = 0;
    constructor(options, ports) {
        this.options = options;
        this.ports = ports;
    }
    get signal() { return this.controller.signal; }
    get lease() { return { runId: this.options.runId, leaseToken: this.claim.leaseToken }; }
    halt(ending) {
        if (!this.halted || (ending.endReason && !this.halted.endReason))
            this.halted = ending;
        this.controller.abort();
    }
    /** Waits for a host port, but not past the end of the attempt. */
    async orAbort(work) {
        const aborted = Promise.withResolvers();
        const stop = () => aborted.reject(new Error("The run stopped"));
        if (this.signal.aborted)
            stop();
        this.signal.addEventListener("abort", stop, { once: true });
        try {
            return await Promise.race([work, aborted.promise]);
        }
        finally {
            this.signal.removeEventListener("abort", stop);
        }
    }
    async pause(ms) {
        const { promise, resolve } = Promise.withResolvers();
        const timer = setTimeout(resolve, ms);
        try {
            await this.orAbort(promise);
        }
        finally {
            clearTimeout(timer);
        }
    }
    /** Keeps the lease while a model or a tool works, and learns there of a cancellation or a revocation. */
    startClock() {
        this.leaseUntil = this.ports.now().getTime() + SHORTEST_LEASE_MS;
        this.armDeadline(this.claim.activeTimeRemainingMs);
        this.armBeat(SHORTEST_LEASE_MS / 5);
    }
    stopClock() {
        clearTimeout(this.beat);
        clearTimeout(this.deadline);
        this.beat = this.deadline = undefined;
    }
    armDeadline(remainingMs) {
        clearTimeout(this.deadline);
        const expiresAt = performance.now() + remainingMs;
        const arm = () => {
            const left = expiresAt - performance.now();
            if (left <= 0) {
                this.outOfTime = true;
                this.halt({ outcome: "failed", code: "deadline" });
                return;
            }
            this.deadline = setTimeout(arm, Math.min(left, MAX_TIMER_MS));
        };
        arm();
    }
    armBeat(delayMs) {
        clearTimeout(this.beat);
        this.beat = setTimeout(() => {
            this.renew().catch(error => {
                this.crash ??= { error };
                this.halt({ outcome: "failed" });
            });
        }, Math.min(delayMs, MAX_TIMER_MS));
    }
    async renew() {
        const timer = this.beat;
        const renewed = await this.orAbort(retried(() => this.options.scriptum.renewLease(this.options.context, this.lease))).catch(error => {
            if (this.signal.aborted)
                return null;
            throw error;
        });
        if (renewed === null || this.beat !== timer || this.halted)
            return;
        // Instants come from the clock of the instance, so they are compared with the same clock.
        const now = this.ports.now().getTime();
        if (!renewed.ok) {
            if (renewed.error.code === "unavailable" && now < this.leaseUntil)
                return this.armBeat(1_000);
            return this.halt(refusal(renewed.error));
        }
        this.leaseUntil = renewed.value.leaseExpiresAt.getTime();
        this.armBeat(Math.max(1_000, (this.leaseUntil - now) / 3));
        this.armDeadline(renewed.value.activeTimeRemainingMs);
    }
    /** `finishRun` for a run that is still ours; if it ended meanwhile, its own reason wins. */
    async finish(code) {
        this.stopClock();
        const { scriptum, context } = this.options;
        const finished = await retried(() => scriptum.finishRun(context, { ...this.lease, ...(code ? { outcome: "failed", code } : { outcome: "succeeded" }) }));
        return finished.ok ? over(finished.value.endReason, code) : refusal(finished.error);
    }
    /** Charges the step once. A final state in the answer is the end of the run: nothing is written after it. */
    async settle(stepIndex, call, finishReason) {
        const { scriptum, context } = this.options;
        const { usage, durationMs } = call;
        const settled = await retried(() => scriptum.settleStep(context, { ...this.lease, stepIndex, usage, durationMs, finishReason }));
        if (!settled.ok)
            return settled.error;
        this.steps += 1;
        const total = this.usage ?? { inputTokens: 0, outputTokens: 0, costMicros: 0, durationMs: 0 };
        this.usage = {
            inputTokens: total.inputTokens + (usage?.inputTokens ?? 0), outputTokens: total.outputTokens + (usage?.outputTokens ?? 0),
            costMicros: total.costMicros + (settled.value.costMicros ?? 0), durationMs: total.durationMs + durationMs,
        };
        return settled.value.run;
    }
    result(ending) {
        return { ...ending, steps: this.steps, ...(this.usage ? { usage: this.usage } : {}) };
    }
}
/** The model of the host with explicit retries and the usage of the answer, taken before any tool can fail. */
function meteredModel(attempt, model, call, onAnswer) {
    return wrapLanguageModel({
        model,
        middleware: {
            specificationVersion: "v4",
            async wrapGenerate({ doGenerate }) {
                const started = performance.now();
                try {
                    for (let retry = 0;; retry++) {
                        try {
                            attempt.signal.throwIfAborted();
                            const answer = await attempt.orAbort(Promise.resolve(doGenerate()));
                            const raw = [answer.usage?.inputTokens?.total, answer.usage?.outputTokens?.total];
                            const [inputTokens, outputTokens] = [tokens(raw[0]), tokens(raw[1])];
                            call.answered = true;
                            call.usage = inputTokens === null || outputTokens === null ? null : { inputTokens, outputTokens };
                            // Above the absolute ceiling the real value cannot be recorded: charge the reservation as unknown usage and end the run.
                            call.unusableUsage = raw.some(aboveAbsoluteCeiling);
                            if (call.unusableUsage)
                                throw new Error("The provider reported usage above the absolute ceiling");
                            onAnswer(answer.content.flatMap(part => part.type === "tool-call" ? [part.toolName] : []));
                            return answer;
                        }
                        catch (error) {
                            if (attempt.signal.aborted || call.answered)
                                throw error;
                            const retryable = isRetryable(error);
                            if (!retryable)
                                throw error;
                            const status = error.statusCode;
                            if (!RETRYABLE_STATUS.has(status)) {
                                call.newStep = true;
                                throw error;
                            }
                            if (retry === MODEL_RETRIES)
                                throw error;
                            const wait = retryDelay(error, retry, attempt.ports.now());
                            if (wait === "too-long") {
                                call.newStep = true;
                                throw error;
                            }
                            await attempt.pause(wait);
                        }
                    }
                }
                finally {
                    call.durationMs = Math.round(performance.now() - started);
                }
            },
        },
    });
}
/** Only the exact model that the run froze; a name for a gateway or another model is refused. */
function resolvedModel({ resolveModel }, { snapshot }) {
    try {
        const model = resolveModel.languageModel(snapshot.model);
        return typeof model === "object" && model !== null && model.provider === snapshot.model.provider && model.modelId === snapshot.model.modelId ? model : null;
    }
    catch {
        return null;
    }
}
/** Conversation kept by the host under the fence of this attempt; without it the run restarts from its progress. */
async function openMemory(attempt) {
    const { ports, claim, options } = attempt;
    const scope = { organizationId: options.context.organizationId, runId: options.runId, memoryEpoch: claim.memoryEpoch };
    const { memory } = ports;
    if (!memory)
        return null;
    try {
        await attempt.orAbort(memory.fence(scope));
    }
    catch {
        return null;
    }
    return {
        async load(stepIndex) {
            try {
                return restored(await attempt.orAbort(memory.load({ ...scope, stepIndex })));
            }
            catch {
                return null;
            }
        },
        /**
         * Declares the write first, so retention knows there is something to remove. A save that crosses the seal or a newer
         * attempt is refused by the epoch in the storage of the host; losing it only costs a restart. A worker that is being
         * stopped still saves: the step is about to be settled, and the next attempt looks for its entry.
         */
        async save(stepIndex, messages) {
            const declared = await retried(() => options.scriptum.registerMemoryWrite(options.context, { ...attempt.lease, attempt: claim.attempt }));
            if (!declared.ok)
                return;
            const saving = async () => memory.save({ ...scope, stepIndex, messages: savable(messages), memoryEpoch: declared.value.memoryEpoch });
            await untilAborted(saving(), attempt.signal).catch(() => { });
        },
    };
}
/** Rebuilds the conversation and finishes the calls that a person decided, before any new model call. */
async function resume(attempt, memory) {
    const { claim, options, ports } = attempt;
    const { progress, snapshot } = claim;
    const aliases = toolAliases([...snapshot.fixedTools, ...snapshot.toolDescriptors.map(({ toolId }) => toolId)]);
    const names = new Map([...aliases].map(([alias, id]) => [id, alias]));
    const name = (id) => names.get(id) ?? id;
    const last = progress.lastSettledStepIndex ?? null;
    const saved = last === null ? null : await memory?.load(last) ?? null;
    const messages = saved ?? [];
    const { asked, answered } = callIndex(messages);
    const open = [];
    const lost = [];
    for (const call of progress.toolCalls) {
        const { toolCallId, tool, situation, status, bytes, argsCanonical, stepIndex = 0 } = call;
        const shown = asked.get(toolCallId);
        if (answered.has(toolCallId))
            continue;
        if (!shown && situation !== "approved" && situation !== "denied" && situation !== "expired")
            continue;
        if (situation === "executed" && status !== null) {
            // Recorded by an attempt that died before the model read it; Scriptum never keeps the output.
            open.push({ toolCallId, toolName: name(tool), reply: { status, bytes, note: "The output was not kept" } });
            continue;
        }
        const outcome = await mediate({ ...options, ...attempt.lease, ports }, { toolCallId, tool, stepIndex, args: argsCanonical ?? shown?.input, signal: attempt.signal });
        if ("endReason" in outcome)
            return over(outcome.endReason);
        if ("stop" in outcome)
            return refusal(outcome.stop);
        if ("aborted" in outcome)
            return attempt.halted;
        if ("pending" in outcome)
            return { outcome: "awaiting_approval" };
        if (shown)
            open.push({ toolCallId, toolName: name(tool), reply: outcome.reply });
        else if (argsCanonical)
            lost.push(restoredCall(toolCallId, name(tool), argsCanonical), results([{ toolCallId, toolName: name(tool), reply: outcome.reply }]));
    }
    for (const [toolCallId, { toolName }] of asked) {
        if (!answered.has(toolCallId) && !open.some(answer => answer.toolCallId === toolCallId))
            open.push({ toolCallId, toolName, reply: { error: "not_executed" } });
    }
    const shown = new Set([...asked.keys(), ...progress.toolCalls.flatMap(call => call.situation === "approved" ? [call.toolCallId] : [])]);
    const note = progressNote(progress, shown, name);
    if (!saved)
        return [briefing(claim, note), ...lost];
    return [...messages, ...(open.length > 0 ? [results(open)] : []), ...lost, ...(note ? [reminder(note)] : [])];
}
/** One reservation, one model call with its tools and one settlement. Returns how the attempt ends, or null to go on. */
async function runStep(attempt, model, memory, messages, stepIndex) {
    const { options, claim, ports } = attempt;
    let step;
    try {
        step = await attempt.orAbort(buildStepTools({ ...options, ...attempt.lease, stepIndex, snapshot: claim.snapshot }, stop => {
            if ("endReason" in stop)
                return attempt.halt(over(stop.endReason));
            if ("crash" in stop)
                attempt.crash ??= { error: stop.crash };
            attempt.halt("error" in stop ? refusal(stop.error) : { outcome: "failed" });
        }));
    }
    catch (error) {
        if (attempt.signal.aborted) {
            if (attempt.outOfTime)
                return attempt.finish("worker_error");
            return attempt.halted ?? { outcome: "failed" };
        }
        if (error instanceof ToolChangedError)
            return attempt.finish("tool_changed");
        if (!(error instanceof RunToolsError))
            throw error;
        // The registry may answer the next attempt; the run stays queued for it.
        return error.code === "unavailable" ? { outcome: "failed", code: "unavailable" } : attempt.finish(error.code);
    }
    const instructions = instructionsOf(claim);
    const schemas = await Promise.all(Object.values(step.tools).map(({ description, inputSchema }) => [description, inputSchema.jsonSchema]));
    const estimatedInputTokens = estimateTokens([instructions, messages, schemas]);
    if (estimatedInputTokens > ports.maxTokensPerStep)
        return attempt.finish("model_error");
    let reserved;
    try {
        reserved = await attempt.orAbort(retried(() => options.scriptum.reserveStep(options.context, {
            ...attempt.lease, stepIndex, estimatedInputTokens,
        })));
    }
    catch (error) {
        if (!attempt.signal.aborted)
            throw error;
        return attempt.outOfTime ? attempt.finish("worker_error") : attempt.halted ?? { outcome: "failed" };
    }
    if (!reserved.ok)
        return refusal(reserved.error);
    const call = { answered: false, usage: null, durationMs: 0, unusableUsage: false, newStep: false };
    let unknownTool = false;
    const generated = await generateText({
        model: meteredModel(attempt, model, call, names => {
            // Decided on the whole answer, before the SDK runs any of its calls.
            unknownTool = names.some(name => !step.aliases.has(name));
            step.blocked = unknownTool;
        }),
        ...(instructions === "" ? {} : { instructions }), messages,
        ...(step.aliases.size > 0 ? { tools: step.tools } : {}),
        maxOutputTokens: reserved.value.grantedMaxOutputTokens, maxRetries: 0, stopWhen: isStepCount(1), abortSignal: attempt.signal,
        async repairToolCall({ toolCall }) {
            if (unknownTool || !step.aliases.has(toolCall.toolName))
                return null;
            await step.rejectInput(toolCall.toolName, toolCall.toolCallId);
            return { ...toolCall, input: "{}" };
        },
        // Prompts and answers belong to the host: no global integration or logger of the SDK receives them.
        telemetry: { isEnabled: false }, onWarning: () => { },
    }).catch(() => null);
    if (attempt.crash)
        throw attempt.crash.error;
    if (!call.answered) {
        if (attempt.halted && !attempt.outOfTime)
            return attempt.halted;
        // Nothing tells what an unanswered call cost, so the reserved value stands.
        const run = await attempt.settle(stepIndex, call, attempt.outOfTime || call.newStep ? "other" : "error");
        if ("code" in run)
            return refusal(run);
        if (attempt.outOfTime)
            return run.endReason ? over(run.endReason) : attempt.finish("worker_error");
        if (call.newStep && !run.endReason)
            return null;
        return run.endReason ? over(run.endReason, run.endReason === "worker_failed" ? "model_error" : undefined) : attempt.finish("model_error");
    }
    const finishReason = call.unusableUsage ? "error" : generated ? finishReasonOf(generated.finishReason) : "other";
    if (generated)
        messages.push(...withoutUnanswered(generated.response.messages, step.unanswered));
    if (!attempt.halted?.endReason && finishReason !== "error")
        await memory?.save(stepIndex, messages);
    // The usage of an answer is real even if the run was cancelled, revoked or stopped while its tools worked.
    const run = await attempt.settle(stepIndex, call, finishReason);
    if ("code" in run)
        return attempt.halted ?? refusal(run);
    if (run.state === "awaiting_approval")
        return { outcome: "awaiting_approval" };
    if (run.endReason)
        return over(run.endReason, run.endReason === "worker_failed" ? "model_error" : undefined);
    if (attempt.outOfTime)
        return attempt.finish("worker_error");
    if (attempt.halted)
        return attempt.halted;
    if (unknownTool)
        return attempt.finish("tool_error");
    if (!generated)
        return attempt.finish("invalid_output");
    if (generated.toolCalls.length > 0) {
        // An answer cut short may name calls that never ran; going on would leave them without a result.
        return finishReason === "stop" || finishReason === "tool-calls" ? null : attempt.finish("invalid_output");
    }
    return finishReason === "stop" ? attempt.finish() : attempt.finish("invalid_output");
}
async function execute(attempt) {
    const { options } = attempt;
    if (attempt.halted)
        return attempt.halted;
    let claimed;
    try {
        claimed = await attempt.orAbort(retried(() => options.scriptum.claimRun(options.context, {
            runId: options.runId, ...(options.leaseMs === undefined ? {} : { leaseMs: options.leaseMs }),
        })));
    }
    catch (error) {
        if (!attempt.signal.aborted)
            throw error;
        return attempt.halted ?? { outcome: "failed" };
    }
    if (!claimed.ok)
        return refusal(claimed.error);
    attempt.claim = claimed.value;
    attempt.startClock();
    const model = resolvedModel(options, attempt.claim);
    if (!model)
        return attempt.finish("model_error");
    if (attempt.claim.snapshot.toolDescriptors.length > 0 && !options.executeExternalTool)
        return attempt.finish("tool_error");
    const memory = await openMemory(attempt);
    const messages = await resume(attempt, memory);
    if (!Array.isArray(messages))
        return messages;
    for (let stepIndex = attempt.claim.progress.nextStepIndex;; stepIndex++) {
        if (attempt.halted)
            return attempt.outOfTime ? attempt.finish("worker_error") : attempt.halted;
        const ending = await runStep(attempt, model, memory, messages, stepIndex);
        if (ending)
            return ending;
    }
}
/**
 * Runs one attempt of a run on the AI SDK: claims it, resumes the approved calls and repeats reserve, model, tools and
 * settle until the run ends, waits for a person or stops being ours. It never accepts a proposal nor publishes.
 */
export async function runScriptumAgent(options) {
    const attempt = new Attempt(options, portsOf(options.scriptum));
    const { signal, cancellation, context, runId } = options;
    const unwatch = cancellation.watch({
        organizationId: context.organizationId, runId, onCancel: () => attempt.halt({ outcome: "cancelled", endReason: "cancelled" }),
    });
    const stop = () => attempt.halt({ outcome: "cancelled" });
    if (signal?.aborted)
        stop();
    signal?.addEventListener("abort", stop, { once: true });
    try {
        const ending = await execute(attempt);
        if (attempt.crash)
            throw attempt.crash.error;
        return attempt.result(ending);
    }
    finally {
        attempt.stopClock();
        signal?.removeEventListener("abort", stop);
        unwatch();
    }
}
