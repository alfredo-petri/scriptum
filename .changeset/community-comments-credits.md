---
"@alfredo-petri/scriptum": minor
---

Add contributors, credits, comments and moderation. Revisions carry ordered `credits` to public contributor profiles, readers comment on publications with safe retries, moderators work from a queue with a full history, and `eraseCommenter` removes the personal data of a person while the rows stay anonymous, so replies and moderation keep their context. The 17 commands are MCP tools with `createAuthoringTools(scriptum, { languages, community: true })`. Settings of the host, which an organization may only restrict, choose moderation, replies, credit roles and limits.

Apply `0005_community.sql` before deploying; 0.5.0 and 0.6.0 instances may stay online, and 0.4.x must go through 0.5.0 first. Discussions of posts already published start closed. Review policies for the nine new actions, and turn credits on only after every instance runs 0.7.0. `RevisionComparison` may now name the field `"credits"`. A lock or statement timeout of PostgreSQL returns a retryable `unavailable` instead of being thrown, and `unavailable` has `retryable: false` when a feature is off. The executor ends a run that would wait past its age limit, and keeps the outputs of finished tools when an attempt stops. Listings end only at `cursor: null`. See the [upgrade steps](docs/releases.md#070).
