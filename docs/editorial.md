# Editorial integration contract

This guide lets you plan an integration. No CMS API is exported by v0.1.0.

## Storage and identity

Configure organization, actor, default language and available translations in the host. Supply an access policy, a media adapter and repositories. The first planned adapters target Fastify, Drizzle and PostgreSQL. Scope all records, unique keys, jobs and reads to the organization.

## Documents

Each post has a stable ID. Localized revisions contain title, slug, excerpt, metadata and a structured document. Use a Tiptap editor and validate JSON blocks against a registered schema. Render text, code, tables, diagrams, media with localized alt text and approved demos; reject unregistered executable content. Store media keys rather than provider URLs. No Git build is needed to edit an article.

## Publication

Draft → review → approved → published. Check the base revision and current permission before every transition. A proposal can be accepted into a draft without publishing it. On conflict, compare versions and submit a new draft. Restoration keeps the previous publication history.

For example, publish an English technical article, then request a Brazilian Portuguese translation. Link both by post ID. If the source changes during translation, flag the proposal as stale. Show only published language variants in navigation and SEO.

## Planned integrations

The editor, API and MCP share operations for content, taxonomy, media, contributors, moderation, revisions, scheduling and publication. Use an adapter for the host's identity and policy; a contributor editing their own draft need not have publish rights. Follow the [agent workflow](agents.md) for automated suggestions.
