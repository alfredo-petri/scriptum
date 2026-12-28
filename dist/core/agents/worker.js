import { randomBytes, randomUUID } from "node:crypto";
import { conflict, fail, Failure } from "../failure.js";
import { bytes, deeperThan, digest, isJson, isStorable, MAX_JSON_LEVELS, TOO_DEEP, UNSTORABLE, zodIssues } from "../validation.js";
import { MAX_PERIOD_MICROS, MIN_GRANTED_OUTPUT_TOKENS, periodOf, safeNumberOrNull, stepCostMicros } from "./constants.js";
import { validateArguments } from "./json-schema.js";
import { activeMsAt, endRun, expiredReason, isFinalRun, runLimits, settleSteps } from "./lifecycle.js";
import { isFixedTool, recheckTool } from "./tools.js";
const POLICY_ATTEMPTS = 3;
const EXTERNAL_ARGS_BYTES = 16 * 1024;
const INVALID_JSON = "invalid-json";
const RETRY = Symbol("retry");
const refuse = (code, message, reason, issues) => ({ refuse: new Failure(code, message, issues, reason) });
const refused = (value) => "refuse" in value;
const outcomeOf = (run) => ({ state: run.state, endReason: run.endReason });
function taskReads(run) {
    if (run.taskKind === "revision")
        return run.readLanguages.map(language => ({ action: "revision.read", language }));
    return [{ action: "source.read", language: run.sourceLanguage }, { action: "revision.read", language: run.targetLanguage }];
}
const execute = (run) => ({ action: "run.execute", language: run.targetLanguage });
const taskAction = (run) => ({ action: run.taskKind === "revision" ? "revision.propose" : "translation.complete", language: run.targetLanguage });
const sum = (steps, pick) => steps.reduce((total, step) => total + BigInt(pick(step)), 0n);
/** Usage and cost of the settled steps; a persisted cost outside the safe range makes the total unknown, never rounded. */
export function runTotals(steps) {
    const used = steps.filter(step => step.inputTokens !== null);
    const costs = steps.flatMap(step => step.costMicros === null ? [] : [safeNumberOrNull(step.costMicros)]);
    const exact = costs.every(cost => cost !== null);
    return {
        usage: used.length === 0 ? null : {
            inputTokens: Number(sum(used, step => step.inputTokens)),
            outputTokens: Number(sum(used, step => step.outputTokens ?? 0)),
        },
        costMicros: exact ? safeNumberOrNull(costs.reduce((total, cost) => total + BigInt(cost), 0n)) : null,
    };
}
/**
 * A step whose worker had an answer to save. Only a worker gives a finish reason (`reapRuns` settles an abandoned step
 * without one), and it gives `other` without any token to a step that the provider never answered.
 */
const isAnswered = (step) => step.settledAt !== null && step.finishReason !== null
    && (step.finishReason !== "other" || (step.inputTokens ?? 0) + (step.outputTokens ?? 0) > 0);
