import { existsSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"
import { createVitest } from "vitest/node"

interface CollectedTest {
  file: string
  name: string
  project?: string
}

function errorText(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const record = error as { message?: unknown; stack?: unknown }
    if (typeof record.stack === "string") return record.stack
    if (typeof record.message === "string") return record.message
    try {
      return JSON.stringify(error)
    } catch {
      return "unserializable collection error"
    }
  }
  return String(error)
}

const root = process.cwd()
const configName = process.argv[2] ?? "vitest.config.ts"
const configPath = isAbsolute(configName) ? configName : resolve(root, configName)
let vitest: Awaited<ReturnType<typeof createVitest>> | undefined
try {
  if (!existsSync(configPath)) throw new Error(`missing config file: ${configName}`)
  vitest = await createVitest("test", { watch: false, root, config: configPath })
  const errors: string[] = []
  for (const project of vitest.projects) {
    const includes = project.config.include ?? []
    for (const pattern of includes) {
      if (/[*?[\]{}()!]/.test(pattern)) continue
      const path = isAbsolute(pattern) ? pattern : resolve(project.config.root ?? root, pattern)
      if (!existsSync(path)) errors.push(`configured test file missing in project ${project.name || "(root)"}: ${relative(root, path).split(sep).join("/")}`)
    }
  }
  const result = await vitest.collect()
  for (const unhandled of result.unhandledErrors ?? []) errors.push(`unhandled collection error: ${errorText(unhandled)}`)
  const tests: CollectedTest[] = []
  const modules = new Set<string>()
  for (const module of result.testModules) {
    if (!module.moduleId || !existsSync(module.moduleId)) {
      errors.push(`test module file missing: ${module.moduleId || "(empty module id)"}`)
      continue
    }
    const file = relative(root, module.moduleId).split(sep).join("/")
    modules.add(file)
    const moduleErrors = module.errors()
    for (const error of moduleErrors) errors.push(`collection error in ${file}: ${errorText(error)}`)
    if (module.state() === "failed" && moduleErrors.length === 0) errors.push(`collection failed in ${file}`)
    for (const suite of module.children.allSuites()) {
      for (const error of suite.errors()) errors.push(`collection error in suite ${file}: ${suite.fullName}: ${errorText(error)}`)
    }
    for (const test of module.children.allTests()) {
      const project = module.project.name
      tests.push({ file, name: test.fullName, ...(project ? { project } : {}) })
    }
  }
  if (errors.length > 0) throw new Error(errors.join("\n"))
  process.stdout.write(JSON.stringify({ modules: [...modules].sort(), tests }))
} catch (error) {
  console.error(errorText(error))
  process.exitCode = 1
} finally {
  if (vitest) await vitest.close()
}
