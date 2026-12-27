import { defineConfig } from "vitest/config"
import { projects } from "./test/projects.ts"

/** Documentation checks: no database, reader from MORPHEUS_DIR (default ../morpheus). */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "docs",
          include: [...projects.docs],
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
})
