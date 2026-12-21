# Arquitetura e decisões

**Entregue:** documentação de consumo, skill e integração por stdio com o leitor reutilizável do [Morphic v0.1.0](https://github.com/alfredo-petri/morphic/tree/v0.1.0/tools/docs-mcp). O leitor é ferramenta de documentação, não dependência do domínio.

**Decisão de 2026-12-20:** biblioteca independente, um repositório para os núcleos editorial e de agentes. Compartilhar operações entre UI, HTTP, worker e MCP; nunca duplicar a regra de publicação.

## Fronteiras planejadas

- Editorial: `Post` identifica o conteúdo; revisões por idioma incluem slug, resumo, blocos, SEO e estado. `Publication` aponta para a revisão aprovada. Autores, categorias, tags, comentários, moderação e anexos têm políticas próprias. [Contrato público](../docs/editorial.md).
- Automação: `AgentVersion`, `SkillVersion`, `Run`, etapas e propostas. Fila não decide autorização. A proposta aponta para o conteúdo-base e não tem permissão implícita de publicação. [Contrato público](../docs/agents.md).
- Adapters: Fastify, PostgreSQL/Drizzle, fila pg-boss, edição React/Tiptap, armazenamento fornecido pelo host. Transação para proposta + evento de domínio; deduplicação durável por organização e operação. Revogar acesso tem efeito inclusive nas ações pendentes.
- Modelos: AI SDK via registro de capacidades. Avaliar isoladamente `/ia/agents`, catálogo e busca da biblioteca [Integrações](https://github.com/nandobfer/integracoes/tree/v0.28.0); o servidor depende parcialmente de Mongoose e a UI tem imports de Next. Exigir teste de contrato antes de adotar. Contribuições possíveis: portas SQL e navegação injetável.

## Evidências para o próximo incremento

Testar uma edição concorrente, uma permissão revogada e duas organizações com o mesmo slug. Para cada ação de administração, registrar entrada, efeito, escopo, limite, risco e teste de paridade com MCP. Instrumentar latência, filas, falhas, custo e versão via OpenTelemetry sem gravar prompts.
