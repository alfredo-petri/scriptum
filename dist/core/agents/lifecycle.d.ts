import type { AgentsStoreTransaction } from "../types.ts";
import { INHERIT_LIMIT_KEYS, type EndReason } from "./constants.ts";
import type { RunRecord, RunStepRecord } from "./contracts.ts";
export type RunLimits = {
    [K in (typeof INHERIT_LIMIT_KEYS)[number]]: number;
};
/** Limits frozen in the run; rows always carry every key, defaults only cover manual SQL. */
export declare function runLimits(run: Pick<RunRecord, "limits">): RunLimits;
export declare const isFinalRun: (run: Pick<RunRecord, "state">) => boolean;
/** Only `holdLease` stops the clock of a running run: nobody works on it, and the lease just keeps others away. */
export declare const isHeldRun: (run: Pick<RunRecord, "state" | "activeSince">) => boolean;
/** Active time counts only while a lease holds the run: a dead worker stops the clock at its lease expiry. */
export declare function activeMsAt(run: RunRecord, at: Date): number;
/** Terminal deadline already reached, the global age first. */
export declare function expiredReason(run: RunRecord, at: Date): "max_age" | "deadline" | null;
export interface Settlement {
    step: RunStepRecord;
    costMicros: number;
    inputTokens: number | null;
    outputTokens: number | null;
    durationMs: number | null;
    finishReason: string | null;
}
export declare const atReservedValue: (step: RunStepRecord) => Settlement;
/**
 * Settles open reservations once, each in the period that granted it, agent scope before organization.
 * Totals grow by database arithmetic without a ceiling: real usage is recorded even above the reservation.
 */
export declare function settleSteps(tx: AgentsStoreTransaction, org: string, run: RunRecord, settlements: Settlement[], at: Date): Promise<void>;
export interface RunEnd {
    state: "succeeded" | "failed" | "cancelled";
    endReason: EndReason;
    /** Open reservations charged at the reserved value now; others stay open for the valid lease or `reapRuns`. */
    settle?: RunStepRecord[];
}
/**
 * The only path to a final state: cancels pending approvals, ends the attempt and its lease, and returns the single
 * terminal event for the caller to append after its last lock.
 */
export declare function endRun(tx: AgentsStoreTransaction, org: string, run: RunRecord, end: RunEnd, at: Date): Promise<{
    type: string;
    postId: null;
    data: {
        endReason?: "completed" | "cancelled" | "worker_failed" | "revoked" | "agent_archived" | "budget_exhausted" | "step_limit" | "tool_call_limit" | "deadline" | "max_age" | "attempts_exhausted" | "tool_changed";
        runId: string;
    };
}>;
export declare const queuedEvent: (run: RunRecord) => {
    type: string;
    postId: null;
    data: {
        runId: string;
        agentId: string;
        agentVersionId: string;
    };
};
