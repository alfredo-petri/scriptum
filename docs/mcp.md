# Documentation MCP

## Setup

Use Git, Node 26 LTS and pnpm 11.8.0. Put the two tagged checkouts side by side. Only the documentation tool uses Morphic; no design service, AI subscription or database is required.

```sh
git clone --branch v0.1.0 https://github.com/alfredo-petri/morphic.git
git clone --branch v0.1.0 https://github.com/alfredo-petri/scriptum.git
pnpm --dir morphic install --frozen-lockfile
pnpm --dir scriptum test:docs
```

Start `pnpm --silent docs:mcp` from Scriptum or configure a stdio client with absolute paths:

```json
{
  "command": "node",
  "args": ["/work/morphic/tools/docs-mcp/server.ts", "/work/scriptum"]
}
```

## Tools

Call `docs_version` then `docs_index` with `{}`. Try `docs_search` with `{"query":"translation"}`, `docs_read` with `{"id":"agents"}` and `docs_read_section` with `{"id":"editorial","section":"Publication"}`. Use the exact titles in the index. Resources such as `scriptum://docs/agents` return the same Markdown via `resources/read`.

Use the `scriptum-docs` skill over MCP Skills or load `.agents/skills/scriptum-docs/SKILL.md` in compatible clients. Example: “Find the translation workflow and identify which actions need review.” No tool in this release writes or publishes content.

## Troubleshooting

If startup fails, check the sibling directory names, selected tags and frozen installation. A stdio server waits for requests. If you see Morphic guides, set the second argument to the Scriptum root. Restart after changing guides.
