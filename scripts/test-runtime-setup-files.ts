import { resolve } from "node:path"

const setupFile = resolve(import.meta.dirname, "test-runtime-setup.ts")

/** Runtime proof setup is injected only into explicitly instrumented executions. */
export function runtimeSetupFiles(): string[] {
  return process.env.SCRIPTUM_TEST_RUNTIME_DIR ? [setupFile] : []
}
