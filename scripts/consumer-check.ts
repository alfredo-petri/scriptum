/**
 * Installs Scriptum by Git tag into a clean project, type-checks and runs the examples of the manual, each
 * against an exclusive empty database. The project first has no AI SDK; the executor example runs after adding it.
 *
 *   node scripts/consumer-check.ts                 # candidate tag in a temporary repository
 *   node scripts/consumer-check.ts github:alfredo-petri/scriptum#v0.2.0
 *
 * Database: SCRIPTUM_TEST_ADMIN_URL, or a disposable container via `docker --context rootless`.
 */
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import pg from "pg"

const root = resolve(import.meta.dirname, "..")
const { version, peerDependencies } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string; peerDependencies: { ai: string } }
const work = mkdtempSync(join(tmpdir(), "scriptum-consumer-"))
const cleanup: (() => unknown)[] = [() => rmSync(work, { recursive: true, force: true })]

const run = (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) =>
  execFileSync(command, args, { cwd, encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "inherit"] })

function candidateSource() {
  const bare = join(work, "scriptum.git")
  run("git", ["init", "--quiet", "--bare", bare], work)
  // Only the candidate commit, tagged in the throwaway repository; nothing is pushed to the real remote.
  run("git", ["push", "--quiet", bare, `HEAD:refs/tags/v${version}`], root)
  return `git+file://${bare}#v${version}`
}

async function adminUrl() {
  if (process.env.SCRIPTUM_TEST_ADMIN_URL) return process.env.SCRIPTUM_TEST_ADMIN_URL
  const docker = (...args: string[]) => run("docker", ["--context", process.env.SCRIPTUM_DOCKER_CONTEXT ?? "rootless", ...args], root).trim()
  const password = randomBytes(18).toString("hex")
  const id = docker("run", "--detach", "--rm", "--publish", "127.0.0.1::5432", "--env", `POSTGRES_PASSWORD=${password}`,
    "--label", "scriptum-test=1", process.env.SCRIPTUM_TEST_POSTGRES_IMAGE ?? "postgres:18-alpine")
  cleanup.push(() => docker("rm", "--force", id))
  const port = docker("port", id, "5432/tcp").split("\n")[0]!.split(":").pop()
  return `postgres://postgres:${password}@127.0.0.1:${port}/postgres`
}

async function admin(url: string, sql: string) {
  for (let attempt = 0; ; attempt++) {
    const client = new pg.Client({ connectionString: url })
    try {
      await client.connect()
      await client.query(sql)
      return
    } catch (error) {
      if (attempt > 120) throw error
      await new Promise(done => setTimeout(done, 250))
    } finally {
      await client.end().catch(() => {})
    }
  }
}

/** Examples of the manual, exactly as a reader copies them, with the output lines that the manual promises. */
const examples: { file: string; guide: string; heading: string; output: string[]; ai?: boolean }[] = [
  {
    file: "example.ts", guide: "quickstart.md", heading: "## End-to-end example",
    output: ["same operation: true", "proposal: pending", "published: Filas true", "listed: 1 published events: 1", "scheduled: 1 term: filas"],
  },
  {
    file: "agents.ts", guide: "agents.md", heading: "## Example run",
    output: [
      "may write up to 4000 tokens", "read: executed", "search: approval_required", "run: awaiting_approval cost: 3600",
      'approve: mcp:search/web {"query":"message queues"}', "finished: completed", "new draft: true",
    ],
  },
  {
    file: "community.ts", guide: "community.md", heading: "## Example",
    output: [
      "credits: Ana Souza (author)", "comment: pending again: false", "discussion: Leo: Great read | Bia: Agreed", "after the erasure: (removed) | Bia: Agreed",
    ],
  },
  {
    file: "executor.ts", guide: "executor.md", heading: "## Complete example", ai: true,
    output: [
      "created: 1 again: 0", "first: awaiting_approval steps: 1 cost: 3900", 'approve: mcp:search/web {"query":"message queues"}',
      "second: succeeded completed steps: 2", "proposal: revision pending", "next day: 1",
    ],
  },
]

function exampleCode({ guide, heading }: { guide: string; heading: string }) {
  const text = readFileSync(join(root, "docs", guide), "utf8")
  const start = text.indexOf(heading)
  const match = start < 0 ? null : /```ts\n([\s\S]*?)```/.exec(text.slice(start))
  if (!match) throw new Error(`Example not found in ${guide}`)
  return match[1]!
}

try {
  const source = process.argv[2] ?? candidateSource()
  const project = join(work, "consumer")
  run("mkdir", [project], work)
  run("pnpm", ["init"], project)
  run("pnpm", ["pkg", "set", "type=module"], project)
  run("pnpm", ["add", source, "pg@^8.23.1", "zod@^4"], project)
  run("pnpm", ["add", "--save-dev", "typescript@6.0.3", "@types/node@26.6.12", "@types/pg@8.23.1"], project)
  const url = await adminUrl()
  async function check(selected: typeof examples) {
    for (const example of selected) writeFileSync(join(project, example.file), exampleCode(example))
    if (selected.some(example => example.ai)) {
      writeFileSync(join(project, "step-options.ts"), exampleCode({ guide: "executor.md", heading: "## Your own loop" }))
    }
    writeFileSync(join(project, "tsconfig.json"), JSON.stringify({
      compilerOptions: { strict: true, target: "ES2024", module: "NodeNext", noEmit: true, erasableSyntaxOnly: true, types: ["node"] },
      include: ["*.ts"],
    }))
    run("pnpm", ["exec", "tsc", "-p", "."], project)
    for (const example of selected) {
      const database = `scriptum_consumer_${randomBytes(6).toString("hex")}`
      await admin(url, `CREATE DATABASE ${database}`)
      cleanup.unshift(() => admin(url, `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`))
      const target = new URL(url)
      target.pathname = `/${database}`
      const output = run("node", [example.file], project, { DATABASE_URL: target.toString() })
      for (const line of example.output) {
        if (!output.includes(line)) throw new Error(`Missing "${line}" in the output of ${example.file}:\n${output}`)
      }
    }
  }
  // Whoever does not import ./ai neither installs the AI SDK nor is asked to.
  if (existsSync(join(project, "node_modules", "ai")) || readFileSync(join(project, "pnpm-lock.yaml"), "utf8").includes("ai@")) {
    throw new Error("The AI SDK was installed in a project that did not ask for it")
  }
  await check(examples.filter(({ ai }) => !ai))
  run("pnpm", ["add", `ai@${peerDependencies.ai}`], project)
  // The declarations of the AI SDK import these types without depending on them; this project checks libraries.
  run("pnpm", ["add", "--save-dev", "@types/json-schema@7.0.15"], project)
  await check(examples)
  const installed = JSON.parse(readFileSync(join(project, "node_modules", "@alfredo-petri", "scriptum", "package.json"), "utf8"))
  if (installed.version !== version) throw new Error(`Installed ${installed.version}, expected ${version}`)
  console.log(`Consumer check passed: ${source} (${version})`)
} finally {
  for (const step of cleanup) await step()
}
