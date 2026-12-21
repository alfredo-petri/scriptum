import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import pg from "pg"
import type { TestProject } from "vitest/node"

declare module "vitest" {
  export interface ProvidedContext {
    adminUrl: string
    /** Container running the test server, for tools that must match its version (pg_dump); empty if unknown. */
    postgresContainer: string
  }
}

export const dockerContext = () => process.env.SCRIPTUM_DOCKER_CONTEXT ?? "rootless"

const docker = (...args: string[]) =>
  execFileSync("docker", ["--context", dockerContext(), ...args], {
    encoding: "utf8",
  }).trim()

async function waitForServer(url: string) {
  let lastError: unknown
  for (let attempt = 0; attempt < 120; attempt++) {
    const client = new pg.Client({ connectionString: url })
    try {
      await client.connect()
      await client.query("SELECT 1")
      return
    } catch (error) {
      lastError = error
      await new Promise(resolve => setTimeout(resolve, 250))
    } finally {
      await client.end().catch(() => {})
    }
  }
  throw new Error(`PostgreSQL did not become ready: ${String(lastError)}`)
}

export default async function setup(project: TestProject) {
  const external = process.env.SCRIPTUM_TEST_ADMIN_URL
  if (external) {
    await waitForServer(external)
    project.provide("adminUrl", external)
    project.provide("postgresContainer", process.env.SCRIPTUM_TEST_POSTGRES_CONTAINER ?? "")
    return
  }
  const password = randomBytes(18).toString("hex")
  const image = process.env.SCRIPTUM_TEST_POSTGRES_IMAGE ?? "postgres:18-alpine"
  const id = docker(
    "run", "--detach", "--rm",
    "--publish", "127.0.0.1::5432",
    "--env", `POSTGRES_PASSWORD=${password}`,
    "--label", "scriptum-test=1",
    image,
  )
  try {
    const port = docker("port", id, "5432/tcp").split("\n")[0]!.split(":").pop()
    const url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`
    await waitForServer(url)
    project.provide("adminUrl", url)
    project.provide("postgresContainer", id)
  } catch (error) {
    docker("rm", "--force", id)
    throw error
  }
  return () => {
    docker("rm", "--force", id)
  }
}
