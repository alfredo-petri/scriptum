import { defineConfig } from "vitest/config"
import { runtimeSetupFiles } from "./scripts/test-runtime-setup-files.ts"
import { projects } from "./test/projects.ts"

/** Documentation checks: no database, reader from MORPHEUS_DIR (default ../morpheus). */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "docs",
          include: [...projects.docs],
          setupFiles: runtimeSetupFiles(),
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
})
