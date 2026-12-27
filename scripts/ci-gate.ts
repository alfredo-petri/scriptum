import { appendFileSync } from "node:fs"
import {
  baselineCheck, expectedResults, markdownSummary, resultDirectory, summarizeResult, type ResultSummary,
} from "./test-results.ts"

const expectedJobs = ["node", "postgres", "dom", "executor", "consumer", "docs"]
const errors: string[] = []
let needs: Record<string, { result?: string }> = {}
try {
  needs = JSON.parse(process.env.NEEDS ?? "{}") as Record<string, { result?: string }>
} catch {
  errors.push("cannot parse needs JSON")
}
for (const job of expectedJobs) {
  const result = needs[job]?.result
  if (!result) errors.push(`missing required job in needs: ${job}`)
  else if (result !== "success") errors.push(`job ${job} did not succeed: ${result}`)
}

const directory = resultDirectory()
const rows: ResultSummary[] = expectedResults().map(expected => summarizeResult(expected, directory))
for (const row of rows) errors.push(...row.errors)
errors.push(...baselineCheck(rows))

const status = errors.length === 0 ? "success" : "failure"
const lines = [
  `## CI gate: ${status}`,
  "",
  `Required jobs: ${expectedJobs.map(job => `${job}=${needs[job]?.result ?? "missing"}`).join(", ")}`,
  "",
  markdownSummary(rows, errors),
]
const markdown = `${lines.join("\n")}\n`
console.log(markdown)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`)
process.exit(errors.length === 0 ? 0 : 1)
