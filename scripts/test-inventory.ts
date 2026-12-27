import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve, sep } from "node:path"
import type { TestInventory } from "./test-results.ts"

const root = resolve(import.meta.dirname, "..")
const [command, ...rest] = process.argv.slice(2)
if (command !== "base") {
  console.error("usage: node scripts/test-inventory.ts base <base-ref> <output-file>")
  process.exit(2)
}
const [baseRef, output] = rest
if (!baseRef || !output) {
  console.error("usage: node scripts/test-inventory.ts base <base-ref> <output-file>")
  process.exit(2)
}

function git(args: string[], cwd = root): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
}

function resolveBase(ref: string): string {
  if (/^0+$/.test(ref)) return git(["rev-parse", "HEAD^"])
  try {
    return git(["merge-base", "HEAD", ref])
  } catch {
    return git(["rev-parse", ref])
  }
}

function archive(commit: string, directory: string) {
  const result = spawnSync("tar", ["-x", "-C", directory], {
    cwd: root,
    input: execFileSync("git", ["archive", commit], { cwd: root, maxBuffer: 64 * 1024 * 1024 }),
  })
  if (result.status !== 0) throw new Error(`git archive failed: ${result.stderr?.toString()}`)
  symlinkSync(join(root, "node_modules"), join(directory, "node_modules"), "dir")
}

function collect(directory: string): Array<{ file: string; name: string }> {
  const setup = join(directory, "inventory.global-setup.ts")
  writeFileSync(setup, `import type { TestProject } from "vitest/node"
export default function setup(project: TestProject) {
  project.provide("adminUrl", process.env.SCRIPTUM_TEST_ADMIN_URL ?? "")
  project.provide("postgresContainer", process.env.SCRIPTUM_TEST_POSTGRES_CONTAINER ?? "")
}
`)
  const config = join(directory, "inventory.config.ts")
  writeFileSync(config, `import { defineConfig } from "vitest/config"
export default defineConfig({ test: {
  include: ["test/**/*.test.ts", "test/**/*.test.tsx", "test/**/*.spec.ts", "test/**/*.spec.tsx"],
  exclude: ["test/docs/**"], globalSetup: ["./inventory.global-setup.ts"], testTimeout: 30_000, hookTimeout: 60_000,
} })
`)
  const docsConfig = join(directory, "inventory.docs.config.ts")
  writeFileSync(docsConfig, `import { defineConfig } from "vitest/config"
export default defineConfig({ test: {
  include: ["test/docs/**/*.test.ts", "test/docs/**/*.test.tsx", "test/docs/**/*.spec.ts", "test/docs/**/*.spec.tsx"],
  testTimeout: 30_000, hookTimeout: 60_000,
} })
`)
  const run = spawnSync(process.execPath, [
    join(root, "node_modules", "vitest", "vitest.mjs"), "list", "-c", config, "--json",
  ], { cwd: directory, encoding: "utf8" })
  if (run.status !== 0) throw new Error(`vitest list failed in ${directory}: ${run.stderr || run.stdout}`)
  if (!run.stdout.trim()) throw new Error(`vitest list produced no JSON in ${directory} (status ${run.status}): ${run.stderr}`)
  const listed = JSON.parse(run.stdout) as Array<{ name: string; file: string }>
  const normalized = listed.map(entry => ({
    file: relative(directory, entry.file).split(sep).join("/"),
    name: entry.name,
  }))
  const docs = spawnSync(process.execPath, [
    join(root, "node_modules", "vitest", "vitest.mjs"), "list", "-c", docsConfig, "--json",
  ], { cwd: directory, encoding: "utf8" })
  if (docs.status !== 0) throw new Error(`vitest docs list failed in ${directory}: ${docs.stderr || docs.stdout}`)
  if (!docs.stdout.trim()) throw new Error(`vitest docs list produced no JSON in ${directory} (status ${docs.status}): ${docs.stderr}`)
  const docsListed = JSON.parse(docs.stdout) as Array<{ name: string; file: string }>
  for (const entry of docsListed) {
    normalized.push({ file: relative(directory, entry.file).split(sep).join("/"), name: entry.name })
  }
  return normalized
}

const commit = resolveBase(baseRef)
const temporary = mkdtempSync(join(tmpdir(), "scriptum-inventory-"))
try {
  archive(commit, temporary)
  const tests = collect(temporary)
  const inventory: TestInventory = { ref: commit, tests: tests.sort((a, b) => `${a.file} ${a.name}`.localeCompare(`${b.file} ${b.name}`)) }
  mkdirSync(dirname(resolve(output)), { recursive: true })
  writeFileSync(resolve(output), `${JSON.stringify(inventory, null, 2)}\n`)
  console.log(`Base inventory: ${commit.slice(0, 12)}, ${tests.length} tests`)
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
