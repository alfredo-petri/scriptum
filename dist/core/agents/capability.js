const AGENTS_RUNNER = Symbol("scriptum.agents-runner");
const issued = new WeakSet();
export function markAgentsRunner(service, ports) {
    issued.add(ports);
    return Object.defineProperty(service, AGENTS_RUNNER, { value: Object.freeze(ports), enumerable: false });
}
/** Ports of a real service, or null for doubles, copies and objects that only imitate the method names. */
export function agentPorts(service) {
    const ports = Object.getOwnPropertyDescriptor(service, AGENTS_RUNNER)?.value;
    return typeof ports === "object" && ports !== null && issued.has(ports) ? ports : null;
}
