# Scriptum user manual

Use `scriptum://docs/index` or `docs_index` to discover the manual shipped with this checkout. Version 0.7.0 ships the multilingual editorial core as a TypeScript library with a PostgreSQL adapter: Tiptap documents validated by your block registry, media by key, SEO, public reads per language with an event cursor, agent runs with budget, human approval, schedules and an AI SDK executor, contributors, credits and moderated comments, and authoring MCP tool definitions.

1. [Install, migrate and run the end-to-end example](quickstart.md).
2. [Edit, review, publish and translate content](editorial.md).
3. [Define documents, blocks, media and SEO](content.md).
4. [Serve published content and keep caches and sitemaps current](publishing.md).
5. [Run agents, schedules and translation workers](agents.md).
6. [Execute runs with the AI SDK](executor.md).
7. [Credit contributors, moderate comments and erase personal data](community.md).
8. [Look up commands, policy, errors, telemetry, limits and MCP tools](reference.md).
9. [Operate migrations, backups and PostgreSQL](operations.md).
10. [Query this manual over MCP](mcp.md).
11. [Check release compatibility and upgrades](releases.md).

Shipped: the commands in the reference, authoring MCP tool definitions to mount on your server, and the read-only documentation server. See [taxonomy](reference.md#taxonomy), [scheduling and withdrawal](publishing.md#scheduling-and-withdrawal) and [source acknowledgement](editorial.md#acknowledge-a-source-change). The editor UI and HTTP or MCP servers stay in your host.
