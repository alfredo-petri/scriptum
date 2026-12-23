# Documentation MCP

## Setup

Use Git, Node 26 LTS and pnpm 11.8.0. Put the two tagged checkouts side by side. Only the documentation tool uses Morpheus; no design service, AI subscription or database is required. The library itself does not need this server.

```sh
git clone --branch v0.6.0 https://github.com/alfredo-petri/morpheus.git
git clone --branch v0.7.0 https://github.com/alfredo-petri/scriptum.git
pnpm --dir morpheus install --frozen-lockfile
pnpm --dir scriptum install --frozen-lockfile
pnpm --dir scriptum test:docs
```

`test:docs` checks that every guide is served in full and that the server offers no write tool. Set `MORPHEUS_DIR` if the reader is not in `../morpheus`; the former variable and sibling directory names are not read. Start `pnpm --silent docs:mcp` from Scriptum or configure a stdio client with absolute paths:

```json
{
  "command": "node",
  "args": ["/work/morpheus/tools/docs-mcp/server.ts", "/work/scriptum"]
}
```

## Tools

Call `docs_version` then `docs_index` with `{}`. Try `docs_search` with `{"query":"translation"}`, `docs_read` with `{"id":"quickstart"}` and `docs_read_section` with `{"id":"reference","section":"Revocation"}`. Use the exact titles in the index. Every guide in this manual is available, and resources such as `scriptum://docs/agents` return the same Markdown via `resources/read`.

Use the `scriptum-docs` skill over MCP Skills or load `.agents/skills/scriptum-docs/SKILL.md` in compatible clients. Example: “Find the translation workflow and identify which actions need review.” This server only reads documentation: it never writes or publishes content. To let MCP clients author content, mount the tool definitions from `@alfredo-petri/scriptum/mcp` on your own authenticated MCP server ([authoring MCP tools](reference.md#authoring-mcp-tools)); they call the same commands as your UI.

## Troubleshooting

If startup fails, check the sibling directory names, selected tags and frozen installation. A stdio server waits for requests. If you see Morpheus guides, set the second argument to the Scriptum root. Restart after changing guides.

The authoring tools include `create_term`, `localize_term`, `move_term`, `archive_term`, `list_terms`, `schedule_publication`, `cancel_schedule`, `acknowledge_source` and `unpublish`. Require human confirmation for withdrawal. `move_term`, and `create_term` with `parentId`, require a human with `taxonomy.manage` in `*`; they reject cycles, archived parents and levels beyond three. After `unpublish`, republishing needs a new draft, review and approval. A successful move emits `term.moved`. Keep `runDuePublications` in the trusted host scheduler.

The agent tools (`create_agent`, `start_run`, `decide_approval`, `claim_run` and the others) appear only with `createAuthoringTools(scriptum, { languages, agents: true })`; see the [full list](reference.md#authoring-mcp-tools). Require human confirmation for `archive_agent`, `set_budget`, `cancel_run`, `purge_run` and `cancel_agent_schedule`, and keep `runDueAgentSchedules`, `reapRuns`, `runDataRetention` and `recoverRetention` in the scheduler. The [schedule](agents.md#schedules) tools need `schedules: true` as well.

The community tools (`create_contributor`, `create_comment`, `moderate_comment` and 14 others) appear only with `community: true`. Require human confirmation for `erase_contributor`, `withdraw_comment` and `redact_comment`; each also takes `confirm: true`. Keep `eraseCommenter` and `isMediaReferenced` in your host: they have no user context.
