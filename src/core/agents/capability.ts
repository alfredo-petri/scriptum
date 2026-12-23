import type { JsonObject, ModelRegistryPort, RunMemoryPort, ToolRegistryPort } from "../types.ts"
import type { FixedTool } from "./tools.ts"

/** Instance ports reachable only through the mark that `createScriptum` puts on its result. */
export interface AgentPorts {
  models: ModelRegistryPort | undefined
  tools: ToolRegistryPort | undefined
  memory: RunMemoryPort | undefined
  /** The store of this instance keeps agent schedules. */
  schedules: boolean
  /** Clock that produced the lease and approval instants of this instance. */
  now(): Date
  maxTokensPerStep: number
  /** JSON Schema of a Scriptum tool, from the code and limits that validate its calls. */
  toolSchema(tool: FixedTool): JsonObject
}

const AGENTS_RUNNER = Symbol("scriptum.agents-runner")
const issued = new WeakSet<object>()

export function markAgentsRunner<T extends object>(service: T, ports: AgentPorts): T {
  issued.add(ports)
  return Object.defineProperty(service, AGENTS_RUNNER, { value: Object.freeze(ports), enumerable: false })
}

/** Ports of a real service, or null for doubles, copies and objects that only imitate the method names. */
export function agentPorts(service: object): AgentPorts | null {
  const ports: unknown = Object.getOwnPropertyDescriptor(service, AGENTS_RUNNER)?.value
  return typeof ports === "object" && ports !== null && issued.has(ports) ? ports as AgentPorts : null
}
