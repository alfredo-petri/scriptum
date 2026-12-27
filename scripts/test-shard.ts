import { spawnSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { databaseProjects, postgresVersions, projectNames, resultFile, shards, type ProjectName } from "../test/projects.ts"

const root = resolve(import.meta.dirname, "..")
const [projectArg, shardArg, ...rest] = process.argv.slice(2)
if (!projectNames.includes(projectArg as ProjectName) || !shardArg) {
  console.error("usage: node scripts/test-shard.ts <project> <shard> [--postgres <version>]")
  process.exit(2)
}
const project = projectArg as ProjectName
let postgres: string | undefined
for (let index = 0; index < rest.length; index += 1) {
  if (rest[index] === "--postgres") postgres = rest[++index]
  else {
    console.error(`unknown argument: ${rest[index]}`)
    process.exit(2)
  }
}
const shard = Number(shardArg)
const files = shards[project]?.[shard - 1]
if (!files) {
  console.error(`unknown shard ${shard} for project ${project}`)
  process.exit(2)
}
if (databaseProjects.includes(project)) {
  if (!postgres || !(postgresVersions as readonly string[]).includes(postgres)) {
    console.error(`project ${project} needs --postgres ${postgresVersions.join(" or ")}`)
    process.exit(2)
  }
} else if (postgres) {
  console.error(`project ${project} does not run against PostgreSQL`)
  process.exit(2)
}

const output = join(root, "test-results", resultFile(project, shard, postgres))
mkdirSync(dirname(output), { recursive: true })
console.log(`> pnpm exec vitest run --project ${project} --reporter=default --reporter=json --outputFile.json=${output} ${files.join(" ")}`)
const result = spawnSync(process.execPath, [
  join(root, "scripts", "test-run.ts"), project, String(shard), postgres ?? "-", "--",
  "pnpm", "exec", "vitest", "run", "--project", project,
  "--reporter=default", "--reporter=json", `--outputFile.json=${output}`,
  ...files,
], { cwd: root, stdio: "inherit" })
process.exit(result.status ?? 1)
