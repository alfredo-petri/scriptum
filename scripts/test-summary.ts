import { appendFileSync } from "node:fs"
import { markdownSummary, resultDirectory, summarizeResult, type ExpectedResult } from "./test-results.ts"
import { projectNames, shards, type ProjectName } from "../test/projects.ts"

const [projectArg, shardArg, postgresArg] = process.argv.slice(2)
if (!projectNames.includes(projectArg as ProjectName) || !shardArg || !postgresArg) {
  console.error("usage: node scripts/test-summary.ts <project> <shard> <postgres|->")
  process.exit(2)
}
const project = projectArg as ProjectName
const shard = Number(shardArg)
const postgres = postgresArg === "-" ? undefined : postgresArg
const files = shards[project]?.[shard - 1]
if (!files) {
  console.error(`unknown shard ${shard} for project ${project}`)
  process.exit(2)
}
const expected: ExpectedResult = {
  project,
  shard,
  ...(postgres === undefined ? {} : { postgres }),
  filename: `results-${project}-${shard}${postgres ? `-pg${postgres}` : ""}.json`,
  files,
}
const summary = summarizeResult(expected, resultDirectory())
const markdown = markdownSummary([summary], summary.errors)
console.log(markdown)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n\n`)
