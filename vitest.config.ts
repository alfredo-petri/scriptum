import { defineConfig } from "vitest/config"
import { runtimeSetupFiles } from "./scripts/test-runtime-setup-files.ts"
import { databaseEnabled, projectNames, projects } from "./test/projects.ts"

const common = {
  testTimeout: 30_000,
  hookTimeout: 60_000,
} as const
const setupFiles = runtimeSetupFiles()

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/dist/**", "**/*.test.ts", "test/**", "examples/**"],
      reporter: ["text-summary", "json-summary", "html"],
    },
    projects: projectNames.filter(name => name !== "docs").map(name => ({
      test: {
        name,
        include: [...projects[name]],
        setupFiles,
        ...common,
        ...(databaseEnabled(name) ? { globalSetup: ["./test/support/global-setup.ts"] } : {}),
        ...(name === "dom" ? { environment: "happy-dom" as const } : {}),
      },
    })),
  },
})
