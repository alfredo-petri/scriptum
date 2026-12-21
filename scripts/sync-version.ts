/** Writes the manifest version into src/core/version.ts after `changeset version`. */
import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }
const target = join(root, "src", "core", "version.ts")
const source = readFileSync(target, "utf8")
const next = source.replace(/export const packageVersion = "[^"]*"/, `export const packageVersion = ${JSON.stringify(version)}`)
if (next === source && !source.includes(JSON.stringify(version))) throw new Error("packageVersion declaration not found")
writeFileSync(target, next)
