import { modelMessageSchema } from "ai";
/** Instructions of the version, then those of its skills, exactly as they were written. */
export const instructionsOf = ({ agentVersion, skills }) => [agentVersion.instructions, ...skills.map(skill => skill.instructions)].filter(text => text.trim() !== "").join("\n\n");
const text = (lines) => ({ role: "user", content: lines.filter(line => line !== null).join("\n\n") });
export const briefing = (claim, note) => text([
    "Work on this task with the tools you have. Only what you propose with a tool is kept; any other text is discarded.",
    `Task:\n${JSON.stringify(claim.snapshot.task)}`,
    note,
]);
export const reminder = (note) => text([note]);
/** Saved conversation, or null when it is not one: the run then restarts from its task and progress. */
export function restored(saved) {
    const { messages, done } = (saved ?? {});
    if (saved?.version !== 1 || !Array.isArray(messages) || messages.length === 0)
        return null;
    const parsed = modelMessageSchema.array().safeParse(messages);
    return parsed.success ? { messages: parsed.data, done: done === true } : null;
}
/** Plain JSON, detached from the live conversation. */
export const savable = ({ messages, done }) => ({ version: 1, messages: JSON.parse(JSON.stringify(messages)), ...(done ? { done } : {}) });
const parts = (messages, role, type) => messages.flatMap(message => message.role === role && Array.isArray(message.content) ? message.content : [])
    .filter((part) => part.type === type);
/** Calls of the model in the conversation, and which of them already have a result; a call alone never counts as answered. */
export function callIndex(messages) {
    return {
        asked: new Map(parts(messages, "assistant", "tool-call").map(part => [part.toolCallId, part])),
        answered: new Set(parts(messages, "tool", "tool-result").map(part => part.toolCallId)),
    };
}
const output = (reply) => typeof reply === "string" ? { type: "text", value: reply } : { type: "json", value: reply };
export const results = (answers) => ({
    role: "tool", content: answers.map(({ toolCallId, toolName, reply }) => ({ type: "tool-result", toolCallId, toolName, output: output(reply) })),
});
/** Restores a call whose conversation was lost, with the arguments that a person approved. */
export const restoredCall = (toolCallId, toolName, input) => ({ role: "assistant", content: [{ type: "tool-call", toolCallId, toolName, input }] });
/** Response of a step without the placeholder of the calls that have no answer yet. */
export function withoutUnanswered(messages, unanswered) {
    return messages.flatMap((message) => {
        if (message.role !== "tool")
            return [message];
        const content = message.content.filter(part => part.type !== "tool-result" || !unanswered.has(part.toolCallId));
        return content.length > 0 ? [{ ...message, content }] : [];
    });
}
/**
 * What earlier attempts did and this conversation does not show: outcomes only, never arguments or content. Only effects,
 * proposals and refusals bind the model; a read may be repeated, and a call without a result is not something done.
 */
export function progressNote(progress, shown, tool) {
    const hidden = (call) => !shown.has(call.toolCallId);
    const view = ({ tool: id, situation, status }) => ({ tool: tool.name(id), situation, ...(status ? { status } : {}) });
    const past = progress.toolCalls.filter(hidden);
    const executed = past.filter(call => call.situation === "executed");
    const calls = executed.filter(call => !tool.isRead(call.tool)).map(view);
    const refused = past.filter(call => call.situation === "denied" || call.situation === "expired").map(view);
    const proposals = progress.proposals.filter(hidden).map(({ proposalId, kind, state }) => ({ proposalId, kind, state }));
    const lines = [
        calls.length + proposals.length > 0 ? `Already done in earlier attempts, not shown above. Do not repeat these effects and proposals:\n${JSON.stringify({ calls, proposals })}` : null,
        refused.length > 0 ? `Not approved by a person. Do not ask for these again:\n${JSON.stringify(refused)}` : null,
        executed.some(call => tool.isRead(call.tool)) ? "What earlier attempts read is not kept: read again whatever you need." : null,
    ].filter(line => line !== null);
    return lines.length > 0 ? lines.join("\n\n") : null;
}
