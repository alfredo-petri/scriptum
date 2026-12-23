import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { expect, it } from "vitest"

const root = resolve(import.meta.dirname, "..", "..")
// Spell the former name in parts so this guard never matches itself.
const former = ["mor", "phic"].join("")
const formerPattern = new RegExp(former, "i")

// Only recorded history and the 0.4.2 migration keep the former reader name:
// - specs 001 to 003 document contracts approved before the rename;
// - CHANGELOG.md and docs/releases.md record versions up to 0.4.1;
// - docs/releases.md section 0.4.2 may map the former names to the new ones and run the
//   commands that update a legacy checkout, only on explicit mapping or command lines.
// These exceptions depend on the recorded release headings, never on the current package version.
const HISTORICAL_VERSIONS = new Set(["0.4.1", "0.4.0", "0.3.0", "0.2.1", "0.2.0", "0.1.0"])
const HISTORICAL_FILES = new Set([
  "specs/001-foundation.md",
  "specs/002-editorial-core.md",
  "specs/003-editorial-content.md",
])
const currentVariable = "MORPHEUS_DIR"
const currentDirectory = "../morpheus"
const formerVariable = `${former.toUpperCase()}_DIR`
const formerDirectory = `../${former}`
const migrationMappings = [
  { from: formerVariable, to: currentVariable },
  { from: formerDirectory, to: currentDirectory },
]

function isMappingLine(line: string): boolean {
  return migrationMappings.some(({ from, to }) => line.includes(from) && line.includes(to))
}

function isLegacyCheckoutCommand(line: string): boolean {
  return line.startsWith(`git -C ${formerDirectory} `) || line.trim() === `mv ${formerDirectory} ${currentDirectory}`
}

function releaseSection(version: string): string {
  const releases = readFileSync(join(root, "docs", "releases.md"), "utf8")
  const start = releases.indexOf(`## ${version}\n`)
  expect(start).toBeGreaterThanOrEqual(0)
  const end = releases.indexOf("\n## ", start + 1)
  return releases.slice(start, end === -1 ? undefined : end)
}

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
      const migrationMapping = path === "docs/releases.md" && section === "0.4.2" && isMappingLine(line)
      const migrationCommand = path === "docs/releases.md" && section === "0.4.2" && isLegacyCheckoutCommand(line)
      if (!formerPattern.test(line) || HISTORICAL_VERSIONS.has(section) || migrationMapping || migrationCommand) return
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

it("anchors the 0.4.2 migration exception to that release and its mapping lines", () => {
  const guide = [
    "## 0.4.2",
    "",
    `- \`${formerVariable}\` became \`${currentVariable}\`; the former variable is not read.`,
    `- The sibling checkout \`${formerDirectory}\` became \`${currentDirectory}\`; the former directory is not discovered.`,
  ].join("\n")
  expect(offendingLines("docs/releases.md", guide)).toEqual([])
  expect(offendingLines("docs/releases.md", guide.replace("## 0.4.2", "## 0.4.3"))).toHaveLength(2)
  expect(offendingLines("docs/releases.md", `## 0.4.2\n${formerVariable} is unused`)).toHaveLength(1)
  expect(offendingLines("other.md", guide)).toHaveLength(2)
  const legacyCommand = `git -C ${formerDirectory} remote set-url origin https://github.com/alfredo-petri/morpheus.git`
  expect(offendingLines("docs/releases.md", `## 0.4.2\n\`\`\`sh\n${legacyCommand}\n\`\`\``)).toEqual([])
  expect(offendingLines("docs/releases.md", `## 0.4.3\n\`\`\`sh\n${legacyCommand}\n\`\`\``)).toHaveLength(1)
  expect(offendingLines("docs/releases.md", `## 0.4.2\nSee ${formerDirectory} for the legacy checkout.`)).toHaveLength(1)
})

it("documents both former names beside the new names in the 0.4.2 migration note", () => {
  const lines = releaseSection("0.4.2").split("\n")
  for (const { from, to } of migrationMappings) {
    expect(lines.some(line => line.includes(from) && line.includes(to)), `${from} beside ${to}`).toBe(true)
  }
})

it("runs both 0.4.2 migration routes from the Scriptum root to the same sibling checkout", () => {
  const section = releaseSection("0.4.2")
  expect(section.toLowerCase()).toContain("from the scriptum checkout root")
  const blocks = [...section.matchAll(/```sh\n([\s\S]*?)```/g)].map(match => match[1] ?? "")
  expect(blocks).toHaveLength(2)
  const scriptumRoot = "/work/scriptum"
  const fromRoot = (path: string) => resolve(scriptumRoot, path)
  const destinations = new Set<string>()
  for (const block of blocks) {
    const install = [...block.matchAll(/pnpm --dir (\S+) install --frozen-lockfile/g)].map(match => fromRoot(match[1] ?? ""))
    expect(install).toHaveLength(1)
    destinations.add(install[0]!)
    expect(block.trimEnd().endsWith("pnpm test:docs")).toBe(true)
  }
  expect(destinations.size).toBe(1)
  const [destination] = [...destinations]
  expect(destination).toBe(fromRoot(currentDirectory))
  const cloneLine = blocks.flatMap(block => block.split("\n")).find(line => line.startsWith("git clone "))
  expect(cloneLine).toBeDefined()
  expect(fromRoot(cloneLine!.split(/\s+/).at(-1)!)).toBe(destination)
  const existing = blocks.find(block => block.includes(`git -C ${formerDirectory} `))
  expect(existing).toBeDefined()
  expect(existing).toContain("remote set-url origin https://github.com/alfredo-petri/morpheus.git")
  expect(existing).toContain("fetch origin tag v0.6.0")
  expect(existing).toContain("checkout v0.6.0")
  expect(existing).toContain(`mv ${formerDirectory} ${currentDirectory}`)
})

it("announces the package version at the top of the reference manual", () => {
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }
  const reference = readFileSync(join(root, "docs", "reference.md"), "utf8")
  expect(reference.split("\n")[2]).toBe(`Public contract of \`@alfredo-petri/scriptum\` v${version}. Everything not listed here is internal.`)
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
