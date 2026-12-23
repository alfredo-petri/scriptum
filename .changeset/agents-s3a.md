---
"@alfredo-petri/scriptum": minor
---

Add agents that work under a budget and human approval and can only propose changes. The release has a versioned catalog of agents and skills, monthly budgets in exact micros, idempotent runs, a leased worker protocol (`claimRun`, `reserveStep`, `callRunTool`, `settleStep` and others), approval of individual tool calls, revocation on the next write, retention of run content after 30 days and the host jobs `reapRuns`, `runDataRetention` and `recoverRetention`. Automation is off until `agents: { enabled: true }`; its authoring MCP tools appear only with `createAuthoringTools(scriptum, { languages, agents: true })`. Add durable rotation of due publications with `runDuePublicationsDetailed`, a versioned cursor with a fixed cutoff per cycle and per-item reports; `runDuePublications` is unchanged.

Apply `0004_agents.sql` before deploying (0.4.x writers may stay online) and enable agents only after every instance runs 0.5.0. Review policies for the eleven new actions. `ProposalView` is now a union by `kind` with nullable `usage`: narrow by `kind` before reading translation fields. Stores written for 0.4 keep working without agents. For contributors, `pnpm test:coverage` reports test coverage. See the [upgrade steps](docs/releases.md#050).
