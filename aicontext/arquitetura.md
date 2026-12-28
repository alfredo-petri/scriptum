# Arquitetura e decisões

**Entregue:** documentação de consumo, skill e integração por stdio com o leitor reutilizável do [Morpheus v0.6.0](https://github.com/alfredo-petri/morpheus/tree/v0.6.0/tools/docs-mcp). O leitor é ferramenta de documentação, não dependência do domínio.

**Implementado para 0.2.0 ([spec 002](../specs/002-editorial-core.md)):** `src/core` concentra regras e casos de uso (`service.ts`), validação e portas (`types.ts`, `store.ts`); `src/postgres` só oferece primitivas transacionais com escopo de organização (`store.ts`), esquema Drizzle interno e o executor de [migrações](../migrations/0001_editorial_core.sql). Toda escrita trava a versão de política em modo compartilhado e, para variantes, a linha do post em modo exclusivo; restrições únicas garantem operação por chave, proposta por operação, evento de criação por proposta e slug publicado por organização e idioma. Evidências: [testes A01–A08](../test).

**Decisão de 2026-12-20:** biblioteca independente, um repositório para os núcleos editorial e de agentes. Compartilhar operações entre UI, HTTP, worker e MCP; nunca duplicar a regra de publicação.

**D-003 (2026-12-20):** [spec 002](../specs/002-editorial-core.md#decisões-aprovadas-d-003) aprovada com a primeira opção de D01–D06. Núcleo em TypeScript com portas (política, persistência transacional, esquema de blocos, telemetria) e adapter PostgreSQL/Drizzle em subcaminho próprio; migração SQL explícita; `0.2.0` via Changesets, consumo por tag Git. Tradução parte da revisão corrente da origem; nova base invalida proposta pendente; após aceite, mudança da origem apenas sinaliza `outdated`. Decisões humanas explícitas; revogação ordenada com a escrita pela versão de política travada na transação da gravação, falhando sem efeito.

**Spec 003 (2026-12-20):** [aprovada](../specs/003-editorial-content.md#decisões-aprovadas) com as recomendações Q01–Q23. Emenda a 002: aceite e rejeição só com `proposalId` (Q01); D01 ampliada com definições de ferramentas MCP de autoria em `/mcp` (Q19). Entregas: `0.2.1` (endurecimento, sem migração), `0.3.0` (S2a), `0.4.0` (S2b). Implementado para `0.3.0`: registro de blocos Tiptap com validação estrutural própria (`src/core/blocks.ts`), mídia por chave com porta do host, SEO tipado, comparar/restaurar, leitura pública com cursor estável, posições de entrega de eventos por organização (contador travado do primeiro evento ao commit; nenhuma trava depois do primeiro evento) e definições de ferramentas MCP em `src/mcp`. Implementado para `0.2.1`: leituras delegadas só pela tarefa, slug autorizado pelo post resolvido, telemetria isolada, versão sem leitura de arquivo, migrador que recusa migração ausente e paridade Drizzle completa.

**0.4.0:** taxonomia por organização, termos imutáveis na revisão, reconhecimento da origem em novo rascunho, retirada por idioma e agendamento disparado pelo host. Ordem de travas: política → post → agendamento ou proposta → taxonomia quando o comando altera ou atribui termos → contador de eventos; comandos de taxonomia não travam post. A atribuição de termos e o arquivamento compartilham a trava de taxonomia. O executor reautoriza o humano antes da transação de cada agendamento. Ver [spec 003](../specs/003-editorial-content.md) e [operação](../docs/operations.md).

**Decisão de manutenção 0.4.1 (SemVer, 2026-12-21):** o item 1 da [issue #6](https://github.com/alfredo-petri/scriptum/issues/6) foi separado em duas fases para respeitar SemVer sem exceção. A `0.4.1` é patch sem API, tipos, campos, métodos ou migração novos: reutiliza `isTransient` integral, distingue `internal_error` de falha transitória na telemetria (mantendo o defeito inesperado em `unavailable` nos quatro contadores legados), contém falhas por item, relança erros inesperados de listagem (H06b) e emite eventos de invocação e por item sem dados sensíveis. O item 1 permanece aberto até a rotação. Rotação durável pelo host, relatório detalhado, cursor versionado com cutoff fixo por ciclo e API aditiva (`DueRunner`, `listDuePage?`) ficam no primeiro marco da S3a `0.5.0`, sem migração própria, antes dos agentes, sujeitos à revalidação e à consolidação das specs 004/005. Contrato e critérios bloqueantes por versão: [adendo P20](../specs/003-editorial-content.md#adendo-p20--decisão-semver-requisitos-bloqueantes-da-041-e-desenho-futuro-da-050).

**Decisão de manutenção 0.4.2 (D-040, 2026-12-22):** o leitor documental passou a se chamar Morpheus, sem aliases, conforme [D-040 do leitor](https://github.com/alfredo-petri/morpheus/blob/v0.6.0/aicontext/arquitetura.md): repositório `alfredo-petri/morpheus`, tag de verificação `v0.6.0` (commit `fa144648399f70d6c5de0fd4435c592c51547b8e`), pacote `@alfredo-petri/morpheus` e, quando serve o próprio manual, servidor `morpheus-docs` e URIs `morpheus://docs/...`. Ao servir o manual do Scriptum, o leitor seleciona o pacote `@alfredo-petri/scriptum`, mantendo `scriptum-docs` e `scriptum://docs/...`; o contrato e a skill documentais não mudam. Scriptum usa `MORPHEUS_DIR` (padrão `../morpheus`) sem aceitar os nomes antigos. A API, os tipos, as migrações e o comportamento em execução não mudam: `0.4.2` é patch; a `0.5.0` permanece reservada ao primeiro marco da S3a citado na [issue #6](https://github.com/alfredo-petri/scriptum/issues/6).

**0.5.0 ([spec 004](../specs/004-agents.md), S3a):** automação em `src/core/agents/`, sobre as mesmas portas. `worker.ts` tem os oito comandos delegados; `lifecycle.ts`, o único caminho para um estado final e para liquidar reservas, usado também por `cancelRun` e `reapRuns`; `tools.ts`, os descritores congelados. SQL só no adapter, pela capacidade `AgentsStore`; stores 0.4 seguem válidos sem ela.

- **Travas:** política → post → agente → run → memória → decisão de retenção → aprovação → orçamento (agente, depois organização) → agendamento ou proposta → taxonomia → contador de eventos. O vigia de `test/support/pausing-store.ts` reprova inversão ou trava depois do primeiro evento.
- **Autorização do worker:** a decisão distingue chamador negado (sem motivo, sem efeito) de run negada (motivo `revoked`, encerra a run). Uma recusa que muda estado confirma a transação antes de devolver o erro.
- **Portas do host** (política, modelos, ferramentas, memória) são consultadas fora de transação; o resultado é conferido de novo sob as travas.
- **MCP de autoria:** comandos de automação só com `agents: true` e a marca interna de `capability.ts`.

Escolhas onde a spec era omissa: [registro da implementação](../specs/004-agents.md#registro-da-implementação-s3a). O marco de rotação da `0.5.0` (`DueRunner`) fecha o item 1 da issue #6; os itens 2 a 8 seguem abertos.

**0.6.0 ([spec 004](../specs/004-agents.md), S3b, sem migração):**

- **Agendas** em `src/core/agents/scheduler.ts`, com as portas e o congelamento de run de `startRun`. Trava da agenda entre agente e run. As primitivas novas do store são opcionais, para o store da 0.5 seguir válido.
- **Executor** em `src/ai`, único lugar que importa `ai`, um peer opcional. Acessa as portas da instância só pela marca de `capability.ts`. `tools.ts` é o único caminho de uma chamada de ferramenta até um efeito; `executor.ts` conduz etapa, uso, lease e abortos; `conversation.ts` recompõe a conversa.
- **Estado final** vem sempre do Scriptum: o executor traduz `endReason` e nunca chama `finishRun` depois dele.
- **Uso real:** nunca é truncado; acima de `maxTokensPerStep`, até 1e9 tokens, `settleStep` registra tudo e encerra em `budget_exhausted` (E6).
- **Falhas do provedor (E3):** a [tabela de estados do laço](../specs/004-agents.md#estados-do-laço-do-executor) é a fonte; `test/g10-executor-states.test.ts` tem um teste por célula. Mudou o laço, mude os dois. `holdLease`, porta interna de `capability.ts`, guarda o lease até o instante pedido pelo provedor.
- **Peer `ai`** em `~7.1.16` (E7): 7.1.16 em todo PR; a última 7.1.x em execução agendada, que não é critério de merge.

[Emendas](../specs/004-agents.md#emendas-da-s3b) e [registro da implementação](../specs/004-agents.md#registro-da-implementação-s3b).

**D-055 (2026-12-23):** na eliminação de um comentarista, comentários e denúncias ficam como linhas anônimas: somem texto, nome e vínculo com a pessoa, fica o marcador de removido. Escolha da Q07 (a) da [spec 005](../specs/005-community.md#decisões-registradas); não substitui decisão anterior.

**0.7.0 ([spec 005](../specs/005-community.md), S4):** comunidade em `src/core/community/`, um módulo por assunto. SQL só no adapter (`src/postgres/community.ts`), pela capacidade `CommunityStore`; stores 0.4 a 0.6 seguem válidos sem ela.

- **Travas:** barreira de comentaristas → política → post → … → taxonomia → contribuidores → discussão → pendentes do autor → comentário → contador de eventos. `createComment` decide a política fora de transação, em três fases. O vigia de `test/support/pausing-store.ts` confere a ordem combinada; `staleDependentProposals` é a exceção declarada.
- **Eliminação:** `erasure.ts` trata contribuidores em transação separada das linhas anônimas e sem evento, para que nada as ligue ao nome público. O que sobra no próprio PostgreSQL está em [rastros físicos](../specs/005-community.md#rastros-físicos-da-eliminação). A `0005` recusa `DELETE` em comentários, decisões e denúncias.
- **Consultas:** índices e rotas fixas têm prova por EXPLAIN em `test/m12-query-plans.test.ts`. Em listas de seleção o Drizzle tira o nome da tabela: subconsultas correlacionadas usam `outer()`, e `OFFSET 0` impede planos por hash.
- **MCP de autoria:** as 17 ferramentas só com `community: true` e a marca interna de `capability.ts`.

[Emendas](../specs/005-community.md#emendas-da-implementação) e [registro da implementação](../specs/005-community.md#registro-da-implementação-s4).

**0.8.0 ([spec 004, E8](../specs/004-agents.md#emenda-e8-resultado-tardio-depois-de-revoked), migração `0006`, ainda sem tag):**

- **Resultado tardio:** com a run já `revoked`, `recordToolResult` ainda fecha uma vez a chamada externa em voo, só com `status` e `bytes`, pelo executor da tentativa encerrada e dentro do prazo dela. Vale só para `revoked`; os outros fins continuam recusando.
- **Prova por tentativa:** `callRunTool` grava `allowed_attempt` na transação que responde `allowed`. Aprovação humana ou liberação de tentativa anterior não prova. O instante do prazo é lido depois da última trava.
- **Store:** `markRunToolCallAllowed` é opcional e fica na marca `AGENTS_STORE`, em lista própria. Sem ela, a recusa antiga permanece.
- **`0006`:** trava `scriptum_runs` antes da tabela de chamadas. Sem isso, um worker pode parar com o orçamento travado até o PostgreSQL reordenar a fila. Escritores congelados do worker delegado: `test/fixtures/writers/0.7.0.ts`.

## Fronteiras planejadas

- Editorial: `Post` identifica o conteúdo; revisões por idioma incluem slug, resumo, blocos, SEO e estado. `Publication` aponta para a revisão aprovada. Autores, categorias, tags, comentários, moderação e anexos têm políticas próprias. [Contrato público](../docs/editorial.md).
- Adapters: Fastify, PostgreSQL/Drizzle, fila pg-boss, edição React/Tiptap, armazenamento fornecido pelo host. Transação para proposta + evento de domínio; deduplicação durável por organização e operação. Revogar acesso tem efeito inclusive nas ações pendentes.
- Avaliar isoladamente `/ia/agents`, catálogo e busca da biblioteca [Integrações](https://github.com/nandobfer/integracoes/tree/v0.28.0); o servidor depende parcialmente de Mongoose e a UI tem imports de Next. Exigir teste de contrato antes de adotar. Contribuições possíveis: portas SQL e navegação injetável.

## Evidências para o próximo incremento

Testar uma edição concorrente, uma permissão revogada e duas organizações com o mesmo slug. Para cada ação de administração, registrar entrada, efeito, escopo, limite, risco e teste de paridade com MCP. Instrumentar latência, filas, falhas, custo e versão via OpenTelemetry sem gravar prompts.
