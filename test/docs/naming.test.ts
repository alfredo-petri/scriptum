import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { expect, it } from "vitest"

const root = resolve(import.meta.dirname, "..", "..")
// Spell the former name in parts so this guard never matches itself.
const former = ["mor", "phic"].join("")
const formerPattern = new RegExp(former, "i")

// Only recorded history keeps the former reader name:
// - specs 001 to 003 document contracts approved before the rename;
// - CHANGELOG.md and docs/releases.md record versions up to 0.4.1.
// These exceptions depend on the recorded release headings, never on the current package version.
const HISTORICAL_VERSIONS = new Set(["0.4.1", "0.4.0", "0.3.0", "0.2.1", "0.2.0", "0.1.0"])
const HISTORICAL_FILES = new Set([
  "specs/001-foundation.md",
  "specs/002-editorial-core.md",
  "specs/003-editorial-content.md",
])

function trackedFiles(): string[] {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter(Boolean)
    .filter(file => existsSync(join(root, file)))
}

function offendingLines(path: string, text: string): string[] {
  if (HISTORICAL_FILES.has(path)) return []
  const lines = text.split("\n")
  if (path === "CHANGELOG.md" || path === "docs/releases.md") {
    let section = ""
    const bad: string[] = []
    lines.forEach((line, index) => {
      const heading = /^## (\S+)/.exec(line)
      if (heading) section = heading[1] ?? ""
      if (!formerPattern.test(line) || HISTORICAL_VERSIONS.has(section)) return
      bad.push(`${path}:${index + 1}: ${line}`)
    })
    return bad
  }
  return lines.flatMap((line, index) => formerPattern.test(line) ? [`${path}:${index + 1}: ${line}`] : [])
}

it("keeps the former reader name out of every current path", () => {
  expect(trackedFiles().filter(file => formerPattern.test(file))).toEqual([])
})

it("keeps the former reader name only in explicit historical records", () => {
  const failures = trackedFiles().flatMap(file => {
    const content = readFileSync(join(root, file))
    if (content.includes(0)) return []
    return offendingLines(file, content.toString("utf8"))
  })
  expect(failures).toEqual([])
})

it("runs the documentation contract against Morpheus v0.6.0", () => {
  const workflow = readFileSync(join(root, ".github", "workflows", "docs.yml"), "utf8")
  expect(workflow).toContain("repository: alfredo-petri/morpheus")
  expect(workflow).toContain("ref: v0.6.0")
  expect(workflow).toContain("path: morpheus")
  expect(workflow).toContain("package_json_file: morpheus/package.json")
  expect(workflow).toContain("pnpm --dir morpheus install --frozen-lockfile")
  expect(workflow).toContain("MORPHEUS_DIR: ${{ github.workspace }}/morpheus")
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> }
  expect(manifest.scripts["docs:mcp"]).toContain("MORPHEUS_DIR:-../morpheus")
  expect(manifest.scripts["test:docs"]).toContain("MORPHEUS_DIR:-../morpheus")
})
