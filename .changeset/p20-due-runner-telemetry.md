---
"@alfredo-petri/scriptum": patch
---

Report telemetry for due publication runs and contain item failures without changing the public API. `runDuePublications` emits one invocation event and one event per examined item with duration, policy attempts and package version. Unexpected item defects stay contained, are counted in the legacy `unavailable` counter, and are observed as `internal_error`, distinct from transient `unavailable` failures. Invalid input and transient listing failures return their existing errors; unexpected listing errors are recorded as `internal_error` and rethrown. No migration or new fields, types or methods; rotation, detailed reports and additive APIs remain planned for 0.5.0.
