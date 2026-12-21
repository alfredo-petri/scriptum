import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, expect, it } from "vitest"

const root = resolve(import.meta.dirname, "..")
const work = mkdtempSync(join(tmpdir(), "scriptum-check-dist-"))
afterAll(() => { rmSync(work, { recursive: true, force: true }) })

const run = (command: string, args: string[], cwd: string) =>
  spawnSync(command, args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } })

it("H11: check:dist fails when dist/ keeps a compiled file whose source is gone", { timeout: 120_000 }, () => {
  const clone = join(work, "repo")
  expect(run("git", ["clone", "--quiet", "--no-hardlinks", root, clone], work).status).toBe(0)
  // Bring the working tree's sources so the clone builds what is being tested.
  for (const path of ["package.json", "src", "dist", "tsconfig.build.json"]) {
    rmSync(join(clone, path), { recursive: true, force: true })
    expect(run("cp", ["-R", join(root, path), join(clone, path)], work).status).toBe(0)
  }
  symlinkSync(join(root, "node_modules"), join(clone, "node_modules"))
  writeFileSync(join(clone, "dist", "obsolete.js"), "export const obsolete = true\n")
  expect(run("git", ["add", "-A"], clone).status).toBe(0)
  expect(run("git", ["commit", "--quiet", "--allow-empty", "-m", "stale"], clone).status).toBe(0)

  const check = run("pnpm", ["--silent", "check:dist"], clone)
  expect(check.status, check.stdout + check.stderr).not.toBe(0)

  // Without the obsolete file the same check passes.
  expect(run("git", ["rm", "--quiet", "dist/obsolete.js"], clone).status).toBe(0)
  expect(run("git", ["commit", "--quiet", "-m", "clean"], clone).status).toBe(0)
  const clean = run("pnpm", ["--silent", "check:dist"], clone)
  expect(clean.status, clean.stdout + clean.stderr).toBe(0)
})
