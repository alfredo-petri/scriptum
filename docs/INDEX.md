# Scriptum user manual

Use `scriptum://docs/index` or `docs_index` to discover the manual shipped with this checkout. Version 0.3.0 ships the multilingual editorial core as a TypeScript library with a PostgreSQL adapter: Tiptap documents validated by your block registry, media by key, SEO, public reads per language with an event cursor, and authoring MCP tool definitions.

1. [Install, migrate and run the end-to-end example](quickstart.md).
2. [Edit, review, publish and translate content](editorial.md).
3. [Define documents, blocks, media and SEO](content.md).
4. [Serve published content and keep caches and sitemaps current](publishing.md).
5. [Run translation workers and plan agents](agents.md).
6. [Look up commands, policy, errors, telemetry, limits and MCP tools](reference.md).
7. [Operate migrations, backups and PostgreSQL](operations.md).
8. [Query this manual over MCP](mcp.md).
9. [Check release compatibility and upgrades](releases.md).

Shipped: the commands in the reference, authoring MCP tool definitions to mount on your server, and the read-only documentation server. Planned: taxonomy, scheduling and unpublishing (0.4.0), agent catalog and execution. The editor UI and HTTP or MCP servers stay in your host.
