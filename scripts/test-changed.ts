import { execFileSync, spawnSync } from "node:child_process"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const base = process.env.SCRIPTUM_TEST_CHANGED_BASE ?? "origin/main"

function changedFiles(): string[] {
  const tracked = execFileSync("git", ["diff", "--name-only", base], { cwd: root, encoding: "utf8" }).split("\n")
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split("\n")
  return [...new Set([...tracked, ...untracked].filter(Boolean))]
}

function run(args: string[]): number {
  console.log(`> pnpm ${args.join(" ")}`)
  return spawnSync("pnpm", args, { cwd: root, stdio: "inherit" }).status ?? 1
}

const changed = changedFiles()
let status = run(["exec", "vitest", "run", "--changed", base, "--passWithNoTests"])
const docsTouched = changed.some(file =>
  file.startsWith("docs/") || file.startsWith("test/docs/") || file === "vitest.docs.config.ts" ||
  file === ".github/workflows/ci.yml" || file === "test/projects.ts" || file === "package.json" ||
  file === "README.md" || file === "CHANGELOG.md" || file.startsWith("specs/") || file.startsWith("aicontext/"))
if (docsTouched && status === 0) {
  status = run(["exec", "vitest", "run", "-c", "vitest.docs.config.ts"])
}
process.exit(status)
