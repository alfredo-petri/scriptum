import { afterAll, beforeAll, expect, it } from "vitest"
import { z } from "zod"
import { createScriptum, type JsonValue, type Result, type Scriptum } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { createWorld, organization, type World } from "./support/world.ts"

let world: World
let service: Scriptum
beforeAll(async () => {
  world = await createWorld(1)
  // A host registry written with permissive (non-strict) schemas: Zod strips unknown keys instead of failing.
  service = createScriptum({
    store: createPostgresStore({ pool: world.db.pool() }), policy: world.policy, languages: ["en"],
    content: {
      nodes: {
        doc: { content: ["paragraph", "demo"] },
        paragraph: { content: ["text"], marks: ["cite"], attrs: z.object({ align: z.string().trim() }).optional() },
        demo: { capability: "demo" },
      },
      marks: { cite: { attrs: z.object({ source: z.string() }) } },
      demos: { chart: { versions: ["1"], props: z.object({ points: z.number().int() }) } },
    },
  })
})
afterAll(async () => { await world?.close() })

const code = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code)
const post = (document: unknown) => ({ language: "en", title: "T", slug: "t", excerpt: "", metadata: {}, document: document as JsonValue })
const paragraphWith = (attrs: unknown) => ({ type: "doc", content: [{ type: "paragraph", attrs, content: [{ type: "text", text: "x" }] }] })

it("Invariant 3: attributes the host schema does not declare, or would change, are refused, never stored", async () => {
  const org = organization(world)
  const refused = {
    nodeAttribute: paragraphWith({ align: "left", onclick: "alert(1)" }),
    transformedValue: paragraphWith({ align: " left " }),
    markAttribute: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "x", marks: [{ type: "cite", attrs: { source: "a", style: "x" } }] }] }] },
    demoProp: { type: "doc", content: [{ type: "demo", attrs: { demoId: "chart", version: "1", props: { points: 3, onload: "x" } } }] },
  }
  for (const [name, document] of Object.entries(refused)) {
    expect(code(await service.createPost(org.editor, post(document))), name).toBe("invalid_input")
  }
  expect(await world.db.fresh("SELECT count(*)::int AS n FROM scriptum_revisions WHERE organization_id = $1", [org.id])).toEqual([{ n: 0 }])

  const accepted = paragraphWith({ align: "left" })
  expect(code(await service.createPost(org.editor, post(accepted)))).toBe("ok")
  expect(await world.db.fresh("SELECT document FROM scriptum_revisions WHERE organization_id = $1", [org.id])).toEqual([{ document: accepted }])
})
