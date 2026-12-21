# Arquitetura e decisões

**Entregue:** documentação de consumo, skill e integração por stdio com o leitor reutilizável do [Morphic v0.1.0](https://github.com/alfredo-petri/morphic/tree/v0.1.0/tools/docs-mcp). O leitor é ferramenta de documentação, não dependência do domínio.

**Implementado para 0.2.0 ([spec 002](../specs/002-editorial-core.md)):** `src/core` concentra regras e casos de uso (`service.ts`), validação e portas (`types.ts`, `store.ts`); `src/postgres` só oferece primitivas transacionais com escopo de organização (`store.ts`), esquema Drizzle interno e o executor de [migrações](../migrations/0001_editorial_core.sql). Toda escrita trava a versão de política em modo compartilhado e, para variantes, a linha do post em modo exclusivo; restrições únicas garantem operação por chave, proposta por operação, evento de criação por proposta e slug publicado por organização e idioma. Evidências: [testes A01–A08](../test).

**Decisão de 2026-12-20:** biblioteca independente, um repositório para os núcleos editorial e de agentes. Compartilhar operações entre UI, HTTP, worker e MCP; nunca duplicar a regra de publicação.

**D-003 (2026-12-20):** [spec 002](../specs/002-editorial-core.md#decisões-aprovadas-d-003) aprovada com a primeira opção de D01–D06. Núcleo em TypeScript com portas (política, persistência transacional, esquema de blocos, telemetria) e adapter PostgreSQL/Drizzle em subcaminho próprio; migração SQL explícita; `0.2.0` via Changesets, consumo por tag Git. Tradução parte da revisão corrente da origem; nova base invalida proposta pendente; após aceite, mudança da origem apenas sinaliza `outdated`. Decisões humanas explícitas; revogação ordenada com a escrita pela versão de política travada na transação da gravação, falhando sem efeito.

**Spec 003 (2026-12-20):** [aprovada](../specs/003-editorial-content.md#decisões-aprovadas) com as recomendações Q01–Q23. Emenda a 002: aceite e rejeição só com `proposalId` (Q01); D01 ampliada com definições de ferramentas MCP de autoria em `/mcp` (Q19). Entregas: `0.2.1` (endurecimento, sem migração), `0.3.0` (S2a), `0.4.0` (S2b). Implementado para `0.3.0`: registro de blocos Tiptap com validação estrutural própria (`src/core/blocks.ts`), mídia por chave com porta do host, SEO tipado, comparar/restaurar, leitura pública com cursor estável, posições de entrega de eventos por organização (contador travado do primeiro evento ao commit; nenhuma trava depois do primeiro evento) e definições de ferramentas MCP em `src/mcp`. Implementado para `0.2.1`: leituras delegadas só pela tarefa, slug autorizado pelo post resolvido, telemetria isolada, versão sem leitura de arquivo, migrador que recusa migração ausente e paridade Drizzle completa.

**0.4.0:** taxonomia por organização, termos imutáveis na revisão, reconhecimento da origem em novo rascunho, retirada por idioma e agendamento disparado pelo host. Ordem de travas: política → post → agendamento ou proposta → taxonomia quando o comando altera ou atribui termos → contador de eventos; comandos de taxonomia não travam post. A atribuição de termos e o arquivamento compartilham a trava de taxonomia. O executor reautoriza o humano antes da transação de cada agendamento. Ver [spec 003](../specs/003-editorial-content.md) e [operação](../docs/operations.md).

## Fronteiras planejadas

- Editorial: `Post` identifica o conteúdo; revisões por idioma incluem slug, resumo, blocos, SEO e estado. `Publication` aponta para a revisão aprovada. Autores, categorias, tags, comentários, moderação e anexos têm políticas próprias. [Contrato público](../docs/editorial.md).
- Automação: `AgentVersion`, `SkillVersion`, `Run`, etapas e propostas. Fila não decide autorização. A proposta aponta para o conteúdo-base e não tem permissão implícita de publicação. [Contrato público](../docs/agents.md).
- Adapters: Fastify, PostgreSQL/Drizzle, fila pg-boss, edição React/Tiptap, armazenamento fornecido pelo host. Transação para proposta + evento de domínio; deduplicação durável por organização e operação. Revogar acesso tem efeito inclusive nas ações pendentes.
- Modelos: AI SDK via registro de capacidades. Avaliar isoladamente `/ia/agents`, catálogo e busca da biblioteca [Integrações](https://github.com/nandobfer/integracoes/tree/v0.28.0); o servidor depende parcialmente de Mongoose e a UI tem imports de Next. Exigir teste de contrato antes de adotar. Contribuições possíveis: portas SQL e navegação injetável.

## Evidências para o próximo incremento

Testar uma edição concorrente, uma permissão revogada e duas organizações com o mesmo slug. Para cada ação de administração, registrar entrada, efeito, escopo, limite, risco e teste de paridade com MCP. Instrumentar latência, filas, falhas, custo e versão via OpenTelemetry sem gravar prompts.
