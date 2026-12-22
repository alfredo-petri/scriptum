import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { createInterface } from "node:readline"
import { resolve } from "node:path"
import { afterAll, beforeAll, expect, it } from "vitest"

const root = resolve(import.meta.dirname, "..", "..")
const morpheus = resolve(process.env.MORPHEUS_DIR ?? resolve(root, "..", "morpheus"))
const server = spawn(process.execPath, [resolve(morpheus, "tools/docs-mcp/server.ts"), root], { stdio: ["pipe", "pipe", "inherit"] })
const pending = new Map<number, (message: { result?: unknown; error?: unknown }) => void>()
let next = 0

function request<T>(method: string, params: object = {}): Promise<T> {
  const id = ++next
  server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)
  return new Promise((done, failed) => {
    pending.set(id, message => (message.error ? failed(new Error(JSON.stringify(message.error))) : done(message.result as T)))
  })
}

beforeAll(async () => {
  createInterface({ input: server.stdout }).on("line", line => {
    const message = JSON.parse(line) as { id?: number; result?: unknown; error?: unknown }
    if (message.id !== undefined) pending.get(message.id)?.(message)
  })
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "scriptum-readonly", version: "1.0.0" } })
  server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`)
})
afterAll(() => { server.kill() })

it("A07: the documentation server exposes only read tools for this Scriptum version", async () => {
  const { tools } = await request<{ tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }>("tools/list")
  expect(tools.map(tool => tool.name).sort()).toEqual(["docs_index", "docs_read", "docs_read_section", "docs_search", "docs_version"])
  const version = await request<{ content: { text: string }[] }>("tools/call", { name: "docs_version", arguments: {} })
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string }
  expect(JSON.parse(version.content[0]!.text)).toEqual({ name: "scriptum", version: pkg.version })
  for (const name of ["publish", "save_draft", "request_translation", "accept_proposal"]) {
    const result = await request<{ isError?: boolean }>("tools/call", { name, arguments: {} }).catch(() => ({ isError: true }))
    expect(result.isError).toBe(true)
  }
})
