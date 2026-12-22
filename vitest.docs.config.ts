import { defineConfig } from "vitest/config"

/** Documentation checks: no database, reader from MORPHEUS_DIR (default ../morpheus). */
export default defineConfig({
  test: {
    include: ["test/docs/**/*.test.ts"],
  },
})
