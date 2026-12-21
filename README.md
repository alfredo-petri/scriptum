# Scriptum

Scriptum is an open-source TypeScript library for headless multilingual publishing and reviewable AI translations. The host owns identity, access policy and rendering; Scriptum owns revisions, publication, translation proposals and their concurrency rules.

**v0.2.1 ships the editorial core** — posts, per-language revisions, explicit review and publication, idempotent translation operations and human-decided proposals — with a PostgreSQL adapter, explicit migrations and a read-only documentation MCP server. Editor UI, HTTP and authoring MCP servers are planned.

Start with the [quickstart](docs/quickstart.md) and the [consumer manual](docs/INDEX.md). For documentation over MCP, follow [MCP setup](docs/mcp.md). See [release notes](CHANGELOG.md) and the [maintainer index](aicontext/INDEX.md).

Released through GitHub tags under [MIT](LICENSE). No package registry account required.
