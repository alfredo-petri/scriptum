import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { databaseEnabled, postgresVersions, projectNames, resultFile, shards, type ProjectName } from "../test/projects.ts"
import { runtimeProofFile } from "./test-results.ts"

const defaultRoot = resolve(import.meta.dirname, "..")
const args = process.argv.slice(2)
let root = defaultRoot
if (args[0] === "--root" && args[1]) {
  root = resolve(args[1])
  args.splice(0, 2)
}
const separator = args.indexOf("--")
const command = separator < 0 ? [] : args.slice(separator + 1)
const positional = separator < 0 ? [] : args.slice(0, separator)
const [projectArg, shardArg, postgresArg] = positional
const usage = "usage: node scripts/test-run.ts [--root <repo>] <project> <shard> <postgres|-> -- <command...>"
if (!projectNames.includes(projectArg as ProjectName) || !shardArg || !postgresArg || command.length === 0) {
  console.error(usage)
  process.exit(2)
}
const project = projectArg as ProjectName
const shard = Number(shardArg)
const files = shards[project]?.[shard - 1]
if (!Number.isInteger(shard) || !files) {
  console.error(`unknown shard ${shardArg} for project ${project}`)
  process.exit(2)
}
const postgres = postgresArg === "-" ? undefined : postgresArg
if (databaseEnabled(project)) {
  if (!postgres || !(postgresVersions as readonly string[]).includes(postgres)) {
    console.error(`project ${project} needs PostgreSQL ${postgresVersions.join(" or ")}`)
    process.exit(2)
  }
} else if (postgres !== undefined) {
  console.error(`project ${project} does not run against PostgreSQL`)
  process.exit(2)
}

const resultFilename = resultFile(project, shard, postgres)
const directory = join(root, "test-results")
const resultPath = join(directory, resultFilename)
const proofPath = join(directory, runtimeProofFile(resultFilename))
mkdirSync(dirname(resultPath), { recursive: true })
rmSync(resultPath, { force: true })
rmSync(proofPath, { force: true })
const fragments = mkdtempSync(join(tmpdir(), "scriptum-runtime-proof-"))
let childStatus = 1
let finalizeFailed = false
try {
  const run = spawnSync(command[0]!, command.slice(1), {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, SCRIPTUM_TEST_RUNTIME_DIR: fragments, SCRIPTUM_TEST_RUNTIME_ROOT: root },
  })
  if (run.error) console.error(run.error.message)
  childStatus = run.status ?? 1
} finally {
  try {
    const records: Array<{ file: string; runtime: string | null }> = []
    for (const name of readdirSync(fragments).sort()) {
      try {
        const data = JSON.parse(readFileSync(join(fragments, name), "utf8")) as unknown
        if (typeof data !== "object" || data === null) {
          records.push({ file: "", runtime: null })
          continue
        }
        const record = data as { file?: unknown; runtime?: unknown }
        records.push({
          file: typeof record.file === "string" ? record.file : "",
          runtime: typeof record.runtime === "string" ? record.runtime : null,
        })
      } catch {
        records.push({ file: "", runtime: null })
      }
    }
    records.sort((a, b) => a.file.localeCompare(b.file) || (a.runtime ?? "").localeCompare(b.runtime ?? ""))
    const digest = existsSync(resultPath) ? createHash("sha256").update(readFileSync(resultPath)).digest("hex") : null
    const proof = {
      version: 1,
      project,
      shard,
      ...(postgres === undefined ? {} : { postgres }),
      result: resultFilename,
      resultDigest: digest,
      files: records,
    }
    writeFileSync(proofPath, `${JSON.stringify(proof)}\n`)
  } catch (error) {
    console.error(`runtime proof finalization failed: ${String(error)}`)
    finalizeFailed = true
  } finally {
    rmSync(fragments, { recursive: true, force: true })
  }
}
process.exit(finalizeFailed ? 1 : childStatus)
