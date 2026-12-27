import { existsSync, readFileSync } from "node:fs"
import { basename, join, posix, resolve } from "node:path"
import ts from "typescript"
import { isTestFile } from "../test/project-guard.ts"
import { projectNames, projects, projectOfFile, shardOfFile, type ProjectName } from "../test/projects.ts"

export interface ChangeSelection {
  project: ProjectName
  files: string[]
}

export interface ChangePlan {
  selections: ChangeSelection[]
  docs: boolean
  needsDirected: boolean
  reasons: string[]
}

export interface DependencyIndex {
  mainTests: Set<string>
  reverse: Map<string, Set<string>>
}

const rootDefault = resolve(import.meta.dirname, "..")
const broadFiles = new Set([
  "package.json", "pnpm-lock.yaml", "tsconfig.json", "tsconfig.build.json", "vitest.config.ts", "test/projects.ts",
])
const graphCache = new Map<string, DependencyIndex>()

const normalize = (file: string) => file.replaceAll("\\", "/").replace(/^\.\//, "")
const isDocsPath = (file: string) =>
  file === "README.md" || file === "CHANGELOG.md" || file.startsWith("docs/") || file.startsWith("specs/") ||
  file.startsWith("aicontext/") || file.startsWith("test/docs/") || file === ".github/workflows/ci.yml" ||
  file === "vitest.docs.config.ts"
const isMigrationSql = (file: string) => /^migrations\/[^/]+\.sql$/.test(file)

function resolveLocal(from: string, specifier: string, root: string): string | undefined {
  if (!specifier.startsWith(".") && !specifier.startsWith("/")) return undefined
  const base = specifier.startsWith("/")
    ? posix.normalize(specifier)
    : posix.normalize(posix.join(posix.dirname(from), specifier))
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`, `${base}/index.ts`, `${base}/index.tsx`]
  return candidates.find(candidate => !candidate.startsWith("../") && existsSync(join(root, candidate)))
}

function dependencyIndex(root = rootDefault): DependencyIndex {
  const cached = graphCache.get(root)
  if (cached) return cached
  const mainTests = new Set<string>()
  for (const project of projectNames) {
    if (project === "docs") continue
    for (const file of projects[project]) if (existsSync(join(root, file))) mainTests.add(file)
  }
  const reverse = new Map<string, Set<string>>()
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const full = join(root, file)
    if (!existsSync(full)) return
    const text = readFileSync(full, "utf8")
    for (const imported of ts.preProcessFile(text, true, true).importedFiles) {
      const target = resolveLocal(file, imported.fileName, root)
      if (!target) continue
      const dependents = reverse.get(target) ?? new Set<string>()
      dependents.add(file)
      reverse.set(target, dependents)
      visit(target)
    }
  }
  for (const file of mainTests) visit(file)
  const index = { mainTests, reverse }
  graphCache.set(root, index)
  return index
}

function affectedTests(changed: string, index: DependencyIndex): string[] {
  const found = new Set<string>()
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const dependent of index.reverse.get(file) ?? []) {
      if (index.mainTests.has(dependent)) found.add(dependent)
      visit(dependent)
    }
  }
  visit(changed)
  return [...found].sort()
}

export function planChanged(changedFiles: readonly string[], root = rootDefault): ChangePlan {
  const changed = [...new Set(changedFiles.map(normalize).filter(Boolean))].sort()
  const index = dependencyIndex(root)
  const selections = new Map<ProjectName, Set<string>>()
  const reasons: string[] = []
  let needsDirected = false
  let docs = false
  let migrations = false

  const addFile = (file: string) => {
    const project = projectOfFile(file)
    if (!project) return false
    const set = selections.get(project) ?? new Set<string>()
    set.add(file)
    selections.set(project, set)
    if (project === "docs") docs = true
    return true
  }

  for (const file of changed) {
    if (broadFiles.has(file)) {
      needsDirected = true
      reasons.push(`broad manifest/config change: ${file}; use a directed project/test selection and leave the rest to CI`)
      continue
    }
    if (isTestFile(file)) {
      if (!shardOfFile(file)) {
        needsDirected = true
        reasons.push(`test file is not assigned to a project: ${file}; the guard and CI will reject it`)
      } else addFile(file)
      continue
    }
    if (isMigrationSql(file)) {
      migrations = true
      continue
    }
    if (isDocsPath(file)) {
      docs = true
      continue
    }
    const affected = affectedTests(file, index)
    if (affected.length === 0) reasons.push(`no test directly depends on ${file}; leave the full suite to CI`)
    for (const test of affected) addFile(test)
  }

  if (migrations) {
    const migrationTests = [...index.mainTests]
      .filter(file => /(?:migration|schema-parity|upgrade-data)/.test(basename(file)))
      .sort()
    if (migrationTests.length === 0) {
      needsDirected = true
      reasons.push("migration SQL changed but no migration-focused test was found; select a project/test explicitly")
    } else {
      for (const file of migrationTests) addFile(file)
    }
  }
  if (docs) {
    for (const file of projects.docs) addFile(file)
  }

  const allSuiteFiles = [...index.mainTests, ...projects.docs]
  const automaticLimit = Math.max(4, Math.floor(allSuiteFiles.length / 4))
  const selectedCount = [...selections.values()].reduce((sum, files) => sum + files.size, 0)
  const selectedMain = [...selections].filter(([project]) => project !== "docs").reduce((sum, [, files]) => sum + files.size, 0)
  if (selectedCount >= allSuiteFiles.length || selectedMain >= index.mainTests.size || selectedCount > automaticLimit) {
    needsDirected = true
    reasons.push(`selection would run ${selectedCount} of ${allSuiteFiles.length} test files (automatic limit ${automaticLimit}); use a directed project/test selection and leave the rest to CI`)
    selections.clear()
    docs = false
  }

  return {
    selections: projectNames.flatMap(project => {
      const files = selections.get(project)
      return files && files.size > 0 ? [{ project, files: [...files].sort() }] : []
    }),
    docs,
    needsDirected,
    reasons,
  }
}

export function planFileCount(plan: ChangePlan): number {
  return plan.selections.reduce((sum, selection) => sum + selection.files.length, 0)
}
