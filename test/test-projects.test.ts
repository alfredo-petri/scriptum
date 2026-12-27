import { readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { expect, it } from "vitest"
import { expectedResults } from "../scripts/test-results.ts"
import { findDatabaseImports, validateProjectPlan } from "./project-guard.ts"
import { baselineTotal, databaseEnabled, postgresVersions, projectNames, projects, shards, type ProjectName } from "./projects.ts"

const root = resolve(import.meta.dirname, "..")
const testFiles = (readdirSync(join(root, "test"), { recursive: true, encoding: "utf8" }) as string[])
  .filter(file => file.endsWith(".test.ts"))
  .map(file => `test/${file.split("\\").join("/")}`)
  .sort()

it("every test file belongs to exactly one non-empty project and one non-empty shard", () => {
  expect(testFiles.length).toBeGreaterThan(0)
  expect(validateProjectPlan({ projects, shards }, testFiles)).toEqual([])
  expect(Object.keys(projects).sort()).toEqual([...projectNames].sort())
  expect(Object.keys(shards).sort()).toEqual([...projectNames].sort())
})

it("a file without project, an empty project and an empty shard are refused", () => {
  const missing = validateProjectPlan({
    projects: { node: ["test/a.test.ts"] },
    shards: { node: [["test/a.test.ts"]] },
  }, ["test/a.test.ts", "test/b.test.ts"])
  expect(missing).toContain("unassigned test file: test/b.test.ts")

  const empty = validateProjectPlan({
    projects: { node: [], dom: ["test/a.test.ts"] },
    shards: { node: [[]], dom: [["test/a.test.ts"]] },
  }, ["test/a.test.ts"])
  expect(empty.join("\n")).toMatch(/empty project: node/)
  expect(empty.join("\n")).toMatch(/empty shard: node shard 1/)

  const duplicate = validateProjectPlan({
    projects: { a: ["test/a.test.ts"], b: ["test/a.test.ts"] },
    shards: { a: [["test/a.test.ts"]], b: [["test/a.test.ts"]] },
  }, ["test/a.test.ts"])
  expect(duplicate.join("\n")).toMatch(/file in more than one project: test\/a\.test\.ts/)
})

it("Projects without a database have no database import and PostgreSQL projects cover 16 and 18", () => {
  expect(postgresVersions).toEqual(["16", "18"])
  for (const project of projectNames) {
    if (databaseEnabled(project)) expect(project).not.toBe("node")
  }
  const noDatabase = projectNames.filter(project => !databaseEnabled(project))
  expect(noDatabase).toEqual(["node", "docs"])
  const files = noDatabase.flatMap(project => projects[project as ProjectName])
  expect(findDatabaseImports(files, file => readFileSync(join(root, file), "utf8"))).toEqual([])
})

it("each database file runs in one shard per PostgreSQL version and other files once", () => {
  const runs = expectedResults()
  for (const project of projectNames) {
    for (const file of projects[project as ProjectName]) {
      const entries = runs.filter(entry => entry.files.includes(file))
      if (databaseEnabled(project)) {
        expect(entries.map(entry => entry.postgres).sort(), file).toEqual([...postgresVersions].sort())
        for (const version of postgresVersions) {
          expect(entries.filter(entry => entry.postgres === version), `${file} PG${version}`).toHaveLength(1)
        }
      } else {
        expect(entries, file).toHaveLength(1)
        expect(entries[0]!.postgres).toBeUndefined()
      }
    }
  }
})

it("the declared baseline is still the 814 tests from the migration", () => {
  expect(baselineTotal).toBe(814)
  expect(testFiles.length).toBe(84)
})
