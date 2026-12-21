import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { afterAll, beforeAll, expect, it } from "vitest"
import { content, createWorld, organization, type World } from "./support/world.ts"

const root = resolve(import.meta.dirname, "..")
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }

let world: World
beforeAll(async () => { world = await createWorld(1) })
afterAll(async () => { await world?.close() })

it("H07: the core never touches the file system, so bundlers can include it", () => {
  for (const dir of ["src/core", "dist/core"]) {
    for (const file of readdirSync(join(root, dir)).filter(name => /\.(ts|js)$/.test(name))) {
      expect(readFileSync(join(root, dir, file), "utf8"), `${dir}/${file}`).not.toMatch(/node:fs|readFileSync/)
    }
  }
})

it("H07: telemetry reports the version in the manifest", async () => {
  const org = organization(world)
  world.telemetry.length = 0
  await world.instances[0]!.createPost(org.editor, { language: "en", ...content("Queues", "queues") })
  expect(world.telemetry.map(event => event.packageVersion)).toEqual([manifest.version])
})