export function createWorkerCommands(deps) {
    const { store, policy, input, now, command, parse, credits } = deps;
    function guardEnabled() {
        if (!deps.enabled)
            fail("access_denied", "Automation is disabled");
    }
    /**
     * Authorizes a worker write and runs it under the locks. A caller the authority does not cover (the executor alone, or
     * the delegation for that executor) is refused without a reason or an effect. Only a denial of the delegator, or of the
     * bound delegation for the very executor it was accepted for in the current attempt, reaches `body` as `revoked`, so
     * each command applies its row of the revocation table. Host ports are asked in `prepare`, between the policy and the
     * transaction.
     */
    async function withRun(ctx, meter, target, plan, body) {
        const org = ctx.organizationId;
        const denied = () => fail("access_denied", "Access denied");
        if (ctx.actor.kind !== "agent" || ctx.delegationId === undefined)
            return fail("access_denied", "A delegated executor is required");
        const delegationId = ctx.delegationId;
        const linked = (run) => run.delegationId === null ? plan.claiming === true : run.delegationId === delegationId;
        for (let attempt = 1; attempt <= POLICY_ATTEMPTS; attempt++) {
            const { version, known, holder } = await store.transaction(async (raw) => {
                const tx = raw;
                const version = await tx.readPolicyVersion(org);
                const known = await tx.getRun(org, target.runId, "read");
                const last = known && known.currentAttempt > 0 ? await tx.getRunAttempt(org, known.id, known.currentAttempt, false) : null;
                return { version, known, holder: last?.executorId ?? null };
            });
            if (!known)
                return fail("not_found", "Run not found");
            if (!linked(known))
                return denied();
            meter.policyAttempts = attempt;
            const ids = { postId: known.postId, agentId: known.agentId, agentVersionId: known.agentVersionId, runId: known.id };
            const allows = async (principal, checks) => {
                for (const check of checks) {
                    let allowed;
                    try {
                        allowed = await policy.authorize({ organizationId: org, policyVersion: version, principal, ...ids, ...check });
                    }
                    catch {
                        return fail("unavailable", "The access policy could not decide; retry");
                    }
                    if (allowed !== true)
                        return false;
                }
                return true;
            };
            const executor = { type: "executor", id: ctx.actor.id };
            const delegator = { type: "actor", id: known.delegatorId, kind: "human" };
            const delegation = { type: "delegation", id: delegationId, delegatorId: known.delegatorId, executorId: ctx.actor.id };
            const checks = plan.checks(known);
            const bound = known.delegationId !== null;
            if (!(await allows(executor, checks)))
                return denied();
            const covered = await allows(delegation, checks);
            if (!covered && !(bound && holder === ctx.actor.id))
                return denied();
            const revoked = !covered || !(await allows(delegator, checks));
            const model = known.capability;
            if (typeof model.provider === "string" && typeof model.modelId === "string")
                meter.agent = { provider: model.provider, modelId: model.modelId };
            const ask = async (extra) => await allows(executor, extra) && await allows(delegator, extra) && await allows(delegation, extra);
            const prepared = revoked ? undefined : await plan.prepare?.(known, ask);
            const outcome = await store.transaction(async (raw) => {
                const tx = raw;
                if (await tx.lockPolicyVersion(org) !== version)
                    return RETRY;
                if (plan.lockPost && !(await tx.lockPost(org, known.postId, "share")))
                    return fail("not_found", "Post not found");
                const agent = (await tx.lockAgent(org, known.agentId, "share"));
                const run = (await tx.getRun(org, known.id, "update"));
                // Another delegation may have claimed the run since the policy was asked.
                if (!linked(run))
                    return denied();
                if ((run.delegationId !== null) !== bound)
                    return RETRY;
                const current = run.currentAttempt > 0 ? await tx.getRunAttempt(org, run.id, run.currentAttempt, true) : null;
                // The denial spoke for the executor of an attempt that another claim has replaced since.
                if (!covered && current?.executorId !== ctx.actor.id)
                    return RETRY;
                const holdsToken = target.leaseToken !== undefined && current?.leaseHash === digest(target.leaseToken);
                if (holdsToken && current?.executorId !== ctx.actor.id)
                    return denied();
                return body({ tx, org, agent, run, attempt: current, holdsToken, revoked, at: now() }, prepared);
            });
            if (outcome === RETRY)
                continue;
            if (refused(outcome))
                throw outcome.refuse;
            return outcome.value;
        }
        return fail("unavailable", "The run or its access policy changed during the request; retry");
    }
    /** Ends the run and appends its single terminal event; nothing may be locked after it. */
    async function end(scope, target) {
        await scope.tx.insertEvent(scope.org, await endRun(scope.tx, scope.org, scope.run, target, scope.at));
        return { state: target.state, endReason: target.endReason };
    }
    const failRun = (scope, endReason, settle) => end(scope, { state: "failed", endReason, ...(settle ? { settle } : {}) });
    async function revoke(scope) {
        if (!isFinalRun(scope.run))
            await failRun(scope, "revoked");
        return refuse("access_denied", "The delegation of this run was revoked", "revoked");
    }
    const openSteps = async ({ tx, org, run }) => (await tx.listRunSteps(org, run.id, true)).filter(step => step.settledAt === null);
    const leaseHeld = ({ run, holdsToken, at }) => run.state === "running" && holdsToken && run.leaseExpiresAt !== null && run.leaseExpiresAt > at;
    /**
     * A final transition closes the lease on the run, but its attempt keeps the original deadline: until then the same
     * worker may still record an effect that was already in flight. Only an attempt closed by that transition has a reason;
     * one that had already stopped for an approval or a lost lease has none, and no such window.
     */
    const lateLease = ({ run, attempt, holdsToken, at }) => isFinalRun(run) && holdsToken && attempt !== null && attempt.leaseExpiresAt > at && attempt.endReason !== null;
    /** Gate of ordinary worker writes: revocation, final state, archived agent, lease and deadlines, in this order. */
    async function active(scope) {
        const { run, agent, at } = scope;
        if (scope.revoked)
            return revoke(scope);
        if (isFinalRun(run))
            return refuse("conflict", "The run is already final", run.endReason);
        if (agent.state === "archived") {
            if (run.state === "running")
                await failRun(scope, "agent_archived");
            return refuse("conflict", "The agent is archived", "agent_archived");
        }
        if (!leaseHeld(scope))
            return refuse("conflict", "The lease is no longer valid", "lease");
        const expired = expiredReason(run, at);
        if (!expired)
            return null;
        await failRun(scope, expired);
        return refuse("conflict", "The run reached its time limit", expired);
    }
    /** Every accepted write extends the lease by the duration granted at claim; it never shortens it. */
    async function renew({ tx, org, run, attempt, at }) {
        const leaseExpiresAt = new Date(Math.max(at.getTime() + attempt.leaseMs, run.leaseExpiresAt.getTime()));
        await tx.updateRun(org, run.id, { leaseExpiresAt });
        await tx.renewRunAttempt(org, run.id, attempt.attempt, leaseExpiresAt);
        return leaseExpiresAt;
    }
    const descriptors = (run) => run.toolDescriptors;
    const remainingMs = (run, at) => Math.max(0, runLimits(run).timeoutMs - activeMsAt(run, at));
    const claimRun = (ctx, raw) => command("claimRun", ctx, async (meter) => {
        guardEnabled();
        const data = parse(input.claimRun, raw);
        return withRun(ctx, meter, data, {
            claiming: true,
            // The claim returns the task and approved arguments: it needs the task action and every read of the task.
            checks: run => [execute(run), taskAction(run), ...taskReads(run)],
            prepare: run => Promise.all(descriptors(run).map(tool => recheckTool(deps.tools, ctx.organizationId, tool))),
        }, async (scope, toolChecks) => {
            const { tx, org, run, agent, at } = scope;
            if (scope.revoked)
                return revoke(scope);
            if (isFinalRun(run))
                return refuse("conflict", "The run is already final", run.endReason);
            if (agent.state === "archived") {
                if (run.state === "running")
                    await failRun(scope, "agent_archived");
                return refuse("conflict", "The agent is archived", "agent_archived");
            }
            const limits = runLimits(run);
            const leaseMs = data.leaseMs ?? limits.leaseMs;
            if (leaseMs > limits.leaseMs) {
                fail("invalid_input", "Invalid input", [{ path: "leaseMs", message: `Must be at most ${limits.leaseMs}` }]);
            }
            if (run.state === "running" && run.leaseExpiresAt !== null && run.leaseExpiresAt > at) {
                return refuse("conflict", "Another attempt holds the lease", "lease");
            }
            const expired = expiredReason(run, at);
            if (expired) {
                await failRun(scope, expired);
                return refuse("conflict", "The run reached its time limit", expired);
            }
            if (toolChecks.includes("authoring"))
                fail("invalid_input", "Authoring tools cannot be used in a run");
            if (toolChecks.includes("unavailable"))
                fail("unavailable", "The tool registry could not answer; retry");
            if (toolChecks.includes("tool_changed")) {
                await failRun(scope, "tool_changed", await openSteps(scope));
                return refuse("conflict", "A tool changed since the agent version was created", "tool_changed");
            }
            await tx.getRunMemory(org, run.id, true); // memory comes before approvals in the global lock order
            const approvals = await tx.listRunApprovals(org, run.id, true);
            if (approvals.some(approval => approval.state === "pending")) {
                return refuse("conflict", "The run still has pending approvals", "awaiting_approval");
            }
            if (run.currentAttempt >= limits.maxAttempts) {
                await failRun(scope, "attempts_exhausted");
                return refuse("conflict", "The run has no attempts left", "attempts_exhausted");
            }
            const activeMs = activeMsAt(run, at);
            if (run.currentAttempt > 0)
                await tx.endRunAttempt(org, run.id, run.currentAttempt, at, null);
            const attempt = await tx.incrementRunAttempt(org, run.id);
            const leaseToken = randomBytes(32).toString("base64url");
            const leaseHash = digest(leaseToken);
            const leaseExpiresAt = new Date(at.getTime() + leaseMs);
            await tx.insertRunAttempt(org, {
                runId: run.id, attempt, leaseHash, executorId: ctx.actor.id, claimedAt: at, leaseMs, leaseExpiresAt, endedAt: null, endReason: null,
            });
            await tx.updateRun(org, run.id, {
                state: "running", startedAt: run.startedAt ?? at, activeMs, activeSince: at, leaseHash, leaseExpiresAt,
                ...(run.delegationId === null ? { delegationId: ctx.delegationId } : {}),
            });
            const memoryEpoch = await tx.incrementRunMemoryEpoch(org, run.id);
            const version = (await tx.getAgentVersion(org, run.agentVersionId));
            const skills = [];
            for (const skillVersionId of version.skillVersionIds) {
                const skill = (await tx.getSkillVersion(org, skillVersionId));
                skills.push({ skillVersionId, skillId: skill.skillId, number: skill.number, instructions: skill.instructions, requiredTools: skill.requiredTools });
            }
            const steps = await tx.listRunSteps(org, run.id);
            const calls = await tx.listRunToolCalls(org, run.id);
            const approved = new Map(approvals.filter(approval => approval.state === "approved").map(approval => [approval.toolCallId, approval]));
            const { provider, modelId, maxOutputTokens, pricing } = run.capability;
            const { maxSteps, maxCostMicros, maxToolCalls, maxAttempts, timeoutMs, maxRunAgeMs } = limits;
            const value = {
                snapshot: {
                    runId: run.id, attempt, task: run.taskInput,
                    model: { provider, modelId, maxOutputTokens, pricing },
                    fixedTools: run.fixedTools, toolDescriptors: descriptors(run), memoryEpoch,
                    limits: { maxSteps, maxOutputTokens: limits.maxOutputTokens, maxCostMicros, maxToolCalls, maxAttempts, timeoutMs, maxRunAgeMs },
                },
                agentVersion: {
                    agentVersionId: version.id, agentId: version.agentId, number: version.number, instructions: version.instructions,
                    autonomy: version.autonomy, outputs: version.outputs,
                },
                skills, leaseToken, attempt, memoryEpoch, activeTimeRemainingMs: Math.max(0, timeoutMs - activeMs),
                progress: {
                    nextStepIndex: steps.length,
                    lastSettledStepIndex: steps.findLast(isAnswered)?.stepIndex ?? null,
                    ...runTotals(steps),
                    proposals: (await tx.listRunProposalRefs(org, run.id)).map(({ id, kind, state, toolCallId }) => ({ proposalId: id, kind, state, toolCallId })),
                    toolCalls: calls.map(call => ({
                        toolCallId: call.toolCallId, tool: call.tool, situation: call.situation, status: call.status, bytes: call.bytes, stepIndex: call.stepIndex,
                        ...(call.situation === "approved" ? { argsCanonical: approved.get(call.toolCallId).arguments ?? {} } : {}),
                    })),
                    denied: calls.filter(call => call.situation === "denied").map(({ toolCallId }) => ({ toolCallId, reason: "denied" })),
                    expired: calls.filter(call => call.situation === "expired").map(({ toolCallId }) => ({ toolCallId, reason: "expired" })),
                },
            };
            await tx.insertEvent(org, { type: "run.started", postId: null, data: { runId: run.id, attempt } });
            return { value };
        });
    });
    const renewLease = (ctx, raw) => command("renewLease", ctx, async (meter) => {
        guardEnabled();
        const data = parse(input.renewLease, raw);
        return withRun(ctx, meter, data, { checks: run => [execute(run)] }, async (scope) => await active(scope) ?? { value: { leaseExpiresAt: await renew(scope), activeTimeRemainingMs: remainingMs(scope.run, scope.at) } });
    });
    /**
     * Internal to the executor, as a renewal with its own deadline. The active clock stops, because nobody works until
     * then. A wait that reaches the age limit of the run would only end there, so the run ends now.
     */
    const holdLease = (ctx, { until, ...raw }) => command("renewLease", ctx, async (meter) => {
        guardEnabled();
        const data = parse(input.renewLease, raw);
        return withRun(ctx, meter, data, { checks: run => [execute(run)] }, async (scope) => {
            const blocked = await active(scope);
            if (blocked)
                return blocked;
            const { tx, org, run, at } = scope;
            if (until.getTime() >= run.createdAt.getTime() + runLimits(run).maxRunAgeMs) {
                await failRun(scope, "max_age");
                return refuse("conflict", "The run would reach its age limit before that instant", "max_age");
            }
            await tx.updateRun(org, run.id, { leaseExpiresAt: until, activeMs: activeMsAt(run, at), activeSince: null });
            await tx.renewRunAttempt(org, run.id, run.currentAttempt, until);
            return { value: { leaseExpiresAt: until } };
        });
    });
    /** Largest output grant whose whole step fits what is left, or null below the useful minimum. */
    function grant(run, estimatedInputTokens, remaining) {
        const model = run.capability;
        const ceiling = Math.min(runLimits(run).maxOutputTokens, model.maxOutputTokens);
        const { inputMicrosPerMillion, outputMicrosPerMillion } = model.pricing;
        const spare = remaining * 1000000n - BigInt(estimatedInputTokens) * BigInt(inputMicrosPerMillion);
        if (spare < 0n)
            return null;
        const affordable = outputMicrosPerMillion === 0 ? BigInt(ceiling) : spare / BigInt(outputMicrosPerMillion);
        const outputTokens = affordable < BigInt(ceiling) ? Number(affordable) : ceiling;
        if (outputTokens < MIN_GRANTED_OUTPUT_TOKENS)
            return null;
        return { outputTokens, reservedMicros: Number(stepCostMicros({ inputTokens: estimatedInputTokens, outputTokens }, model.pricing)) };
    }
    const reserveStep = (ctx, raw) => command("reserveStep", ctx, async (meter) => {
        guardEnabled();
        const data = parse(input.reserveStep, raw);
        return withRun(ctx, meter, data, { checks: run => [execute(run)] }, async (scope) => {
            const { tx, org, run, at } = scope;
            const blocked = await active(scope);
            if (blocked)
                return blocked;
            const steps = await tx.listRunSteps(org, run.id, true);
            const existing = steps.find(step => step.stepIndex === data.stepIndex);
            if (existing) {
                if (existing.attempt !== run.currentAttempt || existing.estimatedInputTokens !== data.estimatedInputTokens) {
                    return refuse("conflict", "The step was already reserved with other values");
                }
                await renew(scope);
                return { value: { stepIndex: existing.stepIndex, reservedMicros: existing.reservedMicros, grantedMaxOutputTokens: existing.grantedMaxOutputTokens } };
            }
            if (data.stepIndex !== steps.length)
                return refuse("conflict", `The next step of this run is ${steps.length}`);
            // A pending approval only stops the run in settleStep, so a new model call must wait for it.
            if (steps.some(step => step.attempt === run.currentAttempt && step.settledAt === null)) {
                return refuse("conflict", "Settle the open step before reserving the next one");
            }
            const limits = runLimits(run);
            if (data.stepIndex >= limits.maxSteps) {
                await failRun(scope, "step_limit");
                return refuse("conflict", "The run reached its step limit", "step_limit");
            }
            await tx.listRunApprovals(org, run.id, true);
            const period = periodOf(at);
            const lockScope = async (agentId) => {
                const budget = await tx.lockBudgetScope(org, agentId);
                const row = await tx.getBudgetPeriod(org, agentId, period, true);
                return { agentId, row, limitMicros: row ? row.limitMicros : budget?.limitMicros ?? null };
            };
            const agentBudget = await lockScope(run.agentId);
            const orgBudget = await lockScope(null);
            if (orgBudget.limitMicros === null)
                return refuse("conflict", "The organization budget is not configured", "budget_unconfigured");
            /** Settled plus reserved, or null when a manual write left a total outside the safe range. */
            const committed = (row) => {
                if (!row)
                    return 0n;
                const settled = safeNumberOrNull(row.settledMicros);
                const reserved = safeNumberOrNull(row.reservedMicros);
                return settled === null || reserved === null ? null : BigInt(settled) + BigInt(reserved);
            };
            const model = run.capability;
            const worstStep = stepCostMicros({ inputTokens: deps.maxTokensPerStep, outputTokens: deps.maxTokensPerStep }, model.pricing);
            const spent = sum(steps, step => step.costMicros ?? step.reservedMicros);
            let remaining = BigInt(limits.maxCostMicros) - spent;
            for (const { row, limitMicros } of [agentBudget, orgBudget]) {
                const used = committed(row);
                if (used === null || used + worstStep > BigInt(MAX_PERIOD_MICROS)) {
                    remaining = null;
                    break;
                }
                if (limitMicros !== null && BigInt(limitMicros) - used < remaining)
                    remaining = BigInt(limitMicros) - used;
            }
            const granted = remaining === null || remaining < 0n ? null : grant(run, data.estimatedInputTokens, remaining);
            if (!granted) {
                await failRun(scope, "budget_exhausted");
                return refuse("conflict", "The budget cannot cover another step", "budget_exhausted");
            }
            const { reservedMicros, outputTokens: grantedMaxOutputTokens } = granted;
            await tx.insertRunStep(org, run.id, {
                runId: run.id, stepIndex: data.stepIndex, attempt: run.currentAttempt, estimatedInputTokens: data.estimatedInputTokens,
                grantedMaxOutputTokens, reservedMicros, costMicros: null, inputTokens: null, outputTokens: null, durationMs: null,
                finishReason: null, settledAt: null, createdAt: at,
            });
            // Both scopes always record the reservation, so a ceiling set later still releases exactly what was reserved.
            for (const { agentId, row, limitMicros } of [agentBudget, orgBudget]) {
                const { id } = row ?? await tx.insertBudgetPeriod(org, agentId, period, limitMicros);
                await tx.shiftBudgetPeriod(org, id, { settledMicros: 0, reservedMicros });
                await tx.insertBudgetLedger(org, { agentId, period, runId: run.id, kind: "reserve", amountMicros: reservedMicros });
            }
            await renew(scope);
            return { value: { stepIndex: data.stepIndex, reservedMicros, grantedMaxOutputTokens } };
        });
    });
    const settleStep = (ctx, raw) => command("settleStep", ctx, async (meter) => {
        guardEnabled();
        const data = parse(input.settleStep, raw);
        return withRun(ctx, meter, data, { checks: run => [execute(run)] }, async (scope) => {
            const { tx, org, run, agent, at } = scope;
            const step = await tx.getRunStep(org, run.id, data.stepIndex, true);
            const owner = step && step.attempt !== run.currentAttempt ? await tx.getRunAttempt(org, run.id, step.attempt, true) : scope.attempt;
            const owned = step !== null && owner?.leaseHash === digest(data.leaseToken);
            if (owned && owner.executorId !== ctx.actor.id)
                return fail("access_denied", "Access denied");
            const settledView = (record, outcome) => ({
                stepIndex: data.stepIndex, costMicros: record.costMicros === null ? null : safeNumberOrNull(record.costMicros),
                reservedMicros: step.reservedMicros, run: outcome,
            });
            if (owned && step.settledAt !== null) {
                const same = step.durationMs === data.durationMs && step.finishReason === data.finishReason
                    && step.inputTokens === (data.usage?.inputTokens ?? null) && step.outputTokens === (data.usage?.outputTokens ?? null);
                if (same)
                    return { value: settledView(step, outcomeOf(run)) };
                return scope.revoked ? revoke(scope) : refuse("conflict", "The step was already settled", "settled");
            }
            if (!owned || !(leaseHeld(scope) || lateLease(scope))) {
                if (scope.revoked)
                    return revoke(scope);
                if (step)
                    return refuse("conflict", "The lease is no longer valid", "lease");
                return await active(scope) ?? refuse("conflict", "The step has no open reservation", "settled");
            }
            const model = run.capability;
            const costMicros = data.usage ? Number(stepCostMicros(data.usage, model.pricing)) : step.reservedMicros;
            if (data.usage)
                meter.usage = { ...data.usage, costMicros, durationMs: data.durationMs };
            const pending = (await tx.listRunApprovals(org, run.id, true)).some(approval => approval.state === "pending");
            await settleSteps(tx, org, run, [{
                    step, costMicros, inputTokens: data.usage?.inputTokens ?? null, outputTokens: data.usage?.outputTokens ?? null,
                    durationMs: data.durationMs, finishReason: data.finishReason,
                }], at);
            const settled = { costMicros };
            if (isFinalRun(run))
                return { value: settledView(settled, outcomeOf(run)) };
            const overStepCeiling = data.usage !== null && (data.usage.inputTokens > deps.maxTokensPerStep || data.usage.outputTokens > deps.maxTokensPerStep);
            const endReason = scope.revoked ? "revoked"
                : agent.state === "archived" ? "agent_archived"
                    : expiredReason(run, at) ?? (overStepCeiling || costMicros > step.reservedMicros ? "budget_exhausted"
                        : data.finishReason === "error" ? "worker_failed" : null);
            if (endReason)
                return { value: settledView(settled, await failRun(scope, endReason)) };
            if (!pending) {
                await renew(scope);
                return { value: settledView(settled, outcomeOf(run)) };
            }
            await tx.endRunAttempt(org, run.id, run.currentAttempt, at, null);
            await tx.updateRun(org, run.id, {
                state: "awaiting_approval", activeMs: activeMsAt(run, at), activeSince: null, leaseHash: null, leaseExpiresAt: null,
            });
            await tx.insertEvent(org, { type: "run.awaiting_approval", postId: null, data: { runId: run.id } });
            return { value: settledView(settled, { state: "awaiting_approval", endReason: null }) };
        });
    });
    /** Revision a run reads in a language: frozen by the task, or the current one for the other languages of a revision task. */
    async function taskRevisionId(tx, org, run, language) {
        const task = run.taskInput;
        if (task.kind === "translation")
            return language === task.sourceLanguage ? task.sourceRevisionId : task.targetBaseRevisionId;
        if (language === task.targetLanguage)
            return task.baseRevisionId;
        return (await tx.getVariant(org, run.postId, language))?.currentRevisionId ?? null;
    }
    async function readVariant({ tx, org, run }, language, { revisionId, publishedRevisionId, creditRoles }) {
        if (await taskRevisionId(tx, org, run, language) !== revisionId)
            return RETRY;
        const revision = revisionId ? await credits.withCredits(tx, org, await tx.getRevision(org, revisionId)) : null;
        if (!revision)
            return { language, current: null, published: null };
        // A model copies what it reads: credits that a proposal could not repeat, as those of an archived contributor, are left out.
        const content = deps.contentOf({ ...revision, credits: await credits.copyable(tx, org, revision.credits, creditRoles) });
        // Only the publication the policy was asked about; one that appeared since then is simply not shown.
        const publication = revision.id === publishedRevisionId ? await tx.getPublication(org, run.postId, language) : null;
        return {
            language,
            current: { revisionId: revision.id, state: revision.state, content },
            published: publication?.revisionId === revision.id
                ? { revisionId: revision.id, content, publishedAt: publication.publishedAt.toISOString() }
                : null,
        };
    }
    /** A Scriptum tool that this run can call: chosen by the version and made for the kind of its task. */
    const usableTool = (run, tool) => run.fixedTools.includes(tool)
        && (tool === "read_task_variant" || tool === (run.taskKind === "revision" ? "propose_revision" : "propose_translation"));
    /** Deterministic validation of a call against the version of the run: tool known, schema and size. */
    function evaluate(run, data) {
        const args = data.args ?? null;
        if (data.inputError === undefined && deeperThan(args, MAX_JSON_LEVELS)) {
            return { hash: digest(JSON.stringify(args)), issues: [{ path: "args", message: TOO_DEEP }] };
        }
        if (data.inputError !== undefined || !isJson(args)) {
            return { hash: INVALID_JSON, issues: [{ path: "args", message: "Arguments are not valid JSON" }] };
        }
        const hash = digest(args);
        if (!isStorable(args))
            return { hash, issues: [{ path: "args", message: UNSTORABLE }] };
        if (isFixedTool(data.tool)) {
            if (!usableTool(run, data.tool))
                return { hash, issues: [{ path: "tool", message: "Not a tool of this run" }] };
            const invalid = (error) => ({ hash, issues: zodIssues(error).map(issue => ({ ...issue, path: `args${issue.path ? `.${issue.path}` : ""}` })) });
            if (data.tool === "read_task_variant") {
                const parsed = input.readTaskVariantArgs.safeParse(args);
                return parsed.success ? { hash, issues: null, language: parsed.data.language } : invalid(parsed.error);
            }
            if (data.tool === "propose_revision") {
                const parsed = input.proposeRevisionArgs.safeParse(args);
                return parsed.success ? { hash, issues: null, content: parsed.data.content } : invalid(parsed.error);
            }
            const parsed = input.proposeTranslationArgs.safeParse(args);
            return parsed.success ? { hash, issues: null, content: parsed.data.result } : invalid(parsed.error);
        }
        const descriptor = descriptors(run).find(tool => tool.toolId === data.tool);
        if (!descriptor)
            return { hash, issues: [{ path: "tool", message: "Not a tool of this run" }] };
        if (bytes(args) > EXTERNAL_ARGS_BYTES)
            return { hash, issues: [{ path: "args", message: "Arguments are limited to 16 KiB" }] };
        const issues = validateArguments(descriptor.inputSchema, args);
        return { hash, issues: issues.length > 0 ? issues : null };
    }
    /** Language the model asked for, before the arguments are trusted. */
    const requestedLanguage = (args) => {
        const language = typeof args === "object" && args !== null ? args.language : undefined;
        return typeof language === "string" ? language : null;
    };
    /** Policy of one call: `run.execute` plus what the kind of tool uses; host and MCP tools always need every task read. */
    function toolChecks(run, tool, args) {
        // A tool the run cannot call is an invalid call: nobody is asked for, or revoked over, an action the task never needs.
        if (isFixedTool(tool) && !usableTool(run, tool))
            return [execute(run)];
        if (tool === "read_task_variant") {
            const language = requestedLanguage(args);
            if (language === null || !run.readLanguages.includes(language))
                return [execute(run)];
            return [execute(run), { action: run.taskKind === "translation" && language === run.sourceLanguage ? "source.read" : "revision.read", language }];
        }
        if (tool === "propose_revision")
            return [execute(run), { action: "revision.propose", language: run.targetLanguage }];
        if (tool === "propose_translation") {
            return [execute(run), { action: "translation.complete", language: run.targetLanguage },
                ...(run.sourceLanguage ? [{ action: "source.read", language: run.sourceLanguage }] : [])];
        }
        return descriptors(run).some(({ toolId }) => toolId === tool) ? [execute(run), ...taskReads(run)] : [execute(run)];
    }
    async function prepareCall(ctx, run, data, evaluated, ask) {
        const org = ctx.organizationId;
        const prepared = { tool: "same", content: null, revisionId: null, publishedRevisionId: null, creditRoles: null };
        const descriptor = descriptors(run).find(tool => tool.toolId === data.tool);
        if (descriptor)
            return { ...prepared, tool: await recheckTool(deps.tools, org, descriptor) };
        if (evaluated.issues || run.taskInput === null)
            return prepared;
        if (evaluated.content) {
            const existing = await store.transaction(tx => tx.getRunToolCall(org, run.id, data.toolCallId));
            // A replay returns the stored proposal without validating the document again.
            if (existing?.situation === "executed")
                return prepared;
            try {
                const checked = await deps.validContent(evaluated.content);
                const path = `args.${run.taskKind === "revision" ? "content" : "result"}.credits`;
                return { ...prepared, content: { checked, credited: await credits.check(org, evaluated.content.credits, path) } };
            }
            catch (error) {
                if (!(error instanceof Failure) || error.error.code !== "invalid_input")
                    throw error;
                return { ...prepared, content: { issues: error.error.issues ?? [{ path: "args", message: error.message }] } };
            }
        }
        const language = evaluated.language;
        if (!run.readLanguages.includes(language))
            return prepared;
        const { revisionId, published, credited } = await store.transaction(async (tx) => {
            const revisionId = await taskRevisionId(tx, org, run, language);
            const publication = revisionId ? await tx.getPublication(org, run.postId, language) : null;
            return {
                revisionId, published: revisionId !== null && publication?.revisionId === revisionId,
                credited: revisionId !== null && (await credits.of(tx, org, revisionId)).length > 0,
            };
        });
        const visible = published && await ask([{ action: "publication.read", language }]);
        return { ...prepared, revisionId, publishedRevisionId: visible ? revisionId : null, creditRoles: await credits.rolesFor(org, async () => credited) };
    }
    /**
     * The primitive that proves releases, only if the store both names it in its mark and has it: a wrapper may copy one
     * without the other. Without it the store neither writes a proof nor vouches for the `allowedAttempt` that it returns.
     */
    const releaseProof = (tx) => deps.releasesProven ? tx.markRunToolCallAllowed : undefined;
    /**
     * Proves, in the transaction that answers `allowed`, that this attempt was allowed the call; an approval or an earlier
     * attempt does not prove it.
     */
    async function proveRelease({ tx, org, run }, toolCallId, call) {
        const prove = releaseProof(tx);
        if (!prove || call?.allowedAttempt === run.currentAttempt)
            return;
        if (!(await prove.call(tx, org, run.id, toolCallId, run.currentAttempt))) {
            fail("unavailable", "The store could not record that the call was allowed; retry");
        }
    }
    const callRunTool = (ctx, raw) => command("callRunTool", ctx, async (meter) => {
        guardEnabled();
        const data = parse(input.callRunTool, raw);
        let evaluated;
        return withRun(ctx, meter, data, {
            lockPost: data.tool === "propose_revision" || data.tool === "propose_translation",
            checks: run => toolChecks(run, data.tool, data.args),
            prepare: (run, ask) => {
                evaluated = evaluate(run, data);
                return prepareCall(ctx, run, data, evaluated, ask);
            },
        }, async (scope, ready) => {
            const { tx, org, run, at } = scope;
            const blocked = await active(scope);
            if (blocked)
                return blocked;
            const prepared = ready;
            const { toolCallId, tool, stepIndex } = data;
            if (tool === "read_task_variant" && run.fixedTools.includes(tool)) {
                const language = requestedLanguage(data.args);
                if (language !== null && !run.readLanguages.includes(language))
                    return fail("access_denied", "The language is outside the task");
            }
            const call = await tx.getRunToolCall(org, run.id, toolCallId, true);
            if (call && (call.tool !== tool || call.stepIndex !== stepIndex))
                return refuse("conflict", "The call was registered with other values");
            if (call?.situation === "denied" || call?.situation === "expired")
                return { value: { kind: "denied", reason: call.situation } };
            if (call && call.argsHash !== evaluated.hash)
                return refuse("conflict", "The call was registered with other arguments");
            const invalid = (issues) => refuse("invalid_input", "Invalid tool arguments", undefined, issues ?? []);
            if (call?.situation === "invalid_input") {
                // Same call, same answer: no new row, count or telemetry (spec 004, R4).
                meter.silent = true;
                return invalid(evaluated.issues);
            }
            const record = async (situation) => {
                if (call)
                    await tx.updateRunToolCall(org, run.id, toolCallId, { situation });
                else
                    await tx.insertRunToolCall(org, run.id, { toolCallId, tool, stepIndex, argsHash: evaluated.hash, situation, status: null, bytes: null });
            };
            const recordInvalid = async (issues) => {
                await record("invalid_input");
                await renew(scope);
                return invalid(issues);
            };
            if (!call) {
                const step = await tx.getRunStep(org, run.id, stepIndex, true);
                if (!step || step.attempt !== run.currentAttempt || step.settledAt !== null)
                    return refuse("conflict", "The call does not belong to an open step");
                if ((await tx.listRunToolCalls(org, run.id)).length >= runLimits(run).maxToolCalls) {
                    await failRun(scope, "tool_call_limit");
                    return refuse("conflict", "The run reached its tool call limit", "tool_call_limit");
                }
            }
            if (call?.situation !== "executed") {
                if (prepared.tool === "unavailable")
                    return fail("unavailable", "The tool registry could not answer; retry");
                if (prepared.tool === "tool_changed") {
                    await failRun(scope, "tool_changed", await openSteps(scope));
                    return refuse("conflict", "The tool changed since the agent version was created", "tool_changed");
                }
                if (prepared.tool === "authoring") {
                    const issues = [{ path: "tool", message: "Authoring tools cannot be used in a run" }];
                    return call ? invalid(issues) : recordInvalid(issues);
                }
            }
            const descriptor = descriptors(run).find(({ toolId }) => toolId === tool);
            // What was registered with these arguments stands, whatever the limits of this instance say now.
            if (call?.situation === "pending") {
                const approval = (await tx.findApprovalByToolCall(org, run.id, toolCallId, true));
                return { value: { kind: "approval_required", approvalId: approval.id } };
            }
            if (call?.situation === "cancelled" || (call?.situation === "executed" && descriptor))
                return refuse("conflict", "The call is already concluded");
            if (call?.situation === "executed" && tool !== "read_task_variant")
                return replayProposal(scope, toolCallId);
            if (evaluated.issues)
                return call?.situation === "executed" ? invalid(evaluated.issues) : recordInvalid(evaluated.issues);
            if (prepared.content && "issues" in prepared.content)
                return recordInvalid(prepared.content.issues);
            if (!call) {
                const effect = descriptor?.effect ?? (tool === "read_task_variant" ? "read" : "propose");
                const { autonomy } = (await tx.getAgentVersion(org, run.agentVersionId));
                const needsApproval = effect === "external" || (effect === "propose" && autonomy === "supervised")
                    || deps.requireApproval.effects.includes(effect) || deps.requireApproval.tools.includes(tool);
                if (needsApproval) {
                    await record("pending");
                    const approvalId = randomUUID();
                    await tx.insertApproval(org, {
                        id: approvalId, runId: run.id, toolCallId, tool, effect, arguments: data.args, state: "pending",
                        decidedBy: null, decidedAt: null, expiresAt: new Date(at.getTime() + runLimits(run).approvalMs), createdAt: at,
                    });
                    await renew(scope);
                    await tx.insertEvent(org, { type: "approval.requested", postId: null, data: { approvalId, runId: run.id, tool, effect } });
                    return { value: { kind: "approval_required", approvalId } };
                }
            }
            if (descriptor) {
                // An approval is only consumed by recordToolResult, so the call keeps its situation while the effect is out.
                if (!call)
                    await record("allowed");
                await proveRelease(scope, toolCallId, call);
                const lease = await renew(scope);
                const window = at.getTime() + runLimits(run).allowedSeconds * 1_000;
                return { value: { kind: "allowed", toolCallId, validUntil: new Date(Math.min(lease.getTime(), window)), idempotencyKey: `${run.id}:${toolCallId}` } };
            }
            if (evaluated.language !== undefined) {
                const result = await readVariant(scope, evaluated.language, prepared);
                if (result === RETRY)
                    return RETRY;
                if (call?.situation !== "executed")
                    await record("executed");
                await renew(scope);
                return { value: { kind: "executed", toolCallId, result } };
            }
            return propose(ctx, scope, { toolCallId, call, content: evaluated.content, prepared, record, recordInvalid });
        });
    });
    /** A consumed proposal call answers with the stored proposal, or with the stale outcome it had. */
    async function replayProposal({ tx, org, run }, toolCallId) {
        const existing = (await tx.listRunProposalRefs(org, run.id)).find(proposal => proposal.toolCallId === toolCallId);
        if (!existing)
            return { value: { kind: "executed", toolCallId, outcome: "stale" } };
        const operation = existing.operationId ? { operationId: existing.operationId } : {};
        return {
            value: { kind: "executed", toolCallId, proposalId: existing.id, result: { proposalId: existing.id, ...operation, state: existing.state, created: false } },
        };
    }
    async function propose(ctx, scope, proposed) {
        const { tx, org, run } = scope;
        const { toolCallId, call, prepared } = proposed;
        if (!prepared.content || "issues" in prepared.content)
            return RETRY;
        const task = run.taskInput;
        const current = async (language) => (await tx.getVariant(org, run.postId, language))?.currentRevisionId ?? null;
        const targetBase = task.kind === "translation" ? task.targetBaseRevisionId : task.baseRevisionId;
        const converged = await current(run.targetLanguage) === targetBase
            && (task.kind === "revision" || await current(task.sourceLanguage) === task.sourceRevisionId);
        if (!converged) {
            // An unapproved call leaves no trace and may be retried; an approved one is consumed with this outcome.
            if (!call)
                return fail("stale", "The task revisions are no longer current");
            await proposed.record("executed");
            await renew(scope);
            return { value: { kind: "executed", toolCallId, outcome: "stale" } };
        }
        let mediaKeys;
        try {
            mediaKeys = await deps.verifyMedia(tx, org, prepared.content.checked);
            await deps.verifyTerms(tx, org, proposed.content.terms);
            await credits.verify(tx, org, prepared.content.credited);
        }
        catch (error) {
            if (!(error instanceof Failure) || error.error.code !== "invalid_input")
                throw error;
            return proposed.recordInvalid(error.error.issues ?? []);
        }
        await proposed.record("executed");
        const proposalId = randomUUID();
        const origin = task.kind === "translation"
            ? { operationId: randomUUID(), sourceLanguage: task.sourceLanguage, sourceRevisionId: task.sourceRevisionId }
            : { operationId: null, sourceLanguage: null, sourceRevisionId: null };
        if (task.kind === "translation") {
            const generation = `run:${run.id}/${toolCallId}`;
            const model = run.capability;
            const limits = runLimits(run);
            const operation = {
                id: origin.operationId,
                keyHash: digest([org, run.delegatorId, "translate", run.postId, task.sourceLanguage, task.sourceRevisionId, task.targetLanguage, run.agentVersion, generation]),
                payloadHash: digest({ targetBaseRevisionId: targetBase, generation }),
                delegatorId: run.delegatorId, postId: run.postId, sourceLanguage: task.sourceLanguage, sourceRevisionId: task.sourceRevisionId,
                targetLanguage: task.targetLanguage, targetBaseRevisionId: targetBase,
                // Operational reference only: instructions and skills stay in the version catalog.
                agent: { version: run.agentVersion, instructions: "", skills: [], model: `${model.provider}/${model.modelId}` },
                options: {},
                limits: { maxOutputTokens: limits.maxOutputTokens, maxCostMicros: limits.maxCostMicros, timeoutMs: limits.timeoutMs },
                generation, regeneratesOperationId: null, status: "requested", proposalId: null,
            };
            if (!(await tx.insertOperation(org, operation)))
                fail("key_conflict", "The same operation already exists");
        }
        await tx.insertAgentProposal(org, {
            id: proposalId, kind: task.kind, ...origin, postId: run.postId, targetLanguage: run.targetLanguage, targetBaseRevisionId: targetBase,
            agentVersion: run.agentVersion, agentId: run.agentId, agentVersionId: run.agentVersionId, runId: run.id, toolCallId,
            executorId: ctx.actor.id, state: "pending", mediaKeys, result: deps.contentOf(proposed.content), usage: null,
            decidedBy: null, acceptedRevisionId: null,
        });
        if (origin.operationId)
            await tx.completeOperation(org, origin.operationId, proposalId);
        await renew(scope);
        await tx.insertEvent(org, {
            type: "proposal.created", postId: run.postId,
            data: {
                proposalId, kind: task.kind, runId: run.id, targetBaseRevisionId: targetBase, state: "pending",
                ...(origin.operationId ? { operationId: origin.operationId, sourceRevisionId: origin.sourceRevisionId } : {}),
            },
        });
        const operation = origin.operationId ? { operationId: origin.operationId } : {};
        return { value: { kind: "executed", toolCallId, proposalId, result: { proposalId, ...operation, state: "pending", created: true } } };
    }
    const recordToolResult = (ctx, raw) => command("recordToolResult", ctx, async (meter) => {
        guardEnabled();
        const data = parse(input.recordToolResult, raw);
        return withRun(ctx, meter, data, { checks: run => [execute(run)] }, async (scope) => {
            const { tx, org, run, agent, at } = scope;
            const { toolCallId, status, bytes: size } = data;
            const recorded = (outcome) => ({ value: { toolCallId, status, bytes: size, run: outcome } });
            const call = await tx.getRunToolCall(org, run.id, toolCallId, true);
            const eligible = call !== null && !isFixedTool(call.tool)
                && (call.status !== null || call.situation === "allowed" || call.situation === "approved");
            // Eligibility comes before the delegator's policy, the lease and the final state.
            if (!eligible)
                return refuse("conflict", "The call was not allowed", "not_allowed");
            const revokedAccess = () => refuse("access_denied", "The delegation of this run was revoked", "revoked");
            if (call.status !== null) {
                if (scope.revoked)
                    return revokedAccess();
                return call.status === status && call.bytes === size ? recorded(outcomeOf(run)) : refuse("conflict", "Another result was already recorded");
            }
            // Another write ended the run as revoked while the effect was out. The last lock was the one of the call, so the
            // deadline is compared with the time after it, and nothing else of the revoked access is needed.
            const revokedLate = run.endReason === "revoked" && releaseProof(tx) !== undefined && call.allowedAttempt === run.currentAttempt
                && lateLease({ ...scope, at: now() });
            if (!revokedLate) {
                const archivedLate = run.endReason === "agent_archived";
                if (scope.revoked ? !leaseHeld(scope) : isFinalRun(run) && !archivedLate) {
                    return scope.revoked ? revokedAccess() : refuse("conflict", "The run is already final", run.endReason);
                }
                if (!leaseHeld(scope) && !(archivedLate && lateLease(scope)))
                    return refuse("conflict", "The lease is no longer valid", "lease");
            }
            await tx.updateRunToolCall(org, run.id, toolCallId, { situation: "executed", status, bytes: size });
            if (isFinalRun(run))
                return recorded(outcomeOf(run));
            // The effect already happened: it is recorded even when this write is also the one that ends the run.
            const endReason = scope.revoked ? "revoked" : agent.state === "archived" ? "agent_archived" : expiredReason(run, at);
            if (endReason)
                return recorded(await failRun(scope, endReason));
            await renew(scope);
            return recorded(outcomeOf(run));
        });
    });
    const finishRun = (ctx, raw) => command("finishRun", ctx, async (meter) => {
        guardEnabled();
        const data = parse(input.finishRun, raw);
        return withRun(ctx, meter, data, { checks: run => [execute(run)] }, async (scope) => {
            const blocked = await active(scope);
            if (blocked)
                return blocked;
            const endReason = data.outcome === "succeeded" ? "completed" : data.code === "tool_changed" ? "tool_changed" : "worker_failed";
            await end(scope, { state: data.outcome, endReason, settle: await openSteps(scope) });
            return { value: { runId: scope.run.id, state: data.outcome, endReason } };
        });
    });
    const registerMemoryWrite = (ctx, raw) => command("registerMemoryWrite", ctx, async (meter) => {
        guardEnabled();
        const data = parse(input.registerMemoryWrite, raw);
        return withRun(ctx, meter, data, { checks: run => [execute(run)] }, async (scope) => {
            const { tx, org, run } = scope;
            const blocked = await active(scope);
            if (blocked)
                return blocked;
            if (data.attempt !== run.currentAttempt)
                return refuse("conflict", "The attempt was superseded", "lease");
            const memory = (await tx.getRunMemory(org, run.id, true)) ?? conflict("claim", "The run has no memory record");
            if (memory.sealedAt !== null)
                return refuse("conflict", "The run memory is sealed for removal", "claim");
            if (!memory.required)
                await tx.updateRunMemoryRequired(org, run.id, true);
            await renew(scope);
            return { value: { memoryEpoch: memory.epoch } };
        });
    });
    return { claimRun, renewLease, reserveStep, settleStep, callRunTool, recordToolResult, finishRun, registerMemoryWrite, holdLease };
}
