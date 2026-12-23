---
"@alfredo-petri/scriptum": minor
---

Run agents on a schedule and execute their runs with the AI SDK. `createAgentSchedule` starts a run of a fixed agent version at an interval, at most one per window and always under the current permissions of its owner; call `runDueAgentSchedules` from your scheduler, and find the four commands as MCP tools with `createAuthoringTools(scriptum, { languages, agents: true, schedules: true })`. The new entry `@alfredo-petri/scriptum/ai` exports `runScriptumAgent`, which drives a whole run (budget, approvals, tools, resumption, cancellation), and `createRunTools` for your own loop. It needs the optional peer `ai@7.1.16`; nothing else does.

There is no migration. Review policies for the new action `agent.schedule`. `reapRuns` also reports and cancels the schedules of archived agents, and accepts cursors saved by 0.5.0. Calls that a run can never make, and arguments nested thousands of levels deep, are now `invalid_input` instead of revoking the run or throwing, and `regenerateTranslation` refuses operations created by a run. Since 0.5.0, `migrate` waits at most 5 seconds for each lock by default. See the [upgrade steps](docs/releases.md#060).
