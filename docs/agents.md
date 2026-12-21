# Agent integration contract

Planned workflow for application authors. No model calls are available in the documentation release.

## Configure an agent

1. Choose an organization, stable slug, objective, instructions and language. Save edits as a new version. Support pause, resume, archive and restore.
2. Select a provider, model and optional fallbacks. Check model capabilities for structured output, tool calling and media. The planned AI SDK registry includes OpenAI, Anthropic, Gemini, OpenCode and Command Code with eligible API access.
3. Enable only the tools, MCP connections and versioned skills the agent needs. Configure budget, tokens, timeout, concurrency and triggers. Store credentials in the host, outside the document.
4. Test a manual run before scheduling. Inspect steps, proposal diff, references, consumption and status. A playground should use the same instructions as a real run.

## Example: technical translator

Assign English source access, Brazilian Portuguese proposal access, a terminology skill and a tone guide. Deny publishing. Freeze the source, instructions, skills and model configuration per run. Request a translation; the worker queues one logical operation even when retried. The editor reviews the proposal. Publication requires a separate command and a current permission check.

## Planned control surface

Create, update and archive agents; manage skills and tools; run now, schedule, inspect usage, cancel, compare results and decide proposals. Model and tool permissions are bounded by the delegating actor, tenant and current policy. Sensitive actions require human approval. Skills describe how to work; they do not grant privileges.
