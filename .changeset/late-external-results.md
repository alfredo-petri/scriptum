---
"@alfredo-petri/scriptum": minor
---

Record the outcome of external calls that were in flight when access was revoked. When another write ends the run as `revoked` first, the worker of that attempt may still report the status and size of each call once, until its lease expires, if `callRunTool` allowed the call in that same attempt. Nothing else is authorized, and the run stays ended. Runs that end for another reason, cancellation included, keep refusing it.

Apply `0006_call_release.sql` before deploying; 0.5.0 to 0.7.0 instances may stay online, but they refuse late results and allow calls without the proof. `getRun` may show a result after `run.failed`, without another event. Custom stores need no change: `markRunToolCallAllowed` is optional. See the [upgrade steps](docs/releases.md#080).
