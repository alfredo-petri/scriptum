import { execFileSync, spawnSync } from "node:child_process"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { planChanged, type ChangePlan } from "./test-change-plan.ts"

const root = resolve(import.meta.dirname, "..")

function changedFiles(base: string): string[] {
  const tracked = execFileSync("git", ["diff", "--name-only", base], { cwd: root, encoding: "utf8" }).split("\n")
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split("\n")
  return [...new Set([...tracked, ...untracked].filter(Boolean))]
}

function run(args: string[]): number {
  console.log(`> pnpm ${args.join(" ")}`)
  return spawnSync("pnpm", args, { cwd: root, stdio: "inherit" }).status ?? 1
}

function parseArgs(args: string[]): { plan: boolean; files?: string[] } {
  let plan = false
  let files: string[] | undefined
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg === "--plan") plan = true
    else if (arg === "--files") {
      const value = args[++index]
      if (!value) throw new Error("--files requires a comma-separated list")
      files = value.split(",").map(file => file.trim()).filter(Boolean)
    } else throw new Error(`unknown argument: ${arg}`)
  }
  return { plan, ...(files ? { files } : {}) }
}

function execute(plan: ChangePlan): number {
  for (const reason of plan.reasons) console.error(`! ${reason}`)
  if (plan.needsDirected && plan.selections.length === 0) {
    console.error("Seleção local dirigida necessária; a CI valida a suíte completa. Ex.: pnpm test:postgres test/a01-translation-convergence.test.ts")
    return 2
  }
  if (plan.selections.length === 0) {
    console.log("Nenhum teste local selecionado; a CI valida a suíte completa.")
    return 0
  }
  let status = 0
  for (const selection of plan.selections) {
    const args = selection.project === "docs"
      ? ["exec", "vitest", "run", "-c", "vitest.docs.config.ts", ...selection.files]
      : ["exec", "vitest", "run", "--project", selection.project, ...selection.files]
    const current = run(args)
    if (current !== 0) status = current
  }
  if (plan.needsDirected) console.error("Demais mudanças ficam à validação da CI; use seleção dirigida se precisar rodar mais testes localmente.")
  return status
}

function cli(args: string[]): void {
  const options = parseArgs(args)
  const base = process.env.SCRIPTUM_TEST_CHANGED_BASE ?? "origin/main"
  const files = options.files ?? changedFiles(base)
  const plan = planChanged(files, root)
  if (options.plan) {
    console.log(JSON.stringify(plan, null, 2))
    return
  }
  process.exit(execute(plan))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) cli(process.argv.slice(2))
