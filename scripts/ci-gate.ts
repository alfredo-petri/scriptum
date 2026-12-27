import { appendFileSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  compareCandidateInventory, compareWithBase, expectedResults, markdownSummary, readInventory, resultDirectory, summarizeResult,
  validateRuntimeProofs, type ResultSummary, type TestInventory,
} from "./test-results.ts"

const root = resolve(import.meta.dirname, "..")
const errors: string[] = []
let needs: Record<string, { result?: string }> = {}
try {
  needs = JSON.parse(process.env.NEEDS ?? "{}") as Record<string, { result?: string }>
} catch {
  errors.push("cannot parse needs JSON")
}
const needed = Object.keys(needs)
if (needed.length === 0) errors.push("needs is empty")
const workflow = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8")
const jobsSection = workflow.split(/^jobs:\s*$/m)[1] ?? ""
const workflowJobs = [...jobsSection.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)]
  .map(match => match[1]!)
  .filter(job => job !== "ci")
for (const job of workflowJobs) if (!needed.includes(job)) errors.push(`workflow job missing from needs: ${job}`)
for (const job of needed) if (!workflowJobs.includes(job)) errors.push(`needs job absent from workflow: ${job}`)
for (const [job, value] of Object.entries(needs)) {
  if (value.result !== "success") errors.push(`job ${job} did not succeed: ${value.result ?? "missing"}`)
}

const directory = resultDirectory()
const rows: ResultSummary[] = expectedResults().map(expected => summarizeResult(expected, directory))
for (const row of rows) errors.push(...row.errors)
let baseInventory: TestInventory | undefined
try {
  baseInventory = readInventory(join(directory, "results-base-inventory.json"))
} catch {
  baseInventory = undefined
}
let candidateInventory: TestInventory | undefined
try {
  candidateInventory = readInventory(join(directory, "results-candidate-inventory.json"))
} catch {
  candidateInventory = undefined
}
errors.push(...validateRuntimeProofs(rows, directory, candidateInventory))
const compared = compareWithBase(rows, baseInventory, undefined, candidateInventory)
errors.push(...compared.errors)
const candidate = compareCandidateInventory(rows, candidateInventory)
errors.push(...candidate.errors)

const status = errors.length === 0 ? "success" : "failure"
const lines = [
  `## CI gate: ${status}`,
  "",
  `Required jobs: ${needed.length ? needed.map(job => `${job}=${needs[job]?.result ?? "missing"}`).join(", ") : "missing"}`,
  "",
  markdownSummary(rows, errors, [...compared.lines, ...candidate.lines]),
]
const markdown = `${lines.join("\n")}\n`
console.log(markdown)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`)
process.exit(errors.length === 0 ? 0 : 1)
