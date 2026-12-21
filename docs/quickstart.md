# Quickstart

Install the editorial core from a Git tag, migrate an empty PostgreSQL database and run a translation from request to publication.

## Requirements

Node 26 LTS, pnpm 11 and PostgreSQL 16, 17 or 18. The host supplies authentication, the access policy and a block schema. No package registry, AI subscription or documentation reader is needed.

## Install

```sh
mkdir my-cms && cd my-cms
pnpm init
pnpm pkg set type=module
pnpm add github:alfredo-petri/scriptum#v0.2.0 pg@^8.23.1 zod@^4
```

The tag ships compiled JavaScript, type declarations and SQL migrations, so installation runs no build scripts. Pin a tag; never depend on a branch.

## Migrate

Run migrations explicitly from your deploy step, never on application start-up:

```ts
import pg from "pg"
import { migrate } from "@alfredo-petri/scriptum/postgres"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
console.log(await migrate(pool)) // { applied: ["0001_editorial_core.sql"] } the first time, then { applied: [] }
await pool.end()
```

See [operations](operations.md) for backups, failures and rollback.

## End-to-end example

Save as `example.ts` and run `DATABASE_URL=postgres://… node example.ts`. The policy below allows everything to keep the example short; in production, delegate to your own authority as shown in the [reference](reference.md#access-policy).

```ts
import pg from "pg"
import { z } from "zod"
import { createScriptum, type Context, type PolicyPort, type Result } from "@alfredo-petri/scriptum"
import { createPostgresStore, migrate } from "@alfredo-petri/scriptum/postgres"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
await migrate(pool)

const blocks = z.object({
  type: z.literal("doc"),
  blocks: z.array(z.object({ type: z.literal("paragraph"), text: z.string() })),
})
const policy: PolicyPort = { authorize: () => true }
const scriptum = createScriptum({ store: createPostgresStore({ pool }), policy, blocks, languages: ["en", "pt-BR"] })

function ok<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.value
}
const doc = (text: string) => ({ type: "doc", blocks: [{ type: "paragraph", text }] })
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
await pool.end()
```

Expected output: `same operation: true`, `proposal: pending` and `published: Filas true`. The English original stays an unpublished draft: readers never get a fallback language.

## Next steps

- Model publication and conflicts: [editorial workflow](editorial.md).
- Run translation workers and agents: [agent integration](agents.md).
- Look up commands, ports, errors and limits: [reference](reference.md).
