# Scriptum

Scriptum is an open-source TypeScript library for headless multilingual publishing with reviewable AI proposals. The host owns identity, access policy and rendering; Scriptum owns revisions, publication, proposals, agent runs and their concurrency rules.

**v0.6.0 ships the editorial core with content and agents** — posts, per-language revisions, explicit review and publication, idempotent translation operations and human-decided proposals; Tiptap documents validated by your block registry, media by key, SEO, comparison and restoration, public reads per language and a gap-free event cursor; versioned agents whose runs have a budget, human approval and no way to publish, started by a person or on a schedule and executed with the AI SDK if you want — with a PostgreSQL adapter, explicit migrations, authoring MCP tool definitions and a read-only documentation MCP server. Use [localized taxonomy](docs/reference.md#taxonomy), [scheduled publication and withdrawal](docs/publishing.md#scheduling-and-withdrawal), [translation acknowledgement](docs/editorial.md#acknowledge-a-source-change), [agent runs and schedules](docs/agents.md) and the [run executor](docs/executor.md).

Start with the [quickstart](docs/quickstart.md) and the [consumer manual](docs/INDEX.md). For documentation over MCP, follow [MCP setup](docs/mcp.md). See [release notes](CHANGELOG.md) and the [maintainer index](aicontext/INDEX.md).

Released through GitHub tags under [MIT](LICENSE). No package registry account required.
