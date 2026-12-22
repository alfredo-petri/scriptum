---
"@alfredo-petri/scriptum": minor
---

Add durable due-publication rotation with `runDuePublicationsDetailed`, a versioned cursor with a fixed per-cycle cutoff, ordered `(publish_at, id, organization_id)` pages, per-item detailed reports and additive `due` telemetry, while keeping the legacy `runDuePublications` contract intact.
