# 004 — Agentes e skills (S3)

**Situação: proposta, aguardando aprovação.** Nada aqui está implementado. Base: `main` em `6bcb3a8` (tag [v0.4.0](../CHANGELOG.md); specs [002](002-editorial-core.md) e [003](003-editorial-content.md) entregues). Aplicam-se a [constituição](../constitution.md), a [arquitetura](../aicontext/arquitetura.md), o [fluxo de desenvolvimento](../aicontext/desenvolvimento.md) e as decisões D-003 e Q01–Q23 da spec 003. Decisão já aprovada pelo mantenedor e tratada aqui como requisito: **o agente nunca publica**; ele gera propostas separadas da publicação, sujeitas à aprovação humana. As escolhas em aberto estão em [questões abertas](#questões-abertas), cada uma com alternativas e recomendação; nenhuma foi decidida nesta spec.

## Objetivo

Transformar a referência livre `agent` da 0.2 (`version`, `instructions`, `skills`, `model`, congelada na operação de tradução e nunca resolvida pela biblioteca) em um contexto de **Automação** com catálogo versionado de agentes e skills, execuções (runs) auditáveis, orçamento, autonomia limitada, aprovação humana, cancelamento, agendas e um executor opcional sobre o [AI SDK](https://ai-sdk.dev/docs). Tudo o que um agente produz é **proposta**: aceitar continua criando só um rascunho, e publicar continua sendo comando humano separado (D05).

Três propriedades são o centro do aceite e têm testes próprios: **proposta separada da publicação** (G01), **orçamento** (G02) e **revogação** (G03).

**Fora do escopo:** playground e UI de agentes; servidor HTTP ou MCP do host; fila embutida (pg-boss ou outra; Q22); agentes que criam posts novos, comentam ou moderam (S4); avaliação de qualidade (evals); armazenamento de transcrições de prompt (Q14); adoção da biblioteca [Integrações](https://github.com/nandobfer/integracoes/tree/v0.28.0) (Q21); itens 2–8 da [issue #6](https://github.com/alfredo-petri/scriptum/issues/6), que seguem como manutenção da 0.4 (o item 1 só orienta os novos executores; Q20).

## Dependências e coordenação

- **Depende de:** `0.4.0` (núcleo editorial, propostas, cursor de eventos, regra de travas e `runDuePublications` como modelo de chamada do host). Emenda decisões aprovadas apenas onde a Q02 e a Q05 indicam.
- **Numeração com a S4** (contribuidores, comentários e moderação), especificada em paralelo noutra worktree: a S3 usa a **spec 004** e a **migração `0004_agents.sql`**; a S4 usa a spec 005 e a migração `0005`. O migrador aplica os arquivos pendentes em ordem alfabética, então uma release com `0005` não deve chegar a um banco antes da `0004`: se a S4 ficar pronta primeiro, as releases precisam ser reordenadas ou renumeradas antes da tag (Q18).
- **Superfícies compartilhadas com a S4** (conflitos de merge esperados, sem conflito de contrato): união `PolicyAction`, catálogo de eventos, `createAuthoringTools`, `docs/reference.md`, `docs/INDEX.md`, `aicontext/INDEX.md` e a regra de travas. Se a S4 quiser agentes moderando comentários, ela depende desta spec (novo tipo de proposta, fora daqui).

## Linguagem e contexto (DDD)

Contexto **Automação**, separado do contexto **Editorial**. A automação só toca o editorial por leituras escopadas à tarefa e pela criação de propostas; nunca escreve revisões, publicações, agendamentos de publicação, taxonomia ou mídia.

| Termo | Definição | Agregado e consistência |
| --- | --- | --- |
| **Agent** | Identidade estável por organização (`key` única), nome, estado `active`/`archived` e ponteiro para a versão corrente, escolhida por humano. | Raiz. Criar versão, ativar e arquivar serializam na linha do agente. |
| **AgentVersion** | Configuração imutável e numerada (1, 2, …) por agente: instruções, skills (versões fixas), capacidade de modelo, ferramentas permitidas, autonomia, tipos de proposta permitidos e limites padrão por execução. Número independente da versão do pacote (constituição 7). | Filha do agente; conteúdo imutável por gatilho, como revisões. |
| **Skill / SkillVersion** | Instruções reutilizáveis (Markdown, tratado como texto) com a lista de ferramentas que exigem. A versão é imutável. **Skills não concedem acesso**: exigem ferramentas que a versão do agente precisa permitir e a política precisa autorizar. | Skill é raiz; versão imutável. |
| **Capacidade de modelo** | Nome estável do host (ex.: `translate.quality`) resolvido pelo registro de provedores em provedor, modelo, preço e teto de saída. Scriptum guarda nomes e IDs, nunca credenciais. | Porta do host (R3). |
| **Ferramenta** | ID, descrição, esquema de entrada e **efeito**: `read` (sem efeito), `propose` (cria proposta; só ferramentas do Scriptum) ou `external` (efeito fora do Scriptum; ferramentas do host ou de MCP). | Ferramentas do Scriptum são fixas; as demais vêm da porta do host (R4). |
| **Run** | Uma execução de uma versão congelada sobre uma **tarefa** (tipo, post, idiomas, entrada), em nome de um humano delegante, com limites congelados. Estados `queued → running ⇄ awaiting_approval`, depois `succeeded`, `failed` ou `cancelled`; os três últimos são finais, com `endReason`. | Raiz da execução; toda mudança de estado trava a linha da run. |
| **Step** | Registro append-only de uma etapa: chamada de modelo (reserva, uso, duração, motivo de término) ou chamada de ferramenta (ID, efeito, resultado resumido, proposta ou aprovação criada). Sem prompts nem respostas do modelo (Q14). | Filha da run, numerada; idempotente por índice. |
| **Approval** | Pedido de decisão humana para **uma** chamada de ferramenta que a autonomia não libera. Estados `pending`, depois `approved`, `denied`, `expired` ou `cancelled`. Diferente da decisão sobre a proposta. | Filha da run. |
| **Budget** | Teto de custo por período (mês UTC) da organização e, opcionalmente, de um agente, em micro-unidades; razão (ledger) de reservas e liquidações. | Linha por escopo e período; travada em cada reserva. |
| **AgentSchedule** | Intenção humana recorrente de iniciar runs de uma versão sobre uma tarefa, executada depois sob reautorização do dono. | Raiz; disparo idempotente por janela. |
| **Proposal** (reaproveitada) | A proposta da 0.2 ganha `kind`: `translation` (existente) ou `revision` (novo conteúdo para uma variante do mesmo post), e origem `operation` ou `run`. Aceitar cria um rascunho; nunca publica. | Mesmo agregado e regras de obsolescência da 0.2 (Q03, Q05). |

**Autonomia** é atributo da versão (Q06): define quais efeitos uma run pode produzir sem aprovação prévia por chamada. Nenhum nível inclui publicar, aprovar, aceitar, rejeitar, agendar publicação, retirar, gerir taxonomia ou registrar mídia.

## Invariantes

1. Organização em toda chave, leitura, efeito e evento; ID de outra organização se comporta como desconhecido.
2. `AgentVersion` e `SkillVersion` são imutáveis. A run congela, no início, a versão, as skills, a capacidade resolvida (provedor, modelo, preço), as ferramentas descritas e os limites; ativar outra versão, mudar o registro ou o catálogo do host não altera runs existentes.
3. **O agente nunca publica.** Nenhuma ferramenta, comando, skill ou nível de autonomia permite a um contexto de agente (com ou sem delegação) publicar, aprovar, submeter, aceitar ou rejeitar propostas, agendar ou retirar publicação, gerir taxonomia ou registrar mídia. Esses comandos continuam exigindo humano sem delegação (D05).
4. **Proposta separada da publicação.** O único efeito editorial de uma run é uma proposta `pending` (ou `stale`), vinculada à run, à chamada de ferramenta, à versão do agente e às bases. Aceitar cria só rascunho; o publicado não muda até um humano aprovar e publicar.
5. Skills e instruções não concedem acesso. Uma chamada de ferramenta só executa se estiver na lista da versão **e** a política autorizar, na execução, a interseção delegante ∩ executor ∩ delegação (regra 1 da spec 002).
6. **Revogação.** Cada escrita da automação (reivindicar, reservar, liquidar, chamar ferramenta, decidir aprovação, disparar agenda) trava a versão de política e a compara (D05). Depois do commit de `advancePolicyVersion`, nenhuma escrita autorizada antes confirma; a run termina `failed` com `endReason: "revoked"` na próxima escrita.
7. **Orçamento.** Nenhuma chamada de modelo começa sem reserva concedida. A soma de reservas abertas e liquidações do período nunca ultrapassa o teto por concessão de reserva; só o uso real acima do reservado pode ultrapassá-lo, fica registrado e encerra a run (`budget_exhausted`).
8. Estados finais de run e aprovação são imutáveis. Run cancelada ou encerrada não aceita etapa, chamada de ferramenta, aprovação nem proposta; cancelamento e criação de proposta serializam na linha da run.
9. Idempotência durável: `startRun` por intenção; etapa por `(run, índice)`; chamada de ferramenta por `(run, toolCallId)`; no máximo uma proposta por chamada; um disparo por agenda e janela. Reentregas devolvem o efeito existente.
10. A fila, o worker, a skill, a agenda e aprovações passadas não decidem autorização. Nenhuma transação fica aberta durante chamada de modelo ou de ferramenta externa.
11. Sem segredos, prompts, instruções, conteúdo, argumentos de ferramenta ou IDs de ator na telemetria. Credenciais e conexões (provedores, MCP) ficam no host.
12. Leitura delegada só pelos comandos escopados à run e à tarefa (emenda da invariante 11 da spec 003, Q02); toda outra leitura com `delegationId` segue negada.

## Requisitos

### R1. Catálogo versionado de agentes e skills

- `createSkill` e `createSkillVersion` (instruções até 64 KiB, `requiredTools`); `createAgent`, `createAgentVersion`, `activateAgentVersion`, `archiveAgent`; leituras `getAgent`, `listAgents`, `getAgentVersion`, `listSkills`, `getSkillVersion`.
- Uma nova versão parte de `expectedLatestNumber` (otimista, como `expectedRevisionId`): duas criações concorrentes sobre o mesmo número → uma vence, a outra `conflict`.
- Validação de `createAgentVersion`: skills existentes e da organização; `requiredTools` de cada skill ⊆ `tools` da versão; cada ferramenta descrita pelo Scriptum ou pela porta do host; capacidade descrita pelo registro; limites ≤ tetos da organização (configuração); `outputs` ⊆ tipos de proposta suportados (Q03). Portas consultadas fora da transação; a descrição obtida é gravada com a versão.
- Ativar não afeta runs existentes nem agendas fixadas (Q11). Arquivar o agente impede novas runs e agendas; efeito sobre runs em curso na Q17. Nada é apagado.

### R2. AI SDK

- O núcleo continua sem dependência de runtime de IA. O protocolo de execução (R6) é neutro de transporte e de SDK: qualquer worker pode implementá-lo.
- Um executor opcional sobre o AI SDK 7 (`generateText` com ferramentas, `stopWhen` por número de etapas, `prepareStep` para reservar e `onStepFinish` para liquidar, `abortSignal` para cancelamento e prazo) entra num subcaminho próprio; forma da dependência na Q01.
- Os testes do executor usam os modelos simulados de `ai/test`, sem provedor real nem rede.

### R3. Registro de provedores

```ts
interface ModelRegistryPort {           // núcleo, sem tipos do AI SDK
  describe(input: { organizationId: string; capability: string }): Promise<ModelDescription | null>
}
interface ModelDescription { provider: string; modelId: string; maxOutputTokens: number; pricing: { inputMicrosPerMillion: number; outputMicrosPerMillion: number } }
interface LanguageModelResolver {       // só no executor
  languageModel(description: ModelDescription): LanguageModel
}
```

- O host registra capacidades por organização e resolve credenciais; o Scriptum grava `capability`, `provider`, `modelId` e preço congelados na run. Custo calculado pelo Scriptum a partir do uso e do preço congelado (Q08). Capacidade desconhecida → `invalid_input`; porta indisponível → `unavailable`.

### R4. Ferramentas e MCPs

- **Ferramentas do Scriptum** (só disponíveis dentro de uma run, escopadas à tarefa): `read_task_variant` (revisão corrente e publicada dos idiomas da tarefa, Q02), `propose_revision` e `propose_translation` (Q03, Q04). Não existe ferramenta de publicação, decisão, agenda, taxonomia ou mídia, e o executor recusa nomes fora da versão.
- **Ferramentas do host e de MCP**: `ToolRegistryPort.describe({ organizationId, toolId })` → `{ toolId, source: "host" | "mcp", server?, effect: "read" | "external", inputSchema, description } | null`. IDs `host:<nome>` e `mcp:<servidor>/<ferramenta>`. O host conecta os servidores MCP (por exemplo com `@ai-sdk/mcp`) e executa as chamadas; o Scriptum guarda só IDs e decisões (Q24).
- Toda chamada de ferramenta passa por `callRunTool`: valida argumentos pelo esquema congelado (até 16 KiB), reautoriza e decide `executed` (ferramentas do Scriptum), `allowed` (ferramenta do host com efeito `read`, ou liberada pela autonomia) ou `approval_required`.
- Distinto do R9 da spec 003: as **definições MCP de autoria** (`createAuthoringTools`) ganham as operações humanas desta spec, para o host montar no seu servidor MCP; as ferramentas que o **modelo** usa dentro de uma run são outro conjunto (`createRunTools`, no executor).

### R5. Limites, orçamento e autonomia

- **Limites por run** (padrões configuráveis; a versão define padrões, `startRun` pode só reduzir): `maxSteps` 20 (teto 100), `maxOutputTokens` 8.000 por etapa, `maxCostMicros` 1.000.000, `timeoutMs` 600.000 (prazo absoluto a partir da primeira reivindicação), `maxToolCalls` 50. Limites de tamanho: instruções 64 KiB, skills por versão 16, ferramentas por versão 32, argumentos de ferramenta 16 KiB, entrada da tarefa 16 KiB, motivo de falha 1 KiB.
- **Orçamento (Q07):** teto mensal (mês UTC pelo `ClockPort`) da organização e, opcionalmente, por agente. `reserveStep` reserva `min(teto restante da run, maxOutputTokens × preço de saída + entrada estimada × preço de entrada)`; concede só se couber na run, no agente e na organização. `settleStep` liquida com o uso real e devolve a diferença. Uso real acima do reservado é gravado por inteiro e encerra a run. Baixar o teto vale a partir da próxima reserva. Reserva órfã (lease expirado) é liquidada pelo valor reservado (Q16).
- **Autonomia (Q06):** `supervised` — toda chamada com efeito `propose` ou `external` exige aprovação; `propose` (padrão) — propostas sem aprovação prévia (já dependem de decisão humana), `external` sempre com aprovação. Leituras nunca exigem aprovação.

### R6. Execução, histórico e protocolo do worker

1. Humano chama `startRun` (idempotente por `intentId`); a run nasce `queued` e o host enfileira o `runId` na sua fila.
2. O worker, como agente com delegação, chama `claimRun({ runId, leaseMs })`: reautoriza, recebe a tarefa, a versão congelada, as skills, as ferramentas, os limites e um `leaseToken` com `attempt`. Duas reivindicações concorrentes: uma vence; um lease ativo devolve `conflict`.
3. Para cada chamada de modelo: `reserveStep` → chamada fora do Scriptum → `settleStep` com uso, duração e motivo de término. Para cada chamada de ferramenta: `callRunTool`; ferramentas externas liberadas são executadas pelo worker, que informa `recordToolResult` (resumo: código e tamanho, nunca o conteúdo).
4. `approval_required` muda a run para `awaiting_approval` e cria a aprovação com ferramenta e argumentos (para o humano ver o que será executado). O worker encerra o lease; após a decisão a run volta a `queued` e o host reenfileira (evento `approval.decided`).
5. `finishRun({ outcome: "succeeded" | "failed", code? })` encerra. O prazo, o teto de etapas, o orçamento, a revogação e o cancelamento encerram a run na primeira escrita que os detecta, ou em `reapRuns`.
6. **Histórico:** `getRun` e `listRuns` mostram estado, `endReason`, versão, capacidade congelada, etapas, uso e custo, aprovações e propostas da run. Nada é apagado.

### R7. Cancelamento e aprovação

- `cancelRun` (humano, `run.cancel`) leva qualquer estado não final a `cancelled`, cancela aprovações pendentes e libera reservas abertas pelo valor reservado. O worker descobre na próxima chamada (`conflict` com `reason: "cancelled"`, Q13) e aborta o modelo pelo `AbortSignal`; o executor também observa `run.cancelled` se o host repassar eventos. Uma proposta só é criada se a run estiver `running` sob a trava da run.
- `decideApproval` (humano sem delegação, `run.approve` no idioma da tarefa) aprova ou nega uma aprovação `pending` de run não final. A aprovação libera **uma** chamada com os mesmos argumentos (comparados por representação canônica); expira em 7 dias (configurável) por `reapRuns`. A mesma pessoa pode ser delegante e aprovadora se a política autorizar cada ação (D05).

### R8. Agendas

- `createAgentSchedule` (humano, `agent.schedule` + as ações de `startRun` da tarefa), `cancelAgentSchedule`, `listAgentSchedules`. Recorrência e versão na Q10 e na Q11.
- `runDueAgentSchedules({ limit })`: chamada confiável do host, como `runDuePublications`: uma transação por agenda, ordem de travas da spec, `FOR UPDATE SKIP LOCKED`, reautorização do dono fora da transação e conferida sob a versão travada. Cada janela gera no máximo uma run (chave `(schedule, slot)`), a run sobreposta pula a janela e só a última janela perdida é recuperada (Q12). Dono revogado ou agente arquivado → disparo `failed` com evento; a agenda continua ativa até ser cancelada.
- Aplicar desde o início o item 1 da issue #6: telemetria por item (resultado e duração, `internal_error` separado de falha transitória) e rotação, para que um item sempre falho não prenda o lote (Q20).

### R9. Paridade

Toda operação com contexto entra nas duas entradas de aplicação e na matriz de paridade (A07/C06/C12 estendidos), com prova de mutação. Fora da matriz, como chamadas confiáveis do host: `runDueAgentSchedules` e `reapRuns`. O MCP documental segue somente leitura e serve 100% do manual.

## Contratos de aplicação

Mesmas regras da spec 002: contexto confiável separado do payload, validação no servidor, `Result` com os códigos existentes (Q13), sem HTTP; ordem de verificação contexto → entrada → humano/delegação → política → busca e estado, documentada por comando (itens 5 da issue #6 e P02). Comandos que resolvem a run, a aprovação ou a agenda antes da política seguem a regra de IDs da Q03 da spec 003 (existência de UUID não é segredo dentro da organização).

**Novas ações de política (Q19):** `agent.read`, `agent.manage`, `agent.run`, `agent.schedule`, `run.read`, `run.cancel`, `run.approve`, `run.execute`, `budget.read`, `budget.manage`. Catálogo e orçamento usam o idioma sentinela `*`; ações sobre runs usam o idioma alvo da tarefa. **Nota para políticas permissivas:** `() => true` passa a conceder todas; o quickstart e as notas de release mandam listar ações.

| Comando | Ator | Política (idioma) | Entrada principal | Efeito | Erros |
| --- | --- | --- | --- | --- | --- |
| `createSkill` | humano | `agent.manage` (`*`) | `key`, `name` | Skill; evento `skill.created` | `invalid_input`, `access_denied`, `conflict` (key) |
| `createSkillVersion` | humano | `agent.manage` (`*`) | `skillId`, `expectedLatestNumber`, `instructions`, `requiredTools` | Versão imutável `n+1` | `invalid_input`, `access_denied`, `not_found`, `conflict` |
| `createAgent` | humano | `agent.manage` (`*`) | `key`, `name`, `description?` | Agente sem versão corrente | `invalid_input`, `access_denied`, `conflict` |
| `createAgentVersion` | humano | `agent.manage` (`*`) | `agentId`, `expectedLatestNumber`, `instructions`, `skillVersionIds`, `model.capability`, `tools`, `autonomy`, `outputs`, `limits?` | Versão imutável; não ativa | `invalid_input` (skill exige ferramenta ausente, capacidade ou ferramenta desconhecida, limites), `access_denied`, `not_found`, `conflict`, `unavailable` (portas) |
| `activateAgentVersion` | humano | `agent.manage` (`*`) | `agentId`, `agentVersionId`, `expectedCurrentVersionId` | Troca o ponteiro | `access_denied`, `not_found`, `conflict` (ponteiro mudou, agente arquivado) |
| `archiveAgent` | humano (confirmação no host) | `agent.manage` (`*`) | `agentId`, `expectedCurrentVersionId` | Arquiva; efeito em runs pela Q17; agendas canceladas | `access_denied`, `not_found`, `conflict` |
| `getAgent`, `listAgents`, `getAgentVersion`, `listSkills`, `getSkillVersion` | humano | `agent.read` (`*`) | IDs, cursor | Leitura do catálogo | `access_denied`, `not_found` |
| `setBudget` | humano | `budget.manage` (`*`) | `agentId?`, `limitMicros` ou `null`, `expectedLimitMicros` | Teto do período corrente e seguintes | `invalid_input`, `access_denied`, `conflict` |
| `getBudget` | humano | `budget.read` (`*`) | `agentId?` | Teto, liquidado, reservado, período | `access_denied`, `not_found` |
| `startRun` | humano | `agent.run` (alvo) + ações da tarefa como delegante: `revision` → `revision.read`, `revision.edit` (alvo); `translation` → `source.read` (origem), `translation.request` (alvo) | `agentId`, `agentVersionId?` (padrão: corrente), `intentId`, `task`, `limits?` | Run `queued` com tudo congelado; evento `run.queued` | `invalid_input`, `access_denied`, `not_found`, `conflict` (arquivado, sem versão, tipo fora de `outputs`), `key_conflict` (mesma intenção, outro payload), `unavailable` |
| `getRun`, `listRuns` | humano | `run.read` (alvo) | `runId` / filtros e cursor | Histórico (R6.6); `listRuns` omite idiomas negados | `access_denied`, `not_found` |
| `cancelRun` | humano | `run.cancel` (alvo) | `runId` | `cancelled`; aprovações canceladas; reservas liquidadas | `access_denied`, `not_found`, `conflict` (já final) |
| `decideApproval` | humano sem delegação | `run.approve` (alvo) | `approvalId`, `decision` | `approved`/`denied`; run volta a `queued` | `access_denied`, `not_found`, `conflict` (não pendente, run final) |
| `claimRun` | agente com delegação | delegante ∩ executor ∩ delegação: `run.execute` + ações da tarefa | `runId`, `leaseMs` | Lease, `attempt`, tarefa e configuração congeladas; `running` | `access_denied`, `not_found`, `conflict` (final, lease ativo, aguardando aprovação), `unavailable` |
| `reserveStep` | agente com delegação | `run.execute` | `runId`, `leaseToken`, `stepIndex`, `estimatedInputTokens` | Reserva no ledger | `conflict` (`reason`: `cancelled`, `budget_exhausted`, `step_limit`, `deadline`, `lease`), `access_denied`, `invalid_input` |
| `settleStep` | agente com delegação | `run.execute` | `runId`, `leaseToken`, `stepIndex`, `usage`, `durationMs`, `finishReason` | Liquida; pode encerrar a run por orçamento | idem |
| `callRunTool` | agente com delegação | `run.execute` + ação da ferramenta (`revision.read` para leitura; para propostas, as ações de `requestTranslation`/`completeTranslation` ou `revision.read` + `revision.edit` no alvo) | `runId`, `leaseToken`, `stepIndex`, `toolCallId`, `tool`, `args` | `executed` (com resultado ou `proposalId`), `allowed` ou `approval_required` (`approvalId`) | `invalid_input` (ferramenta fora da versão, argumentos), `access_denied`, `conflict`, `stale` |
| `recordToolResult` | agente com delegação | `run.execute` | `runId`, `leaseToken`, `toolCallId`, `status`, `bytes` | Registra resultado externo (sem conteúdo) | `conflict`, `access_denied` |
| `finishRun` | agente com delegação | `run.execute` | `runId`, `leaseToken`, `outcome`, `code?` | Estado final e evento | `conflict`, `access_denied` |
| `createAgentSchedule` | humano | `agent.schedule` (alvo) + ações de `startRun` | `agentId`, `agentVersionId`, `task`, recorrência, `limits?` | Agenda ativa | `invalid_input`, `access_denied`, `not_found`, `conflict` |
| `cancelAgentSchedule`, `listAgentSchedules` | humano | `agent.schedule` / `agent.read` | `scheduleId` / cursor | Cancela / lista | `access_denied`, `not_found`, `conflict` |
| `acceptProposal`, `rejectProposal`, `getProposal` (existentes) | humano | como hoje; para `revision`: `proposal.decide` + `revision.edit` (alvo) | `proposalId` | Rascunho / rejeição / leitura, com `kind` e `runId` | como hoje |
| `runDueAgentSchedules` | host (sem contexto) | reautoriza o dono | `limit` | Runs criadas, `skipped`, `failed`, `unavailable` | — |
| `reapRuns` | host (sem contexto) | — | `limit` | Leases vencidos → `queued` (ou `failed` por prazo), aprovações expiradas, reservas órfãs liquidadas | — |

Os comandos do worker reaproveitam a regra 5 da spec 002: executores só executam a sua tarefa. Contexto delegado fora desses comandos continua `access_denied` (invariante 12).

### Regra de travas

Estende a ordem vigente (política → post → agendamento ou proposta → taxonomia → contador de eventos): **política** (compartilhada) → **post** → **agente** → **agenda de agente** → **run** → **aprovação** → **orçamento** (agente, depois organização) → **proposta/operação** → **taxonomia** → **contador de eventos**. Comandos de catálogo não travam post. Nenhum comando trava depois do primeiro evento. Reservas e liquidações não emitem evento (exceto `budget.exhausted`), para não ampliar a serialização do contador por organização (P16); etapas não geram eventos.

## Eventos

Novos tipos no cursor de `listEvents`, só com IDs, números, estados, códigos e uso: `skill.created`, `skill.version_created`, `agent.created`, `agent.version_created`, `agent.version_activated`, `agent.archived`, `budget.updated`, `budget.exhausted`, `run.queued`, `run.started` (`attempt`), `run.awaiting_approval`, `run.succeeded`, `run.failed` (`endReason`), `run.cancelled`, `approval.requested` (ferramenta, sem argumentos), `approval.decided`, `agent_schedule.created`, `agent_schedule.cancelled`, `agent_schedule.triggered` (`runId`), `agent_schedule.failed`. `proposal.created` ganha `kind` e `runId` (nulo para operações legadas). Instruções, argumentos, conteúdo e prompts nunca entram em eventos.

## Migração `0004_agents.sql`

Aditiva, transacional, sem reescrever dados; meta: writers 0.4.0 seguem gravando durante e depois (lição do item 2 da issue #6: documentar travas curtas de `ALTER TABLE` e a nova tentativa da escrita que falhar).

- **Novas tabelas** (organização em toda PK, FK composta e índice): `scriptum_skills`, `scriptum_skill_versions`, `scriptum_agents`, `scriptum_agent_versions`, `scriptum_agent_version_skills`, `scriptum_budgets` (escopo, período, teto, liquidado, reservado), `scriptum_budget_ledger`, `scriptum_runs` (chave de intenção única, versão, capacidade e limites congelados, delegante, estado, `end_reason`, lease, `attempt`, prazo), `scriptum_run_steps` (única `(run, step_index)`), `scriptum_run_tool_calls` (única `(run, tool_call_id)`), `scriptum_approvals`, `scriptum_agent_schedules`, `scriptum_agent_schedule_triggers` (única `(schedule, slot)`).
- **Imutabilidade por gatilho** em versões de agente e skill, vínculos versão → skill, etapas, ledger e chamadas de ferramenta registradas; CHECKs de estado e de transição final.
- **`scriptum_proposals`** (Q05): `kind text NOT NULL DEFAULT 'translation'`, `run_id uuid` e `tool_call_id text` com FK composta e única parcial `(organization_id, run_id, tool_call_id)`; `operation_id` e colunas de origem passam a anuláveis com CHECK por tipo (`translation` exige origem e operação; `revision` exige `run_id` e não tem origem). Linhas existentes ficam `translation`, inalteradas.
- Paridade Drizzle × banco (H08/P06) cobre tudo; teste de atualização: aplicar até `0003`, semear como uma instalação 0.4.0, migrar, ler e decidir propostas antigas pela API nova; migração concorrente com escritas 0.4.0 não deixa esquema parcial e a escrita que falhar passa ao repetir.

## Aceite

Todos contra PostgreSQL real (16 e 18 na CI), conexões independentes e barreiras determinísticas, sem temporizações; relógio injetado; efeitos verificados no banco; modelos simulados, sem rede.

| ID | Evidência |
| --- | --- |
| G01 | **Primeiro teste — proposta separada da publicação.** Montagem só com comandos da 0.4: post `en` publicado em `P1`. A primeira asserção é `expect(scriptum).toHaveProperty("startRun")`, para que o vermelho seja de asserção, não `TypeError`. Depois: humano cria agente e versão com `outputs: ["revision"]`, inicia a run; o worker reivindica, reserva, liquida e chama `propose_revision` → uma proposta `pending`, `kind: "revision"`, com `runId`, versão e base. `getPublished`/`listPublished` ainda devolvem `P1`; `listEvents` não tem `publication.*`. O contexto do agente (com e sem delegação) recebe `access_denied` sem efeito em `publish`, `approve`, `submitForReview`, `acceptProposal`, `rejectProposal`, `schedulePublication`, `unpublish`, `createTerm`, `registerMedia`; `callRunTool` com `publish` ou ferramenta fora da versão → `invalid_input`. O humano aceita → só rascunho; publicar antes de aprovar → `conflict`. Nível `supervised`: a proposta só nasce depois de aprovação. Agenda disparada nunca publica. |
| G02 | **Orçamento.** Duas runs concorrentes cujas reservas só cabem uma: uma recebe a reserva, a outra termina `budget_exhausted` sem chamar o modelo (contador do modelo simulado = 0). Uso real acima do reservado é gravado, encerra a run e emite `budget.exhausted` uma vez. Teto do agente e da organização respeitados juntos. Baixar o teto vale na próxima reserva. Virada do mês UTC pelo relógio injetado abre novo período. Reserva órfã de lease vencido é liquidada pelo valor reservado (Q16). Soma do ledger = liquidado + reservado. |
| G03 | **Revogação.** Revogar o delegante, o executor ou a delegação (com `advancePolicyVersion`) entre etapas: a próxima escrita nega e a run termina `revoked`. Revogação concorrente com `callRunTool`/`propose_revision`, nos dois ordenamentos: confirmada antes → nenhuma proposta; a escrita com a versão travada termina antes e a revogação espera (como A06). Aprovação pendente após revogação: aprovar não libera a chamada. Dono de agenda revogado → disparo `failed`, sem run. `claimRun` após revogação → `access_denied`. |
| G04 | Catálogo: versões imutáveis no banco (gatilho); criação concorrente da mesma versão → um `conflict`; skill que exige ferramenta ausente → `invalid_input`; skill cujas instruções "concedem" publicação não muda nada (política nega); ativar outra versão não altera runs `queued` ou `running` (congeladas). |
| G05 | Idempotência e reentrega: `startRun` equivalente por UI e MCP converge (propriedades reordenadas); mesma intenção com payload diferente → `key_conflict` sem escrita; `reserveStep`, `settleStep`, `callRunTool` repetidos devolvem o existente; uma proposta por `toolCallId`; dois workers reivindicando → um lease; lease vencido, `reapRuns` e nova reivindicação com `attempt` 2; falha injetada entre proposta e evento não persiste nenhum dos dois. |
| G06 | Cancelamento: em `queued`, `running` e `awaiting_approval`; cancelamento × criação de proposta nos dois ordenamentos (só uma vence); cancelar run final → `conflict`; o executor aborta o modelo simulado pelo `AbortSignal` e não grava etapa depois. |
| G07 | Aprovação: ferramenta `external` → `awaiting_approval` com argumentos visíveis ao humano; aprovar libera uma chamada com os mesmos argumentos; argumentos diferentes exigem nova aprovação; negar registra e a run segue ou termina conforme o worker; executor não decide (`access_denied`); expiração por `reapRuns`; aprovação de outra organização → `not_found`. |
| G08 | Limites: `maxSteps`, `maxToolCalls`, `maxOutputTokens`, prazo absoluto, tamanhos de instruções, argumentos e entrada; exceder encerra ou recusa sem efeito extra; `startRun` não amplia limites da versão. |
| G09 | Agendas: duas instâncias de `runDueAgentSchedules` em paralelo → uma run por janela; sobreposição pula; só a última janela perdida é recuperada; cancelamento concorrente com disparo; item sempre falho não prende o lote e aparece na telemetria (issue #6, item 1). |
| G10 | Executor AI SDK (Q01): `MockLanguageModel` com chamadas de ferramenta; ferramentas do Scriptum roteadas por `callRunTool`; ferramenta MCP simulada pela porta do host passa por aprovação; para em `maxSteps`; reserva antes de cada etapa e liquida depois; telemetria sem prompt. |
| G11 | Histórico e privacidade: `getRun`/`listRuns` com etapas, uso, custo, aprovações e propostas; `listRuns` omite idiomas negados; varredura das tabelas novas e da telemetria não encontra prompt, instruções da run, conteúdo de resposta nem segredo do registro. |
| G12 | Traduções por run (Q04) coexistem com a 0.2: `requestTranslation`/`completeTranslation` inalterados; proposta de tradução por run obedece às regras de `stale` e `outdated`; aceitar exige as mesmas ações. |
| G13 | Isolamento e paridade: duas organizações com mesma `key` de agente e skill; IDs cruzados em todos os comandos → `not_found`; matriz de paridade estendida com prova de mutação; MCP documental sem escrita. |
| G14 | Migração `0004` a partir da 0.4.0 com dados e concorrente com escritas, CI, `check:dist`, leitura integral do manual via MCP e `check:consumer` com o quickstart atualizado contra banco vazio. |

## Plano técnico, TDD e tarefas

1. **Aprovação:** responder Q01–Q24; fixar versões exatas de qualquer dependência aprovada antes da instalação.
2. **G01 primeiro**, com o vermelho pela asserção descrita; depois G03 e G02 (as três propriedades centrais), e G04–G14, um por vez: vermelho pelo motivo certo → menor implementação → refatoração. Dublês só nas fronteiras externas (modelo, registro, ferramentas do host); nunca para provar isolamento, unicidade, travas ou transações.
3. **Arquitetura:** domínio da automação em `src/core/agents/` (catálogo, run, orçamento, aprovação, agenda) sobre as mesmas portas; reaproveitar `service.ts` para propostas (um só caminho de criação e decisão, inclusive obsolescência). Portas novas em `types.ts`; primitivas em `StoreTransaction`; SQL só no adapter. Portas externas e chamadas de modelo fora de transação; ordem de travas acima, com teste de impasse.
4. **Executor:** subcaminho próprio conforme Q01, sem acoplar o núcleo ao AI SDK; `createRunTools` separado de `createAuthoringTools`.
5. **Telemetria:** um evento por comando e por etapa (resultado, duração, uso, `provider` e `modelId`, versão do pacote), sem conteúdo nem IDs de ator.
6. **CI:** jobs existentes; teste de atualização a partir de 0.4.0; teste de migração concorrente.
7. **Manual em inglês:** reescrever `docs/agents.md` (catálogo, runs, protocolo do worker, executor, orçamento, autonomia, aprovação, cancelamento, agendas); atualizar `INDEX`, `reference` (comandos, portas, ações, limites, eventos, ordem de erros), `operations` (migração `0004`, `runDueAgentSchedules`, `reapRuns`, contenção de orçamento), `quickstart` (lista de ações), `releases`, `mcp` e a skill. 100% servido pelo leitor MCP na mesma versão.
8. **Contexto interno:** registrar decisões por ID em `aicontext/arquitetura.md` e no índice na mesma entrega; Changeset em commit próprio; `dist/` reconstruído em todo commit que muda `src/`.

## Riscos

| Risco | Mitigação |
| --- | --- |
| Agente contorna a fronteira de publicação por uma ferramenta do host com efeito externo (ex.: CMS de terceiros) | Efeito `external` sempre com aprovação (Q06); documentar que o host não deve expor publicação como ferramenta; G01 cobre os comandos do Scriptum. |
| Injeção de prompt em conteúdo ou skill leva o modelo a pedir ações indevidas | Autorização não depende do modelo: lista da versão ∩ política na execução; propostas exigem decisão humana; conteúdo nunca é executado. |
| Contenção na linha de orçamento por organização | Reservas por etapa (não por token), transações curtas, sem evento; monitorar como P16 em `operations.md`. |
| Custo real acima da estimativa | Preço congelado na run, ultrapassagem registrada e run encerrada; teto por run limita o excesso a uma etapa. |
| Crescimento de etapas e ledger | Índices por organização e run; retenção fica com o host (sem exclusão nesta fatia, como a 0.2). |
| Divergência de versões do AI SDK (major frequente) | Núcleo sem dependência; executor isolado em subcaminho com teste de contrato (G10). |
| Conflitos de merge com a S4 | Coordenação só pela numeração; superfícies compartilhadas listadas acima; rebase da segunda a mergear. |
| Migração na ordem errada se a S4 sair antes | Q18: ordem de releases ou renumeração antes da tag. |

## Questões abertas

Nenhuma decidida. A coluna **Emenda** indica quando a escolha altera spec ou decisão aprovada e exige aprovação explícita como emenda.

| ID | Questão | Alternativas | Impacto | Emenda | Recomendação |
| --- | --- | --- | --- | --- | --- |
| Q01 | Forma da dependência do AI SDK | (a) núcleo sem IA; executor em `@alfredo-petri/scriptum/ai` com `ai` como `peerDependency` opcional (fixar `7.1.16` em dev; hoje `ai` traz `@ai-sdk/gateway` como dependência); (b) `ai` como dependência de runtime do pacote; (c) sem executor, só o protocolo R6 | (b) pesa em quem não usa agentes; (c) cada host reescreve o laço | Não (D06 lista dependências; nova entrada justificada) | (a) |
| Q02 | Leituras delegadas durante a run | (a) só `claimRun` e `read_task_variant`, limitadas ao post e aos idiomas da tarefa; (b) só o instantâneo devolvido por `claimRun`, sem leitura posterior; (c) leituras delegadas gerais | (b) mais restrita, mas o agente não vê mudanças até propor (a proposta nasce `stale`); (c) amplia superfície | **Sim, em qualquer opção que leia além de `getTranslationJob`:** invariante 11 da spec 003 e regras 1 e 5 da spec 002 | (a) |
| Q03 | Tipos de proposta na S3 | (a) `translation` e `revision` (variante de post existente, inclusive idioma novo com base nula); (b) (a) + `post` (post novo); (c) só `translation` | (b) exige nova regra de criação e slug; (c) agentes ficam limitados à tradução | Não | (a) |
| Q04 | Traduções por run × operações da 0.2 | (a) coexistir: `propose_translation` cria operação (chave com `agentVersionId` e geração `run:<id>/<toolCallId>`) e proposta na mesma transação; API 0.2 intacta; (b) depreciar `getTranslationJob`/`completeTranslation` em favor de runs; (c) runs não traduzem | (a) dois caminhos para a mesma proposta, uma regra; (b) quebra hosts na próxima remoção | (b) sim: fluxo da spec 002 | (a) |
| Q05 | Esquema das propostas de run | (a) evoluir `scriptum_proposals` (`kind`, `run_id`, `tool_call_id`, colunas anuláveis com CHECK por tipo); (b) tabela própria `scriptum_run_proposals` | (a) reaproveita aceite, rejeição e obsolescência; (b) duplica regras | Sim, em (a): `ProposalView` e linguagem da spec 002 (proposta passa a ter tipo; aditivo) | (a) |
| Q06 | Níveis de autonomia | (a) `supervised` e `propose`; `external` sempre com aprovação; (b) três níveis, com `external` liberável; (c) só sinalizador de aprovação por ferramenta | (b) efeitos externos sem humano; (c) menos legível | Não | (a); liberar externos vira emenda futura |
| Q07 | Escopo e período do orçamento | (a) organização + agente opcional, mês UTC, reserva e liquidação; (b) só organização; (c) só o teto por run da 0.2 | (b) um agente esgota tudo; (c) não limita gasto agregado | Não | (a) |
| Q08 | Origem do custo | (a) Scriptum calcula pelo uso e preço congelados do registro; (b) worker informa `costMicros` (como a 0.2); (c) registro expõe `cost(usage)` do host | (b) confia no worker; (c) não congelável | Não | (a) |
| Q09 | Orçamento para operações de tradução da 0.2 | (a) só contabilizar no ledger em `completeTranslation`, sem recusar; (b) reservar `maxCostMicros` em `requestTranslation`; (c) não contar | (b) reservas presas se o worker nunca concluir; (c) gasto invisível | (b) sim: contrato de `requestTranslation` | (a) |
| Q10 | Recorrência das agendas | (a) intervalo fixo em minutos (mín. 15) com âncora, sem dependência; (b) cron com fuso, nova dependência (`cron-parser`) | (b) mais expressivo, dependência e regras de horário de verão | Não | (a) |
| Q11 | Versão usada pela agenda | (a) versão fixada na criação; mudar exige editar a agenda; (b) segue a versão corrente no disparo | (b) ativar uma versão muda execuções não assistidas | Não | (a) |
| Q12 | Sobreposição e janelas perdidas | (a) pular janela com run ativa; recuperar só a última perdida; (b) enfileirar todas | (b) rajadas após indisponibilidade | Não | (a) |
| Q13 | Códigos de erro novos | (a) reutilizar `conflict` com campo opcional `reason` (`cancelled`, `budget_exhausted`, `step_limit`, `deadline`, `lease`, `revoked`); (b) novos `ErrorCode` | (a) aditivo opcional; (b) amplia união usada em `switch` exaustivo | Não | (a) |
| Q14 | Conteúdo no histórico | (a) só metadados; proposta guarda o resultado e a aprovação os argumentos; (b) transcrições opcionais em tabela com retenção | (b) dados privados no banco e risco de vazamento | Não | (a) |
| Q15 | Detecção de worker morto | (a) lease com `leaseMs` e `reapRuns` do host; (b) sem lease, só prazo da run e reentrega da fila | (b) run presa até o prazo | Não | (a) |
| Q16 | Reserva órfã | (a) liquidar pelo valor reservado; (b) liberar | (b) subestima gasto se o provedor cobrou | Não | (a) |
| Q17 | Efeito de `archiveAgent` em runs | (a) cancela `queued` e `awaiting_approval`; `running` termina na próxima escrita (`agent_archived`); (b) só impede novas runs | (b) agente problemático continua gastando | Não | (a) |
| Q18 | Entrega e ordem com a S4 | (a) S3 inteira num PR e numa minor (`0.5.0`), com `0004`; (b) S3a (catálogo, runs, orçamento, aprovação, propostas) e S3b (executor, agendas) em minors separadas, `0004` completa já na S3a; numa e noutra, releases na ordem das migrações ou renumeração antes da tag | (a) PR grande; (b) tabelas de agenda sem uso na primeira | Não | (a), com commits ordenados por critério; a versão final depende da ordem com a S4 |
| Q19 | Nomes de ações, limites e sentinela | Aprovar `agent.*`, `run.*`, `budget.*` e limites de R5 ou ajustar | Mudar depois quebra políticas | Não | Aprovar |
| Q20 | Item 1 da issue #6 | (a) aplicar o padrão aos novos executores e corrigir `runDuePublications` na S3; (b) só nos novos; corrigir publicações numa patch `0.4.1` com os demais itens | (a) mistura manutenção e escopo novo | Não | (b) |
| Q21 | Biblioteca Integrações (`/ia/agents`) | (a) não adotar na S3; portas próprias; (b) avaliar e adotar com teste de contrato | (b) Mongoose e Next no caminho | Não | (a) |
| Q22 | Fila | (a) puxada pelo host, sem fila na biblioteca (coerente com a Q16 da 003); (b) adapter pg-boss em subcaminho | (b) dependência e acoplamento | Não | (a) |
| Q23 | Concorrência de runs por agente | (a) `maxConcurrentRuns` conferido em `claimRun` sob trava do agente; (b) controle só na fila do host | (a) mais uma trava quente | Não | (b) nesta fatia |
| Q24 | Conexão com MCP externos | (a) host conecta e descreve as ferramentas pela porta; Scriptum guarda só IDs; (b) Scriptum guarda configuração de servidores e conecta no executor | (b) segredos e transporte na biblioteca | Não | (a) |
