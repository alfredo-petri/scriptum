import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { discoverTestFiles } from "../test/project-guard.ts"
import type { TestInventory } from "./test-results.ts"

export interface CollectBaseOptions {
  root?: string
  nodeModules?: string
}

const defaultRoot = resolve(import.meta.dirname, "..")
const worker = resolve(import.meta.dirname, "vitest-inventory-worker.ts")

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
  if (!existsSync(nodeModules)) throw new Error(`node_modules not found: ${nodeModules}`)
  symlinkSync(nodeModules, join(directory, "node_modules"), "dir")
}

function collectConfig(directory: string, configName: string): { modules: string[]; tests: Array<{ file: string; name: string; project?: string }> } {
  const run = spawnSync(process.execPath, [worker, configName], { cwd: directory, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
  if (run.error) throw new Error(`inventory worker failed for ${configName}: ${run.error.message}`)
  if (run.status !== 0) throw new Error(`inventory collection failed for ${configName}: ${(run.stderr || run.stdout).trim()}`)
  if (!run.stdout.trim()) throw new Error(`inventory worker produced no output for ${configName}`)
  try {
    return JSON.parse(run.stdout) as { modules: string[]; tests: Array<{ file: string; name: string; project?: string }> }
  } catch (error) {
    throw new Error(`invalid inventory output for ${configName}: ${String(error)}`)
  }
}

/** Discovers and lists every test case on the base checkout through the public Vitest Node API, including skipped tests. */
export function collectBaseInventory(baseRef: string, options: CollectBaseOptions = {}): TestInventory {
  const root = options.root ?? defaultRoot
  const nodeModules = options.nodeModules ?? join(root, "node_modules")
  const commit = resolveBase(baseRef, root)
  const temporary = mkdtempSync(join(tmpdir(), "scriptum-inventory-"))
  try {
    archive(commit, temporary, root, nodeModules)
    const mainConfig = "vitest.config.ts"
    if (!existsSync(join(temporary, mainConfig))) throw new Error(`missing config file: ${mainConfig}`)
    const main = collectConfig(temporary, mainConfig)
    const docs = existsSync(join(temporary, "vitest.docs.config.ts")) ? collectConfig(temporary, "vitest.docs.config.ts") : { modules: [], tests: [] }
    const collectedFiles = new Set([...main.modules, ...docs.modules])
    const discovered = discoverTestFiles(temporary)
    const missing = discovered.filter(file => !collectedFiles.has(file))
    if (missing.length > 0) throw new Error(`test files missing from collection: ${missing.join(", ")}`)
    const tests = [...main.tests, ...docs.tests]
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
