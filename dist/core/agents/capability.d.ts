import type { ModelRegistryPort, RunMemoryPort, ToolRegistryPort } from "../types.ts";
/** Instance ports reachable only through the mark that `createScriptum` puts on its result. */
export interface AgentPorts {
    models: ModelRegistryPort | undefined;
    tools: ToolRegistryPort | undefined;
    memory: RunMemoryPort | undefined;
    /** The store of this instance keeps agent schedules. */
    schedules: boolean;
}
export declare function markAgentsRunner<T extends object>(service: T, ports: AgentPorts): T;
/** Ports of a real service, or null for doubles, copies and objects that only imitate the method names. */
export declare function agentPorts(service: object): AgentPorts | null;
