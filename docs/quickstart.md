# Quickstart

Install the editorial core from a Git tag, migrate an empty PostgreSQL database and run a translation from request to publication.

## Requirements

Node 26 LTS, pnpm 11 and PostgreSQL 16, 17 or 18. The host supplies authentication, the access policy and a block registry. No package registry, AI subscription or documentation reader is needed.

## Install

```sh
mkdir my-cms && cd my-cms
pnpm init
pnpm pkg set type=module
pnpm add github:alfredo-petri/scriptum#v0.3.0 pg@^8.23.1 zod@^4
```

The tag ships compiled JavaScript, type declarations and SQL migrations, so installation runs no build scripts. Pin a tag; never depend on a branch.

## Migrate

Run migrations explicitly from your deploy step, never on application start-up:

```ts
import pg from "pg"
import { migrate } from "@alfredo-petri/scriptum/postgres"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
console.log(await migrate(pool)) // { applied: ["0001_editorial_core.sql", "0002_editorial_content.sql"] } the first time, then { applied: [] }
await pool.end()
```

See [operations](operations.md) for backups, failures and rollback.

## End-to-end example

Save as `example.ts` and run `DATABASE_URL=postgres://… node example.ts`. The policy below allows a fixed list of actions to keep the example short; in production, delegate to your own authority as shown in the [reference](reference.md#access-policy).

```ts
import pg from "pg"
import { createScriptum, defineBlocks, type Context, type PolicyAction, type PolicyPort, type Result } from "@alfredo-petri/scriptum"
import { createPostgresStore, migrate } from "@alfredo-petri/scriptum/postgres"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
await migrate(pool)

// Only these Tiptap nodes and marks can be stored; anything else is refused.
const content = defineBlocks({
  nodes: { doc: { content: ["paragraph"] }, paragraph: { content: ["text"], marks: ["bold", "link"] } },
  marks: { bold: {}, link: { capability: "link" } },
})
// Allow an explicit list, so actions added by future releases stay denied until you review them.
const allowed = new Set<PolicyAction>([
  "post.create", "revision.read", "revision.edit", "revision.submit", "revision.approve", "publication.publish",
  "publication.read", "source.read", "translation.request", "translation.complete", "proposal.read", "proposal.decide",
])
const policy: PolicyPort = { authorize: ({ action }) => allowed.has(action) }
const scriptum = createScriptum({ store: createPostgresStore({ pool }), policy, content, languages: ["en", "pt-BR"] })

function ok<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.value
}
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] })
const editor: Context = { organizationId: "acme", actor: { id: "ana", kind: "human" } }
const worker: Context = { organizationId: "acme", actor: { id: "translator", kind: "agent" }, delegationId: "ana-translator" }

// 1. Write the English original.
const { postId, revisionId: source } = ok(await scriptum.createPost(editor, {
  language: "en", title: "Queues", slug: "queues", excerpt: "Why queues matter", metadata: {}, document: doc("Queues decouple work."),
}))

// 2. Request a Brazilian Portuguese translation; repeating the same request returns the same operation.
const request = {
  postId, sourceLanguage: "en", sourceRevisionId: source, targetLanguage: "pt-BR", targetBaseRevisionId: null,
  agent: { version: "translator@1", instructions: "instructions@1", skills: ["glossary@1"], model: "provider/model" },
}
const { operationId } = ok(await scriptum.requestTranslation(editor, request))
console.log("same operation:", ok(await scriptum.requestTranslation(editor, request)).operationId === operationId)

// 3. The worker reads the frozen job, calls its model outside any transaction and reports the result.
const job = ok(await scriptum.getTranslationJob(worker, { operationId }))
const { proposalId, state } = ok(await scriptum.completeTranslation(worker, {
  operationId,
  result: { title: "Filas", slug: "filas", excerpt: "Por que filas importam", metadata: {}, document: doc(`(pt-BR) ${job.source.title}`) },
  usage: { inputTokens: 40, outputTokens: 45, costMicros: 120, durationMs: 800 },
}))
console.log("proposal:", state)

// 4. A human accepts (draft only), reviews, approves and publishes the translation.
const { revisionId } = ok(await scriptum.acceptProposal(editor, { proposalId }))
const ref = { postId, language: "pt-BR", revisionId }
ok(await scriptum.submitForReview(editor, ref))
ok(await scriptum.approve(editor, ref))
ok(await scriptum.publish(editor, { ...ref, expectedPublishedRevisionId: null }))

const page = ok(await scriptum.getPublished(editor, { slug: "filas", language: "pt-BR" }))
console.log("published:", page.title, page.revisionId === revisionId)

// 5. Public listing per language, and the events your cache and sitemap jobs consume.
const listed = ok(await scriptum.listPublished(editor, { language: "pt-BR" }))
const events = ok(await scriptum.listEvents({ organizationId: "acme", after: null }))
console.log("listed:", listed.items.length, "published events:", events.events.filter(event => event.type === "publication.published").length)
await pool.end()
```

Expected output: `same operation: true`, `proposal: pending`, `published: Filas true` and `listed: 1 published events: 1`. The English original stays an unpublished draft: readers never get a fallback language.

## Next steps

- Model publication and conflicts: [editorial workflow](editorial.md).
- Run translation workers and agents: [agent integration](agents.md).
- Define blocks, media and SEO: [content](content.md).
- Serve pages and consume events: [publishing](publishing.md).
- Look up commands, ports, errors and limits: [reference](reference.md).
