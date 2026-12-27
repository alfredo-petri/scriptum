import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { discoverTestFiles } from "../test/project-guard.ts"
import type { TestInventory } from "./test-results.ts"

export interface CollectBaseOptions {
  root?: string
  nodeModules?: string
}

const defaultRoot = resolve(import.meta.dirname, "..")

function git(args: string[], root: string): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
}

function resolveBase(ref: string, root: string): string {
  if (/^0+$/.test(ref)) return git(["rev-parse", "HEAD^"], root)
  try {
    return git(["merge-base", "HEAD", ref], root)
  } catch {
    return git(["rev-parse", ref], root)
  }
}

function archive(commit: string, directory: string, root: string, nodeModules: string) {
  const result = spawnSync("tar", ["-x", "-C", directory], {
    cwd: root,
    input: execFileSync("git", ["archive", commit], { cwd: root, maxBuffer: 64 * 1024 * 1024 }),
  })
  if (result.status !== 0) throw new Error(`git archive failed: ${result.stderr?.toString()}`)
  symlinkSync(nodeModules, join(directory, "node_modules"), "dir")
}

function list(directory: string, files: readonly string[], nodeModules: string, docs: boolean): Array<{ file: string; name: string }> {
  if (files.length === 0) return []
  const config = join(directory, docs ? "inventory.docs.config.ts" : "inventory.config.ts")
  const setup = join(directory, "inventory.global-setup.ts")
  if (!docs) {
    writeFileSync(setup, `import type { TestProject } from "vitest/node"
export default function setup(project: TestProject) {
  project.provide("adminUrl", process.env.SCRIPTUM_TEST_ADMIN_URL ?? "")
  project.provide("postgresContainer", process.env.SCRIPTUM_TEST_POSTGRES_CONTAINER ?? "")
}
`)
  }
  writeFileSync(config, `import { defineConfig } from "vitest/config"
export default defineConfig({ test: {
  include: ${JSON.stringify(files)},
  ${docs ? "" : 'globalSetup: ["./inventory.global-setup.ts"],'} testTimeout: 30_000, hookTimeout: 60_000,
} })
`)
  const run = spawnSync(process.execPath, [
    join(nodeModules, "vitest", "vitest.mjs"), "list", "-c", config, "--json",
  ], { cwd: directory, encoding: "utf8" })
  if (run.status !== 0) throw new Error(`vitest list failed in ${directory}: ${run.stderr || run.stdout}`)
  if (!run.stdout.trim()) throw new Error(`vitest list produced no JSON in ${directory} (status ${run.status}): ${run.stderr}`)
  const listed = JSON.parse(run.stdout) as Array<{ name: string; file: string }>
  return listed.map(entry => ({
    file: relative(directory, entry.file).split(sep).join("/"),
    name: entry.name,
  }))
}

/** Discovers and lists every test case on the base checkout with the same file discovery used by the guard. */
export function collectBaseInventory(baseRef: string, options: CollectBaseOptions = {}): TestInventory {
  const root = options.root ?? defaultRoot
  const nodeModules = options.nodeModules ?? join(root, "node_modules")
  const commit = resolveBase(baseRef, root)
  const temporary = mkdtempSync(join(tmpdir(), "scriptum-inventory-"))
  try {
    archive(commit, temporary, root, nodeModules)
    const discovered = discoverTestFiles(temporary)
    const docsFiles = discovered.filter(file => file.startsWith("test/docs/"))
    const mainFiles = discovered.filter(file => !file.startsWith("test/docs/"))
    const tests = [...list(temporary, mainFiles, nodeModules, false), ...list(temporary, docsFiles, nodeModules, true)]
    return {
      ref: commit,
      tests: tests.sort((a, b) => `${a.file} ${a.name}`.localeCompare(`${b.file} ${b.name}`)),
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

function cli(args: string[]): void {
  const [command, ...rest] = args
  const ref = command === "base" ? rest[0] : command === "candidate" ? "HEAD" : undefined
  const output = command === "base" ? rest[1] : command === "candidate" ? rest[0] : undefined
  if (!ref || !output) {
    console.error("usage: node scripts/test-inventory.ts base <base-ref> <output-file>\n       node scripts/test-inventory.ts candidate <output-file>")
    process.exit(2)
  }
  const inventory = collectBaseInventory(ref)
  mkdirSync(dirname(resolve(output)), { recursive: true })
  writeFileSync(resolve(output), `${JSON.stringify(inventory, null, 2)}\n`)
  console.log(`${command === "candidate" ? "Candidate" : "Base"} inventory: ${inventory.ref.slice(0, 12)}, ${inventory.tests.length} tests`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) cli(process.argv.slice(2))
