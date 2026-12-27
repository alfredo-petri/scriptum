import { randomUUID } from "node:crypto"
import { writeFileSync } from "node:fs"
import { isAbsolute, join, relative, sep } from "node:path"
import { expect } from "vitest"

const proofDirectory = process.env.SCRIPTUM_TEST_RUNTIME_DIR
if (proofDirectory) {
  const state = expect.getState() as unknown
  const record = typeof state === "object" && state !== null ? state as Record<string, unknown> : {}
  const testPath = typeof record.testPath === "string" ? record.testPath : undefined
  const environment = typeof record.environment === "string" ? record.environment : null
  const root = process.env.SCRIPTUM_TEST_RUNTIME_ROOT
  if (testPath && root) {
    const file = relative(root, testPath).split(sep).join("/")
    if (file && !file.startsWith("../") && !isAbsolute(file)) {
      writeFileSync(join(proofDirectory, `${randomUUID()}.json`), JSON.stringify({ file, runtime: environment }))
    }
  }
}
