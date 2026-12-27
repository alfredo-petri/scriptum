import { EventEmitter } from "node:events"
import pg from "pg"
import { expect, it } from "vitest"
import { trackPool } from "./support/database.ts"

class PoolEvents extends EventEmitter {
  totalCount = 1
  async end() {}
}

it("P18: idle and duplicate removals cannot stand in for another connected client", async () => {
  const pool = new PoolEvents()
  const close = trackPool(pool)
  const idle = new pg.Client()
  const active = new pg.Client()
  pool.emit("connect", idle)
  pool.emit("connect", active)
  const closed = close().then(() => "closed")
  pool.emit("remove", idle)
  pool.emit("remove", idle)
  expect(await Promise.race([closed, new Promise(resolve => setImmediate(resolve, "pending"))])).toBe("pending")
  pool.emit("remove", active)
  expect(await closed).toBe("closed")
})

it("P19: failed connections need no remove; a missing disconnect has its own deadline", async () => {
  const pool = new PoolEvents()
  await trackPool(pool, 100)()
  const stuck = new PoolEvents()
  const close = trackPool(stuck, 20)
  stuck.emit("connect", new pg.Client())
  await expect(close()).rejects.toThrow(/pool teardown.*1 client/i)
})
