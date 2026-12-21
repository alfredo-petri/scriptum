import { defineConfig } from "vitest/config"

/** Documentation checks: no database, reader from MORPHIC_DIR (default ../morphic). */
export default defineConfig({
  test: {
    include: ["test/docs/**/*.test.ts"],
  },
})
