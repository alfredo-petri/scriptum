# 004 — Agentes e skills (S3)

**Situação: proposta, aguardando aprovação** (revisão 2, após as governanças SA e SB sobre `29ae86e`). Nada aqui está implementado. Base: `main` em `6bcb3a8` (tag [v0.4.0](../CHANGELOG.md); specs [002](002-editorial-core.md) e [003](003-editorial-content.md) entregues). Aplicam-se a [constituição](../constitution.md), a [arquitetura](../aicontext/arquitetura.md), o [fluxo de desenvolvimento](../aicontext/desenvolvimento.md) e as decisões D-003 e Q01–Q23 da spec 003. Decisão já aprovada pelo mantenedor e tratada aqui como requisito: **o agente nunca publica**; ele gera propostas separadas da publicação, sujeitas à aprovação humana. Onde o texto depende de uma escolha em aberto, ele descreve a **recomendação** e cita a questão; nenhuma questão está decidida ([questões abertas](#questões-abertas)).

## Objetivo

Transformar a referência livre `agent` da 0.2 (`version`, `instructions`, `skills`, `model`, congelada na operação de tradução e nunca resolvida pela biblioteca) em um contexto de **Automação** com catálogo versionado de agentes e skills, execuções (runs) auditáveis e retomáveis, orçamento, autonomia limitada, aprovação humana, cancelamento, agendas e um executor opcional sobre o [AI SDK](https://ai-sdk.dev/docs). Tudo o que um agente produz no Scriptum é **proposta**: aceitar continua criando só um rascunho, e publicar continua sendo comando humano separado (D05).

Três propriedades são o centro do aceite e têm testes próprios: **proposta separada da publicação** (G01), **orçamento** (G02) e **revogação** (G03).

**Fora do escopo:** playground e UI de agentes; servidor HTTP ou MCP do host; fila embutida (Q22); agentes que criam posts novos, comentam ou moderam (S4 e depois); avaliação de qualidade; transcrições de prompt no banco do Scriptum (Q14); adoção da biblioteca [Integrações](https://github.com/nandobfer/integracoes/tree/v0.28.0) (Q21); itens 2–8 da [issue #6](https://github.com/alfredo-petri/scriptum/issues/6). O item 1 da issue vai para uma patch `0.4.1` (Q20) e orienta os novos executores.

## Dependências, coordenação e emendas

- **Depende de:** `0.4.0` (núcleo editorial, propostas, cursor de eventos, regra de travas, `runDuePublications` como modelo de chamada do host) e, se aprovada, da patch `0.4.1` sem migração (Q20).
- **Ordem com a S4 (combinada):** a S3 vem antes da S4. A S3 usa a **spec 004** e a **migração `0004_agents.sql`**; a S4 usa a spec 005 e a migração `0005`. Não há renumeração: a S4 faz rebase sobre a S3. Com a divisão recomendada (Q18), a S3b não tem migração própria.
- **Ordem de travas combinada com a S4:** política (compartilhada) → post → agente → agenda de agente → run → aprovação → orçamento (agente, depois organização) → proposta/operação → taxonomia → contribuidores → discussão → comentário → contador de eventos. Nenhum comando trava depois do primeiro evento. Os três passos entre taxonomia e contador pertencem à S4.
- **Superfícies compartilhadas com a S4:** união `PolicyAction`, catálogo de eventos, `createAuthoringTools`, `ProposalView`, `docs/reference.md`, `docs/INDEX.md`, `aicontext/INDEX.md` e a regra de travas.

### Lista de rebase para a S4

Itens que a S4 ajusta ao fazer rebase sobre a S3, sem mudar contratos desta spec:

1. **Créditos nas ferramentas de proposta:** `propose_revision` e `propose_translation` (e o aceite de propostas `revision`) passam a registrar os créditos de contribuidores definidos pela S4. A S3 já grava na proposta o delegante humano, o executor, `agentId` e `agentVersionId`, para que a S4 derive os créditos sem nova coluna de origem. Agente e versão aparecem como ferramenta, nunca como autor, salvo decisão da S4.
2. Encaixar as travas de contribuidores, discussão e comentário depois da taxonomia, como acima.
3. Acrescentar suas ações à união `PolicyAction`, seus eventos ao catálogo e suas ferramentas a `createAuthoringTools`, preservando as desta spec.
4. Migração `0005` depois da `0004`. Retenção e eliminação de dados pessoais da S4 se aplicam também a argumentos de aprovação e entradas de tarefa (Q34).

### Emendas a decisões aprovadas

Cada item só vale se a questão correspondente for aprovada como emenda:

| Decisão aprovada | Emenda | Questão |
| --- | --- | --- |
| Regra 5 da spec 002 (executores só leem a tarefa e concluem tradução) | Executores também reivindicam runs, reservam e liquidam etapas, chamam ferramentas de run e criam propostas `revision` | Q02, Q03 |
| Invariante 11 da spec 003 (leitura delegada só em `getTranslationJob`) | Leitura delegada também em `claimRun` e `read_task_variant`, limitada à tarefa | Q02 |
| D04 da spec 002 (geração inicial implícita; nova operação só por intenção explícita) | Operações de tradução criadas por run usam geração `run:<runId>/<toolCallId>` | Q04 |
| D06 da spec 002 (dependências fixadas) | `ai` como `peerDependency` opcional do subcaminho do executor | Q01 |
| Contrato de `ProposalView` (0.2–0.4) | União discriminada por `kind`; quebra de tipos declarada | Q05 |

## Linguagem e contexto (DDD)

Contexto **Automação**, separado do contexto **Editorial**. A automação só toca o editorial por leituras escopadas à tarefa e pela criação de propostas; nunca escreve revisões, publicações, agendamentos de publicação, taxonomia ou mídia.

| Termo | Definição | Agregado e consistência |
| --- | --- | --- |
| **Agent** | Identidade estável por organização (`key` única), nome, estado `active` ou `archived` e ponteiro para a versão corrente, escolhida por humano. | Raiz. Criar versão, ativar, arquivar e iniciar run serializam na linha do agente. |
| **AgentVersion** | Configuração imutável e numerada (1, 2, …) por agente: instruções, skills (versões fixas), capacidade de modelo, ferramentas permitidas com descrição congelada, autonomia, tipos de proposta permitidos e limites padrão. Número independente da versão do pacote (constituição 7). | Filha do agente; imutável por gatilho, como revisões. |
| **Skill / SkillVersion** | Instruções reutilizáveis (Markdown, tratado como texto) com as ferramentas que exigem. Versão imutável. **Skills não concedem acesso.** | Skill é raiz; versão imutável. |
| **Capacidade de modelo** | Nome estável do host (ex.: `translate.quality`) que o registro resolve em provedor, modelo, preço e teto de saída. Scriptum guarda nomes e IDs, nunca credenciais. | Porta do host (R3). |
| **Ferramenta** | ID, descrição, esquema de entrada e **efeito**: `read` (sem efeito e sem saída de dados), `propose` (cria proposta; só ferramentas do Scriptum) ou `external` (qualquer efeito, inclusive acesso à rede). | Ferramentas do Scriptum são fixas; as demais vêm da porta do host (R4). |
| **Run** | Execução de uma versão congelada sobre uma **tarefa** (tipo, post, idiomas, entrada), em nome de um humano delegante e vinculada, no primeiro `claimRun`, a uma delegação. Estados `queued`, `running`, `awaiting_approval`, depois `succeeded`, `failed` ou `cancelled` (finais), com `endReason` (R6). | Raiz da execução; toda mudança de estado trava a linha da run. |
| **Attempt** | Cada reivindicação da run por um worker, com `leaseToken` próprio. Reservas e chamadas pertencem a uma tentativa. | Filha da run. |
| **Step** | Registro append-only de uma chamada de modelo (reserva, uso, duração, motivo de término), numerado por run através das tentativas. Sem prompt nem resposta do modelo. | Filha da run; idempotente por índice. |
| **ToolCall** | Registro de uma chamada de ferramenta pedida pelo modelo (`toolCallId`, ferramenta, hash canônico dos argumentos, decisão, situação do resultado). | Filha da run; idempotente por `toolCallId`. |
| **Approval** | Pedido de decisão humana para **uma** chamada de ferramenta que a autonomia não libera. Estados `pending`, depois `approved`, `denied`, `expired` ou `cancelled`. Diferente da decisão sobre a proposta. | Filha da run. |
| **Budget** | Teto de custo por período (mês UTC) da organização e, opcionalmente, de um agente, em micro-unidades; linha por escopo e período e razão (ledger) de reservas e liquidações. | Linha de período travada em cada reserva e liquidação. |
| **AgentSchedule** | Intenção humana recorrente de iniciar runs de uma versão fixa sobre uma tarefa, executada depois sob reautorização do dono. | Raiz; um disparo por janela. |
| **Proposal** (reaproveitada) | Ganha `kind`: `translation` (existente) ou `revision` (novo conteúdo para uma variante do mesmo post), e origem `operation` ou `run`. Aceitar cria rascunho; nunca publica. | Mesmo agregado e regras de obsolescência da 0.2 (Q03, Q05). |

**Autonomia** é atributo da versão (Q06) e define quais efeitos uma run produz sem aprovação prévia por chamada. Nenhum nível inclui publicar, aprovar, submeter, aceitar, rejeitar, agendar ou retirar publicação, gerir taxonomia ou registrar mídia.

## Invariantes

1. Organização em toda chave, leitura, efeito e evento; ID de outra organização se comporta como desconhecido.
2. `AgentVersion` e `SkillVersion` são imutáveis. A run congela no início a versão, as skills, a capacidade resolvida (provedor, modelo, preço), as ferramentas descritas (com hash da descrição) e os limites. Ativar outra versão, ou mudar o registro ou o catálogo do host, não altera runs existentes; uma descrição de ferramenta alterada no host encerra a run (`tool_changed`, Q32).
3. **O agente nunca publica.** Nenhuma ferramenta, comando, skill ou nível de autonomia permite a um contexto de agente, com ou sem delegação, publicar, aprovar, submeter, aceitar ou rejeitar propostas, agendar ou retirar publicação, gerir taxonomia ou registrar mídia. Esses comandos continuam exigindo humano sem delegação (D05). **É proibido registrar as ferramentas de autoria do Scriptum (`createAuthoringTools`) como ferramentas de run**, diretamente ou por um servidor MCP que as exponha; o Scriptum recusa as que reconhece (R4) e o manual proíbe as demais.
4. **Proposta separada da publicação.** O único efeito editorial de uma run é uma proposta `pending` (ou `stale`), vinculada à run, à chamada, à versão do agente e às bases. Aceitar cria só rascunho; o publicado não muda até um humano aprovar e publicar.
5. Skills e instruções não concedem acesso. Uma chamada só executa se a ferramenta estiver na versão **e** a política autorizar, na execução, a interseção delegante ∩ executor ∩ delegação (regra 1 da spec 002).
6. **Revogação.** Cada escrita da automação trava a versão de política e a compara (D05); versão divergente → reavaliar até três vezes e, persistindo, `unavailable` sem efeito. A run termina `revoked` **somente** quando a reavaliação nega o delegante ou a delegação vinculada à run. Quem chama sem permissão (executor alheio, delegação diferente da vinculada) recebe `access_denied` sem efeito, e a run segue como estava. Códigos fixados por comando em [revogação](#revogação-por-comando).
7. **Orçamento (runs).** Nenhuma chamada de modelo **de uma run** começa sem reserva concedida para aquela tentativa. Reservas abertas mais liquidações do período nunca ultrapassam o teto por concessão de reserva; só o uso real acima do reservado pode ultrapassá-lo, fica registrado no período da reserva e encerra a run (`budget_exhausted`). Operações de tradução da 0.2 ficam fora desta garantia (Q09).
8. Estados finais de run e aprovação são imutáveis. Run final não aceita reserva, chamada, aprovação nem proposta; cancelamento e criação de proposta serializam na linha da run. Liquidar uma reserva já aberta continua possível conforme Q16.
9. Idempotência durável: `startRun` por intenção; etapa por `(run, índice)`; reserva por `(run, índice, attempt)`; chamada por `(run, toolCallId)`; no máximo uma proposta por chamada; um disparo por agenda e janela. Reentregas idênticas devolvem o efeito existente.
10. Fila, worker, skill, agenda e aprovações passadas não decidem autorização. Nenhuma transação fica aberta durante chamada de modelo ou de ferramenta externa.
11. Sem segredos, prompts, instruções, conteúdo, argumentos de ferramenta ou IDs de ator na telemetria e nos eventos. Credenciais e conexões (provedores, MCP) ficam no host. Códigos de falha são enumerados, nunca texto livre.
12. Leitura delegada só pelos comandos escopados à run e à tarefa (Q02); toda outra leitura com `delegationId` segue `access_denied`.
13. Argumentos de uma aprovação só são visíveis, e a aprovação só pode ser decidida, por quem lê todos os idiomas da tarefa (Q31).

## Requisitos

### R1. Catálogo versionado de agentes e skills

- `createSkill`, `createSkillVersion` (instruções até 64 KiB, `requiredTools`); `createAgent`, `createAgentVersion`, `activateAgentVersion`, `archiveAgent`; leituras `getAgent`, `listAgents`, `getAgentVersion`, `listSkills`, `getSkillVersion`.
- Uma nova versão parte de `expectedLatestNumber`, como `expectedRevisionId`: duas criações concorrentes sobre o mesmo número → uma vence, a outra `conflict`.
- `createAgentVersion` valida: skills existentes na organização; `requiredTools` de cada skill ⊆ `tools`; cada ferramenta descrita pelo Scriptum ou pela porta do host, com a classificação de efeito de R4; capacidade descrita pelo registro; limites ≤ tetos da organização; `outputs` ⊆ tipos suportados (Q03). Portas consultadas fora da transação; descrições e hashes gravados com a versão.
- Ativar não afeta runs existentes nem agendas (versão fixa, Q11).
- `archiveAgent` é O(1): marca o agente arquivado na transação do agente e cancela suas agendas. Runs `queued` e `awaiting_approval` são canceladas em lotes por `reapRuns`; runs `running` terminam na próxima escrita (`agent_archived`, Q17). Corridas: `archiveAgent` × `startRun`, × `activateAgentVersion` e × `claimRun` serializam na linha do agente (`claimRun` lê o agente com trava compartilhada antes de travar a run); só uma ordem vence, sem run nova de agente arquivado (Q36).

### R2. AI SDK

- O núcleo continua sem dependência de runtime de IA. O protocolo de execução (R6) é neutro de transporte e de SDK.
- Um executor opcional sobre o AI SDK 7 entra em `@alfredo-petri/scriptum/ai` (Q01): `generateText` com ferramentas; `stopWhen` com `isStepCount(maxSteps)`; `prepareStep` reserva a etapa e aplica `maxOutputTokens` concedido; `onStepEnd` liquida; `onStepError` liquida a etapa que falhou com o uso conhecido (ou pelo valor reservado, se desconhecido); `abortSignal` combina cancelamento, prazo e lease.
- Testes do executor usam `MockLanguageModelV4` de `ai/test`, sem provedor real nem rede. O `dist` do núcleo não importa `ai` (teste de imports).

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

O host registra capacidades por organização e resolve credenciais; o Scriptum grava capacidade, provedor, modelo e preço congelados na run e calcula o custo de cada etapa pelo uso informado e esse preço (Q08). Capacidade desconhecida → `invalid_input`; porta indisponível → `unavailable`.

### R4. Ferramentas, MCPs e exfiltração

- **Classificação normativa do efeito (Q32):** `read` significa **sem efeito e sem saída de dados** para fora do host; qualquer acesso à rede, inclusive leitura em serviço de terceiros, é `external`. Ferramentas de origem `mcp` são sempre `external`; o host não pode declará-las `read` (`invalid_input` em `createAgentVersion`).
- **Ferramentas do Scriptum** (só dentro de uma run, escopadas à tarefa): `read_task_variant` (`read`; revisão corrente e publicada dos idiomas da tarefa, Q02), `propose_revision` e `propose_translation` (`propose`; Q03, Q04). Não existe ferramenta de run para publicação, decisão, agenda, taxonomia ou mídia.
- **Ferramentas do host e de MCP:** `ToolRegistryPort.describe({ organizationId, toolId })` → `{ toolId, source: "host" | "mcp", server?, effect: "read" | "external", inputSchema, description } | null`, com IDs `host:<nome>` e `mcp:<servidor>/<ferramenta>`. O host conecta os servidores MCP (por exemplo com `@ai-sdk/mcp`) e executa as chamadas; o Scriptum guarda só IDs, descrições congeladas e decisões (Q24).
- **Proibição das ferramentas de autoria:** as definições de `createAuthoringTools` carregam uma marca interna; `createAgentVersion` e `createRunTools` recusam qualquer ferramenta com a marca, e `describe` com nome igual ao de uma ferramenta de autoria (`publish`, `accept_proposal`, …) → `invalid_input`. Testado em G01 e G10.
- **Descrições congeladas:** `claimRun` pede de novo a descrição de cada ferramenta do host e compara o hash; divergência encerra a run com `tool_changed` (defesa contra envenenamento de descrição).
- `callRunTool` valida argumentos pelo esquema congelado (até 16 KiB), reautoriza e decide: `executed` (ferramentas do Scriptum), `allowed` (`read` do host, ou liberada pela autonomia) ou `approval_required`. Uma decisão `allowed` para efeito `external` vale até `min(fim do lease, 60 s)` e traz `idempotencyKey = <runId>:<toolCallId>` (Q30).
- **Efeito externo é "pelo menos uma vez":** se o worker cair depois de executar e antes de `recordToolResult`, a nova tentativa pode repetir a chamada; o host deve usar `idempotencyKey`. Revogação confirmada depois de `allowed` não desfaz um efeito já disparado; ela impede novas decisões.
- As **definições MCP de autoria** (`createAuthoringTools`) ganham as operações desta spec para o host montar no seu servidor MCP (matriz em R9); as ferramentas do **modelo** dentro de uma run são outro conjunto (`createRunTools`, no executor).

### R5. Limites, prazo, orçamento e autonomia

- **Limites por run** (padrões configuráveis; a versão define padrões e `startRun` só pode reduzir): `maxSteps` 20 (teto 100), `maxOutputTokens` 8.000 por etapa (≤ teto do modelo), `maxCostMicros` 1.000.000, `maxToolCalls` 50, `maxAttempts` 5. Tamanhos: instruções 64 KiB, skills por versão 16, ferramentas por versão 32, argumentos 16 KiB, entrada da tarefa 16 KiB.
- **Prazo (Q25):** `timeoutMs` (padrão 600.000) conta só o **tempo ativo acumulado**, somado enquanto a run está `running` com lease; o tempo em `queued` e em `awaiting_approval` não conta. Um **teto global** `maxRunAgeMs` (padrão 14 dias, ≥ expiração de aprovação) conta desde `startRun` e inclui as esperas. Cada escrita confere os dois; exceder encerra com `deadline` ou `max_age`. O executor recebe o tempo ativo restante em `claimRun` e aborta por ele.
- **Orçamento (Q07):** teto mensal (mês UTC pelo `ClockPort`) da organização e, opcionalmente, por agente.
  - **Período:** a reserva grava o período do instante em que foi concedida; a liquidação pertence sempre a esse período, mesmo depois da virada do mês.
  - **Linha do período:** criada de forma idempotente sob trava (`INSERT … ON CONFLICT DO NOTHING` seguido de `SELECT … FOR UPDATE`, agente antes de organização), herdando o teto configurado; reservas concorrentes no primeiro instante de um período criam uma linha só.
  - **Reserva:** `reserveStep` concede `grantedMaxOutputTokens = min(maxOutputTokens, saída que cabe no restante da run, do agente e da organização depois do custo de entrada estimado)`; abaixo de 256 tokens → `budget_exhausted`. O executor passa esse valor como `maxOutputTokens` ao modelo (Q35), de modo que só a estimativa de entrada pode errar.
  - **Vínculo com a tentativa:** a reserva fica ligada a `leaseToken` e `attempt`. Liquidar com outra tentativa → `conflict` (`lease`); repetir a mesma liquidação devolve a existente; liquidar uma reserva já liquidada de outra forma (cancelamento, `reapRuns`, outro payload) → `conflict` (`settled`).
  - **Liquidação:** grava o uso real e o custo calculado, devolve a diferença ao período da reserva; uso acima do reservado é gravado por inteiro e encerra a run. Baixar o teto vale a partir da próxima reserva. Reserva órfã de lease vencido é liquidada pelo valor reservado (Q16).
- **Autonomia (Q06):** `supervised` — toda chamada `propose` ou `external` exige aprovação; `propose` (padrão) — propostas sem aprovação prévia, `external` sempre com aprovação. Leituras `read` nunca exigem aprovação.

### R6. Execução, retomada e histórico

1. Humano chama `startRun`, idempotente por `intentId`. O payload é comparado como enviado: `agentVersionId` omitido é diferente de explícito, e a repetição com versão omitida devolve a run existente com a versão congelada na primeira vez, mesmo que a corrente tenha mudado (Q40). A run nasce `queued`; o host enfileira o `runId`.
2. O worker, como agente com delegação, chama `claimRun({ runId, leaseMs })`. Na primeira vez a delegação fica vinculada à run. Recebe: tarefa, versão congelada, skills, ferramentas, limites, `leaseToken`, `attempt`, tempo ativo restante e o **progresso**: próximo índice de etapa, uso e custo acumulados, propostas criadas, e cada chamada de ferramenta com sua situação (`executed`, `allowed` sem resultado, `approved` não consumida, `denied`, `expired`, `cancelled`). Duas reivindicações concorrentes: uma vence; lease ativo → `conflict` (`lease`).
3. Por chamada de modelo: `reserveStep` → chamada fora do Scriptum → `settleStep`. Por chamada de ferramenta: `callRunTool`; ferramentas externas liberadas são executadas pelo worker, que informa `recordToolResult` com situação enumerada e tamanho, nunca o conteúdo. Cada escrita do worker renova o lease por `leaseMs`; `renewLease` cobre ferramentas externas demoradas (Q15).
4. **Chamadas em paralelo (Q27):** o modelo pode pedir várias chamadas numa etapa; cada uma passa por `callRunTool` com seu `toolCallId`. As liberadas seguem; as que exigem aprovação criam uma aprovação cada. Ao final da etapa, se houver aprovação pendente, a run vai a `awaiting_approval` e o lease termina; ela volta a `queued` quando nenhuma aprovação da run estiver pendente.
5. **Aprovação decidida ou expirada (Q26):** aprovada → a chamada fica `approved` e é executada **uma** vez, com os mesmos argumentos (hash canônico), na próxima tentativa, antes de qualquer nova chamada de modelo. Negada ou expirada → o resultado entregue ao modelo é a negação com o motivo. Em ambos os casos a run volta a `queued` e o host reenfileira (evento `approval.decided` ou `approval.expired`).
6. **Estado da conversa e retomada (Q14):** recomendação — porta opcional do host no executor, `RunMemoryPort.load/save({ organizationId, runId, stepIndex })`, que guarda as mensagens fora do Scriptum depois de cada etapa liquidada. Sem a porta, ou sem a entrada da última etapa, o executor faz **reinício controlado**: recomeça a conversa a partir da tarefa e do progresso de `claimRun` (propostas já criadas, resultados de chamadas executadas e aprovadas, negações), sem repetir efeitos já registrados. Em ambos os casos, índices de etapa continuam, o orçamento não é contado de novo e uma chamada nova do modelo (novo `toolCallId`) é uma nova decisão.
7. `finishRun({ outcome: "succeeded" | "failed", code? })` encerra; `code` é enumerado (`model_error`, `tool_error`, `invalid_output`, `worker_error`).
8. **`endReason` (lista completa):** `completed` (`succeeded`); `worker_failed` (com `code`); `cancelled`; `revoked`; `agent_archived`; `budget_exhausted`; `step_limit`; `tool_call_limit`; `deadline`; `max_age`; `attempts_exhausted`; `tool_changed`. Só `completed` acompanha `succeeded`; `cancelled` acompanha o estado `cancelled`; os demais, `failed`. `stale` é estado de proposta, nunca de run: uma proposta que fica obsoleta não muda a run.
9. **Histórico:** `getRun` e `listRuns` mostram estado, `endReason`, versão, capacidade congelada, tentativas, etapas, uso e custo, chamadas, aprovações (argumentos conforme Q31) e propostas. Nada é apagado nesta fatia (Q34).

### Revogação por comando

Reavaliação sempre fora da transação, conferida sob a versão travada (D05). "Run negada" = a reavaliação nega o delegante ou a delegação vinculada. "Chamador negado" = nega o executor, ou o contexto apresenta outra delegação ou nenhuma.

| Comando | Chamador negado | Run negada | Versão divergente após 3 tentativas |
| --- | --- | --- | --- |
| `claimRun`, `reserveStep`, `callRunTool`, `renewLease` | `access_denied`, sem efeito | `access_denied` com `reason: "revoked"`; na mesma transação a run termina `failed`/`revoked`, aprovações pendentes são canceladas, evento `run.failed` | `unavailable`, sem efeito |
| `settleStep`, `recordToolResult` | `access_denied`, sem efeito | `ok`: o uso ou resultado é gravado (a chamada já ocorreu) e a run termina `revoked`; a resposta traz `run.endReason` | `unavailable`, sem efeito |
| `finishRun` | `access_denied`, sem efeito | `access_denied` com `reason: "revoked"`; a run termina `revoked`, não `succeeded` | `unavailable`, sem efeito |
| `decideApproval` (humano) | `access_denied`, sem efeito | a decisão é gravada; a próxima reivindicação nega a run, e a chamada aprovada nunca executa | `unavailable`, sem efeito |
| `runDueAgentSchedules` (dono) | — | disparo `failed` (`revoked`), sem run; agenda suspensa (Q33) | item `unavailable`, sem efeito |

Uma revogação sem relação com a run (outro ator, outro idioma) avança a versão; a reavaliação autoriza de novo e a run segue.

### R7. Cancelamento e aprovação

- `cancelRun` (humano, `run.cancel`) leva qualquer estado não final a `cancelled` e cancela aprovações pendentes. Reservas abertas seguem a Q16 (recomendado: a tentativa ativa pode liquidar com o uso real até o fim do lease; depois, `reapRuns` liquida pelo valor reservado). O worker descobre na próxima chamada (`conflict`, `reason: "cancelled"`) e aborta o modelo pelo `AbortSignal`; o executor também observa `run.cancelled` se o host repassar eventos. Proposta só nasce com a run `running`, sob a trava da run.
- `decideApproval` (humano sem delegação, `run.approve` + Q31) aprova ou nega uma aprovação `pending` de run não final. A aprovação mostra a ferramenta, a origem, o servidor, o **efeito declarado** e a descrição congelados, e os argumentos. A mesma pessoa pode ser delegante e aprovadora se a política autorizar cada ação (D05). Expira em 7 dias (configurável, ≤ `maxRunAgeMs`) por `reapRuns`.

### R8. Agendas

- `createAgentSchedule` (humano, `agent.schedule` + as ações de `startRun`), `cancelAgentSchedule`, `resumeAgentSchedule`, `listAgentSchedules`. Recorrência por intervalo (Q10); versão fixa (Q11).
- `runDueAgentSchedules({ limit })`: chamada confiável do host, como `runDuePublications`; uma transação por agenda, ordem de travas combinada, `FOR UPDATE SKIP LOCKED`, reautorização do dono fora da transação e conferida sob a versão travada. Cada janela gera no máximo uma run (`(schedule, slot)`); run anterior ativa pula a janela; só a última janela perdida é recuperada (Q12). Dono revogado → disparo `failed` e agenda `suspended` até `resumeAgentSchedule` humano (Q33). Agente arquivado → agenda cancelada.
- `runDueAgentSchedules` e `reapRuns` seguem o item 1 da issue #6 desde o início: lotes limitados, uma transação por item, telemetria por item (resultado e duração, `internal_error` separado de falha transitória) e rotação, para que um item sempre falho não prenda o lote.

### R9. Paridade e ferramentas MCP de autoria

Toda operação com contexto entra nas duas entradas de aplicação e na matriz de paridade (A07/C06/C12 estendidos), com prova de mutação. Fora da matriz, como chamadas confiáveis do host: `runDueAgentSchedules` e `reapRuns`. O MCP documental segue somente leitura e serve 100% do manual.

| Grupo | Comandos | Ferramenta de autoria (`createAuthoringTools`) | Anotações |
| --- | --- | --- | --- |
| Catálogo | `create*`, `activateAgentVersion`, leituras | sim | escrita; leituras `readOnlyHint` |
| Catálogo destrutivo | `archiveAgent` | sim | `destructiveHint`; o manual exige confirmação humana no host (Q38) |
| Orçamento | `setBudget`, `getBudget` | sim | `setBudget` com `destructiveHint` (baixar o teto interrompe runs) |
| Runs (humano) | `startRun`, `getRun`, `listRuns`, `cancelRun`, `decideApproval` | sim | `cancelRun` com `destructiveHint` |
| Worker (delegado) | `claimRun`, `renewLease`, `reserveStep`, `settleStep`, `callRunTool`, `recordToolResult`, `finishRun` | sim, como `get_translation_job` e `complete_translation` hoje (Q39) | idempotentes; recusados a contexto sem delegação |
| Agendas | `createAgentSchedule`, `cancelAgentSchedule`, `resumeAgentSchedule`, `listAgentSchedules` | sim | — |
| Ferramentas do modelo | `read_task_variant`, `propose_revision`, `propose_translation` | **não**: só em `createRunTools`, dentro de uma run | — |

## Contratos de aplicação

Mesmas regras da spec 002: contexto confiável separado do payload, validação no servidor, `Result` com os códigos existentes e `reason` opcional (Q13), sem HTTP; ordem contexto → entrada → humano/delegação → política → busca e estado, documentada por comando (P02 e item 5 da issue #6). Comandos que resolvem run, aprovação ou agenda antes da política seguem a regra de IDs da Q03 da spec 003.

**Novas ações de política (Q19):** `agent.read`, `agent.manage`, `agent.run`, `agent.schedule`, `run.read`, `run.cancel`, `run.approve`, `run.execute`, `revision.propose`, `budget.read`, `budget.manage`. Catálogo e orçamento usam o idioma sentinela `*`; ações sobre runs usam os idiomas da tarefa. `AuthorizationRequest` ganha `agentId`, `agentVersionId` e `runId` opcionais, para o host escopar delegações por agente (Q29). **Nota para políticas permissivas:** `() => true` concede todas; o quickstart e as notas de release mandam listar ações.

**Ações por tarefa:**

| Tarefa | `startRun` (delegante) | Execução (delegante ∩ executor ∩ delegação), em `claimRun` e nas ferramentas |
| --- | --- | --- |
| `revision` (post, idioma alvo, idiomas de leitura) | `agent.run` e `revision.edit` no alvo; `revision.read` em cada idioma da tarefa | `run.execute` e `revision.propose` no alvo; `revision.read` em cada idioma lido; `publication.read` quando `read_task_variant` devolve o publicado |
| `translation` (post, origem, alvo) | `agent.run` e `translation.request` no alvo; `source.read` na origem | `run.execute` e `translation.complete` no alvo; `source.read` na origem; `revision.read` no alvo se ler o destino |

| Comando | Ator | Política (idioma) | Entrada principal | Efeito | Erros |
| --- | --- | --- | --- | --- | --- |
| `createSkill` | humano | `agent.manage` (`*`) | `key`, `name` | Skill; `skill.created` | `invalid_input`, `access_denied`, `conflict` |
| `createSkillVersion` | humano | `agent.manage` (`*`) | `skillId`, `expectedLatestNumber`, `instructions`, `requiredTools` | Versão imutável `n+1` | `invalid_input`, `access_denied`, `not_found`, `conflict` |
| `createAgent` | humano | `agent.manage` (`*`) | `key`, `name`, `description?` | Agente sem versão corrente | `invalid_input`, `access_denied`, `conflict` |
| `createAgentVersion` | humano | `agent.manage` (`*`) | `agentId`, `expectedLatestNumber`, `instructions`, `skillVersionIds`, `model.capability`, `tools`, `autonomy`, `outputs`, `limits?` | Versão imutável; não ativa | `invalid_input` (skill exige ferramenta ausente; ferramenta desconhecida, de autoria ou MCP declarada `read`; capacidade; limites), `access_denied`, `not_found`, `conflict`, `unavailable` |
| `activateAgentVersion` | humano | `agent.manage` (`*`) | `agentId`, `agentVersionId`, `expectedCurrentVersionId` | Troca o ponteiro | `access_denied`, `not_found`, `conflict` |
| `archiveAgent` | humano (confirmação no host) | `agent.manage` (`*`) | `agentId`, `expectedCurrentVersionId` | Arquiva; agendas canceladas; runs pela Q17 | `access_denied`, `not_found`, `conflict` |
| `getAgent`, `listAgents`, `getAgentVersion`, `listSkills`, `getSkillVersion` | humano | `agent.read` (`*`) | IDs, cursor | Leitura do catálogo | `access_denied`, `not_found` |
| `setBudget` | humano | `budget.manage` (`*`) | `agentId?`, `limitMicros` ou `null`, `expectedLimitMicros` | Teto do período corrente e seguintes | `invalid_input`, `access_denied`, `conflict` |
| `getBudget` | humano | `budget.read` (`*`) | `agentId?`, `period?` | Teto, liquidado, reservado | `access_denied`, `not_found` |
| `startRun` | humano | tabela de ações por tarefa | `agentId`, `agentVersionId?`, `intentId`, `task`, `limits?` | Run `queued`, tudo congelado; `run.queued` | `invalid_input`, `access_denied`, `not_found`, `conflict` (arquivado, sem versão, tipo fora de `outputs`), `key_conflict`, `unavailable` |
| `getRun`, `listRuns` | humano | `run.read` (alvo) | `runId` / filtros e cursor | Histórico (R6.9); `listRuns` omite idiomas negados | `access_denied`, `not_found` |
| `cancelRun` | humano | `run.cancel` (alvo) | `runId` | `cancelled`; aprovações canceladas | `access_denied`, `not_found`, `conflict` (já final) |
| `decideApproval` | humano sem delegação | `run.approve` (alvo) + `revision.read` em todos os idiomas da tarefa (Q31) | `approvalId`, `decision` | `approved`/`denied` | `access_denied`, `not_found`, `conflict` (não pendente, run final) |
| `claimRun` | agente com delegação | execução da tarefa | `runId`, `leaseMs` | Lease, `attempt`, configuração, progresso; `running` | `access_denied`, `not_found`, `conflict` (`lease`, final, aguardando aprovação, `tool_changed`), `unavailable` |
| `renewLease` | agente com delegação | `run.execute` | `runId`, `leaseToken` | Estende o lease | `conflict` (`lease`, `cancelled`, final), `access_denied` |
| `reserveStep` | agente com delegação | `run.execute` | `runId`, `leaseToken`, `stepIndex`, `estimatedInputTokens` | Reserva; `grantedMaxOutputTokens` | `conflict` (`reason`: `cancelled`, `budget_exhausted`, `step_limit`, `deadline`, `max_age`, `lease`), `access_denied`, `invalid_input`, `unavailable` |
| `settleStep` | agente com delegação | `run.execute` | `runId`, `leaseToken`, `stepIndex`, `usage`, `durationMs`, `finishReason` | Liquida no período da reserva; pode encerrar a run | `conflict` (`lease`, `settled`), `access_denied`, `invalid_input` |
| `callRunTool` | agente com delegação | `run.execute` + ação da ferramenta (tabela por tarefa) | `runId`, `leaseToken`, `stepIndex`, `toolCallId`, `tool`, `args` | `executed` (resultado ou `proposalId`), `allowed` (`validUntil`, `idempotencyKey`) ou `approval_required` (`approvalId`) | `invalid_input`, `access_denied`, `conflict` (`tool_call_limit`, `cancelled`, `lease`), `stale` |
| `recordToolResult` | agente com delegação | `run.execute` | `runId`, `leaseToken`, `toolCallId`, `status` (`ok`, `error`, `timeout`), `bytes` | Registra o resultado externo, sem conteúdo | `conflict`, `access_denied` |
| `finishRun` | agente com delegação | `run.execute` | `runId`, `leaseToken`, `outcome`, `code?` | Estado final e evento | `conflict`, `access_denied` |
| `createAgentSchedule` | humano | `agent.schedule` (alvo) + ações de `startRun` | `agentId`, `agentVersionId`, `task`, `intervalMinutes`, `startAt`, `limits?` | Agenda ativa | `invalid_input`, `access_denied`, `not_found`, `conflict` |
| `cancelAgentSchedule`, `resumeAgentSchedule`, `listAgentSchedules` | humano | `agent.schedule` / `agent.read` | `scheduleId` / cursor | Cancela / reativa suspensa / lista | `access_denied`, `not_found`, `conflict` |
| `acceptProposal`, `rejectProposal`, `getProposal` (existentes) | humano | como hoje; `revision`: `proposal.decide` + `revision.edit` (alvo) | `proposalId` | Rascunho / rejeição / leitura com `kind` | como hoje |
| `runDueAgentSchedules` | host (sem contexto) | reautoriza o dono | `limit` | Runs criadas; `skipped`, `failed`, `unavailable` | — |
| `reapRuns` | host (sem contexto) | — | `limit` | Leases vencidos → `queued` ou `attempts_exhausted`; prazos; aprovações expiradas; reservas órfãs; cancelamentos de agente arquivado | — |

### Propostas: tipo e `ProposalView` (Q05)

Recomendação: evoluir `scriptum_proposals` e trocar `ProposalView` por uma **união discriminada**. É **quebra de tipos** para quem lê `sourceLanguage`, `sourceRevisionId` ou `operationId` sem estreitar por `kind`; em tempo de execução, propostas existentes continuam com os mesmos campos.

```ts
interface ProposalViewBase { proposalId: string; kind: "translation" | "revision"; postId: string; targetLanguage: string; targetBaseRevisionId: string | null; agentVersion: string; runId: string | null; state: ProposalState; result: Content; usage: TranslationUsage | null /* … decisão, mídia */ }
interface TranslationProposalView extends ProposalViewBase { kind: "translation"; operationId: string; sourceLanguage: string; sourceRevisionId: string }
interface RevisionProposalView extends ProposalViewBase { kind: "revision"; runId: string; toolCallId: string }
type ProposalView = TranslationProposalView | RevisionProposalView
```

- **Nota de migração:** estreitar por `kind === "translation"` antes de ler a origem; `switch` exaustivo sobre `kind`. Eventos `proposal.*` ganham `kind`.
- **Teste de tipos:** arquivo compilado por `pnpm type-check` com `@ts-expect-error` em leitura de `sourceLanguage` sem estreitamento e estreitamento correto compilando.
- **Opção (b) reavaliada:** tabela e visão próprias (`scriptum_run_proposals`, `getRunProposal`, aceite próprio) não quebram `ProposalView`, mas duplicam aceite, rejeição, obsolescência, regras de mídia e taxonomia e o evento único por proposta — exatamente o que a 0.2 consolidou e a S4 precisará creditar. A quebra é só de tipos e cabe numa minor `0.x` com nota; por isso a recomendação continua (a).

## Eventos

Novos tipos no cursor de `listEvents`, só com IDs de recursos, números, estados e códigos enumerados — **nunca IDs de ator**: `skill.created`, `skill.version_created`, `agent.created`, `agent.version_created`, `agent.version_activated`, `agent.archived`, `budget.updated`, `budget.exhausted`, `run.queued`, `run.started` (`attempt`), `run.awaiting_approval`, `run.succeeded`, `run.failed` (`endReason`), `run.cancelled`, `approval.requested` (ferramenta e efeito, sem argumentos), `approval.decided`, `approval.expired`, `agent_schedule.created`, `agent_schedule.cancelled`, `agent_schedule.suspended`, `agent_schedule.resumed`, `agent_schedule.triggered` (`runId`), `agent_schedule.failed`. `proposal.created` ganha `kind` e `runId` (nulo nas operações legadas). Reservas, liquidações e etapas não emitem eventos (exceto `budget.exhausted`), para não ampliar a serialização do contador por organização (P16).

## Migração `0004_agents.sql`

Aditiva, transacional, sem reescrever dados; inclui as tabelas de agenda usadas só pela S3b, para que a S3b não precise de migração (Q18).

- **Novas tabelas** (organização em toda PK, FK composta e índice): `scriptum_skills`, `scriptum_skill_versions`, `scriptum_agents`, `scriptum_agent_versions`, `scriptum_agent_version_skills`, `scriptum_budget_periods` (escopo, período, teto, liquidado, reservado; única `(organization_id, scope, period)`), `scriptum_budget_ledger`, `scriptum_runs` (chave de intenção única, versão, capacidade e limites congelados, delegante, delegação vinculada, estado, `end_reason`, tempo ativo acumulado, `active_since`, lease, `attempt`), `scriptum_run_steps` (única `(run, step_index)`), `scriptum_run_tool_calls` (única `(run, tool_call_id)`), `scriptum_approvals`, `scriptum_agent_schedules`, `scriptum_agent_schedule_triggers` (única `(schedule, slot)`).
- **Imutabilidade por gatilho** em versões de agente e skill, vínculos versão → skill, etapas liquidadas e ledger; CHECKs de estado, de `end_reason` e de códigos enumerados.
- **`scriptum_proposals`** (Q05): `kind text NOT NULL DEFAULT 'translation'`, `run_id uuid`, `tool_call_id text`, FK composta e única parcial `(organization_id, run_id, tool_call_id)`; `operation_id` e colunas de origem anuláveis com CHECK por tipo (`translation` exige origem e operação; `revision` exige `run_id` e `tool_call_id`). Linhas existentes ficam `translation`, inalteradas.
- **Atualização 0.4 → 0.5 (Q37):** writers 0.4 podem seguir gravando; a migração roda com `lock_timeout` curto documentado (`SET lock_timeout` na sessão do deploy) e pode ser repetida; uma escrita 0.4 que falhar por trava passa ao repetir. **Não iniciar runs até a frota inteira estar na 0.5**, porque uma instância 0.4 não sabe ler nem decidir propostas `revision`: `createScriptum` recusa comandos de automação até o host passar `agents: { enabled: true }`, e o manual manda ligá-lo só depois do rollout. Instâncias 0.4 que migram ao iniciar são recusadas depois da `0004`, como na 0.4.0.
- Paridade Drizzle × banco (H08/P06) cobre tudo. Teste de atualização: aplicar até `0003`, semear como uma instalação 0.4.0, migrar, ler e decidir propostas antigas pela API nova; migração concorrente com escritas 0.4.0 não deixa esquema parcial, e a escrita que falhar passa ao repetir.

## Aceite

Todos contra PostgreSQL real (16 e 18 na CI), conexões independentes e barreiras determinísticas, sem temporizações; relógio injetado; efeitos verificados no banco; modelos simulados, sem rede. Fatia conforme Q18 (recomendado: S3a = G01–G08 e G11–G14; S3b = G09 e G10).

| ID | Evidência |
| --- | --- |
| G01 | **Primeiro teste — proposta separada da publicação.** Montagem só com comandos da 0.4: post `en` publicado em `P1`. A primeira asserção é `expect(scriptum).toHaveProperty("startRun")`, para que o vermelho seja de asserção, não `TypeError`. Depois: o humano cria agente e versão `propose` com `outputs: ["revision"]` e inicia a run; o worker reivindica, reserva, liquida e chama `propose_revision` → uma proposta `pending`, `kind: "revision"`, com `runId`, versão e base. `getPublished` e `listPublished` ainda devolvem `P1`; `listEvents` não tem `publication.*`. O contexto do agente, com e sem delegação, recebe `access_denied` sem efeito em `publish`, `approve`, `submitForReview`, `acceptProposal`, `rejectProposal`, `schedulePublication`, `unpublish`, `createTerm` e `registerMedia`. `callRunTool` com `publish` ou ferramenta fora da versão → `invalid_input`. `createAgentVersion` com uma ferramenta marcada de `createAuthoringTools` ou com nome de ferramenta de autoria → `invalid_input`. O humano aceita → só rascunho; publicar antes de aprovar → `conflict`. |
| G02 | **Orçamento.** (1) Duas runs concorrentes cujas reservas só cabem uma: uma recebe a reserva, a outra termina `budget_exhausted` sem chamar o modelo (contador do modelo simulado = 0). (2) Primeiras reservas concorrentes de um período novo, sem linha ainda: uma linha criada, as duas reservas corretas. (3) Reserva no fim do mês M, liquidação depois da virada para M+1 pelo relógio injetado: a liquidação cai em M, M+1 não é afetado. (4) Uso real acima do reservado é gravado, encerra a run e emite `budget.exhausted` uma vez. (5) `grantedMaxOutputTokens` diminui conforme o restante e abaixo de 256 encerra. (6) Liquidação com outra tentativa → `conflict` (`lease`); liquidação de reserva já liquidada → `conflict` (`settled`); repetição idêntica devolve a existente. (7) Tetos de agente e de organização juntos; baixar o teto vale na próxima reserva. (8) Reserva órfã de lease vencido liquidada pelo valor reservado. Soma do ledger = liquidado + reservado, por período. |
| G03 | **Revogação.** (1) Revogar o delegante ou a delegação vinculada (com `advancePolicyVersion`) entre etapas: a próxima escrita devolve o código da [tabela](#revogação-por-comando) e a run termina `revoked`. (2) Revogação concorrente com `callRunTool`/`propose_revision`, nos dois ordenamentos: confirmada antes → nenhuma proposta; escrita com a versão travada termina antes e a revogação espera (como A06). (3) **Revogação sem relação com a run** (outro ator, outro idioma) avança a versão: a run reavalia e segue, sem `revoked`. (4) **Executor alheio sem permissão**, ou contexto com outra delegação, chama `claimRun`, `reserveStep` e `callRunTool`: `access_denied`, run inalterada, e o executor legítimo continua. (5) Aprovação decidida depois da revogação não executa. (6) `settleStep` depois da revogação grava o uso e encerra. (7) Versão que muda sem parar durante a escrita → `unavailable` sem efeito. (8) Dono de agenda revogado → disparo `failed`, agenda suspensa (na S3b, no G09). |
| G04 | Catálogo: versões imutáveis no banco; criação concorrente da mesma versão → um `conflict`; skill que exige ferramenta ausente → `invalid_input`; skill cujas instruções "concedem" publicação não muda nada; ativar outra versão não altera runs `queued` ou `running`; corridas `archiveAgent` × `startRun`, × `activateAgentVersion` e × `claimRun` nos dois ordenamentos, sem run nova de agente arquivado; ferramenta MCP declarada `read` → `invalid_input`; descrição de ferramenta alterada no host → `claimRun` encerra com `tool_changed`. |
| G05 | Idempotência, reentrega e lease: `startRun` equivalente por UI e MCP converge (propriedades reordenadas); mesma intenção com payload diferente → `key_conflict`; versão omitida repetida depois de ativar outra devolve a run original; `reserveStep`, `settleStep`, `callRunTool` repetidos devolvem o existente; uma proposta por `toolCallId`; dois workers reivindicando → um lease; `renewLease` e escritas estendem o lease; lease vencido, `reapRuns` e nova reivindicação com `attempt` 2; `maxAttempts` → `attempts_exhausted`; falha injetada entre proposta e evento não persiste nenhum dos dois. |
| G06 | Cancelamento: em `queued`, `running` e `awaiting_approval`; cancelamento × criação de proposta nos dois ordenamentos (só uma vence); cancelar run final → `conflict`; reserva aberta liquidada pela tentativa com uso real antes do fim do lease, ou pelo valor reservado por `reapRuns` depois (Q16). |
| G07 | Aprovação: ferramenta `external` → `awaiting_approval` com efeito declarado, descrição e argumentos; **relógio avança além de `timeoutMs` durante a espera e a run aprovada continua** (tempo ativo não contou); aprovar libera uma execução com os mesmos argumentos; argumentos diferentes exigem nova aprovação; negar e expirar entregam a negação e reenfileiram; duas chamadas em paralelo numa etapa, uma liberada e uma pendente: a run só volta a `queued` quando nenhuma estiver pendente; executor não decide (`access_denied`); aprovação de outra organização → `not_found`. Nível `supervised`: a proposta só nasce depois de aprovação. |
| G08 | Limites: `maxSteps`, `maxToolCalls`, `maxOutputTokens`, tempo ativo (`deadline`), teto global (`max_age`, com o relógio além de `maxRunAgeMs` durante uma aprovação pendente), tamanhos de instruções, argumentos e entrada; exceder encerra ou recusa sem efeito extra; `startRun` não amplia limites da versão. |
| G09 | (S3b) Agendas: duas instâncias de `runDueAgentSchedules` em paralelo → uma run por janela; sobreposição pula; só a última janela perdida é recuperada; cancelamento concorrente com disparo; dono revogado suspende; `resumeAgentSchedule`; agenda nunca publica; item sempre falho não prende o lote e aparece na telemetria. |
| G10 | (S3b) Executor AI SDK: `MockLanguageModelV4` com chamadas de ferramenta (inclusive paralelas); ferramentas do Scriptum roteadas por `callRunTool`; ferramenta MCP simulada pela porta passa por aprovação; para em `maxSteps`; reserva em `prepareStep` e aplica `grantedMaxOutputTokens`; liquida em `onStepEnd` e em `onStepError`; aborta por cancelamento e prazo. **Retomada em outra instância:** a instância A executa etapas e pede uma chamada que exige aprovação; o humano aprova; a instância B, com modelo simulado **não determinístico** (respostas diferentes das de A), reivindica (`attempt` 2), executa a chamada aprovada exatamente uma vez com os argumentos aprovados, continua os índices de etapa, não recontabiliza orçamento nem duplica propostas — com `RunMemoryPort` e sem ela (reinício controlado). `createRunTools` recusa ferramenta de autoria. Telemetria sem prompt. |
| G11 | Histórico e privacidade: `getRun`/`listRuns` com tentativas, etapas, uso, custo, chamadas, aprovações e propostas; `listRuns` omite idiomas negados. **Isolamento por idioma nas aprovações:** em tarefa de tradução `en → pt-BR`, humano com `run.read` e `run.approve` em `pt-BR` mas sem `revision.read` em `en` vê a aprovação sem argumentos (`arguments: null`, `hidden: true`) e recebe `access_denied` em `decideApproval`; com leitura nos dois idiomas, vê e decide. **Colunas permitidas:** conteúdo só em `scriptum_agent_versions.instructions`, `scriptum_skill_versions.instructions`, `scriptum_runs.task_input`, `scriptum_approvals.arguments` e `scriptum_proposals.result`; a varredura das demais tabelas novas, dos eventos e da telemetria não encontra texto de prompt, resposta do modelo, argumento, segredo do registro nem ID de ator. |
| G12 | Traduções por run (Q04) coexistem com a 0.2: `requestTranslation`/`completeTranslation` inalterados; proposta de tradução por run obedece às regras de `stale` e `outdated`; aceitar exige as mesmas ações. Teste de tipos de `ProposalView` (Q05). |
| G13 | Isolamento e paridade: duas organizações com a mesma `key` de agente e skill; IDs cruzados em todos os comandos → `not_found`; matriz de R9 nas duas entradas, com prova de mutação; MCP documental sem escrita. |
| G14 | Migração `0004` a partir da 0.4.0 com dados e concorrente com escritas, com `lock_timeout`; automação recusada sem `agents.enabled`; CI, `check:dist`, leitura integral do manual via MCP; `check:consumer` com o quickstart contra banco vazio **sem `ai` instalado** (núcleo e `/postgres` importam) e **com `ai`** (exemplo do executor, na S3b); teste que o `dist` do núcleo não importa `ai`. |

## Plano técnico, TDD e tarefas

1. **Aprovação:** responder Q01–Q40; fixar versões exatas de qualquer dependência aprovada antes da instalação.
2. **S3a:** G01 primeiro, com o vermelho pela asserção descrita; depois G03 e G02; depois G04–G08 e G11–G14, um por vez: vermelho pelo motivo certo → menor implementação → refatoração. Dublês só nas fronteiras externas (modelo, registro, ferramentas do host); nunca para provar isolamento, unicidade, travas ou transações.
3. **S3b:** G09 e G10 na mesma disciplina, sem migração.
4. **Arquitetura:** domínio da automação em `src/core/agents/` sobre as mesmas portas; um só caminho de criação e decisão de propostas em `service.ts`, inclusive obsolescência. Portas novas em `types.ts`; primitivas em `StoreTransaction`; SQL só no adapter. Portas externas e chamadas de modelo fora de transação; ordem de travas combinada, com teste de impasse.
5. **Executor:** `src/ai`, conforme Q01, sem acoplar o núcleo ao AI SDK; `createRunTools` separado de `createAuthoringTools`.
6. **Telemetria:** um evento por comando e por etapa (resultado, duração, uso, `provider` e `modelId`, versão do pacote), sem conteúdo nem IDs de ator.
7. **CI:** jobs existentes; teste de atualização a partir de 0.4.0; migração concorrente; `check:consumer` com e sem `ai`.
8. **Manual em inglês:** reescrever `docs/agents.md` (catálogo, runs, protocolo do worker, retomada, executor, orçamento, autonomia, aprovação, cancelamento, agendas, proibição das ferramentas de autoria, idempotência externa) **preservando o fluxo de tradução da 0.2** (operações, reentrega, regeneração, delegação e limites), que continua suportado; atualizar `INDEX`, `reference` (comandos, portas, ações, `reason`, limites, eventos, ordem de erros, `ProposalView`), `operations` (migração `0004`, `lock_timeout`, `agents.enabled`, `runDueAgentSchedules`, `reapRuns`, contenção de orçamento), `quickstart` (lista de ações), `releases` (quebra de `ProposalView`, rollout), `mcp` e a skill. 100% servido pelo leitor MCP na mesma versão.
9. **Contexto interno:** decisões por ID em `aicontext/arquitetura.md` e no índice na mesma entrega; Changeset em commit próprio; `dist/` reconstruído em todo commit que muda `src/`.

## Riscos

| Risco | Mitigação |
| --- | --- |
| **Exfiltração:** o agente lê conteúdo privado e o envia por uma ferramenta | `read` sem saída de dados por definição; rede e MCP são `external` e exigem aprovação por chamada, mostrando efeito, destino e argumentos (Q06, Q32); argumentos ocultos a quem não lê todos os idiomas (Q31). |
| **Envenenamento de descrição de ferramenta** (servidor MCP muda a descrição para instruir o modelo) | Descrição congelada na versão, exibida na aprovação e reconferida por hash em `claimRun` (`tool_changed`). |
| Agente contorna a fronteira de publicação por uma ferramenta do host (ex.: CMS de terceiros) ou pelas ferramentas de autoria | Proibição normativa e recusa das ferramentas marcadas; `external` sempre com aprovação; G01. |
| Injeção de prompt em conteúdo ou skill | Autorização não depende do modelo: lista da versão ∩ política na execução; propostas exigem decisão humana; conteúdo nunca é executado. |
| Efeito externo repetido após queda do worker | "Pelo menos uma vez" documentado; `idempotencyKey` por chamada; janela curta de `allowed`. |
| Contenção nas linhas de orçamento | Reservas por etapa, transações curtas, sem evento; monitorar como P16. |
| Custo real acima da estimativa | `grantedMaxOutputTokens` limita a saída; só a entrada pode errar; ultrapassagem registrada e run encerrada. |
| Retomada com modelo não determinístico muda o rumo da run | Efeitos idempotentes por `toolCallId`; aprovação vale só para a chamada aprovada; reinício controlado declarado (Q14). |
| Crescimento de etapas e ledger | Índices por organização e run; retenção alinhada com a S4 (Q34). |
| Divergência de versões do AI SDK | Núcleo sem dependência; executor isolado com teste de contrato (G10). |
| Frota mista 0.4/0.5 lê proposta `revision` | `agents.enabled` desligado até o fim do rollout (Q37). |
| Conflitos de merge com a S4 | Ordem combinada (S3 antes); lista de rebase acima. |

## Questões abertas

Nenhuma decidida. A coluna **Emenda** indica quando a escolha altera spec ou decisão aprovada.

| ID | Questão | Alternativas | Impacto | Emenda | Recomendação |
| --- | --- | --- | --- | --- | --- |
| Q01 | Forma da dependência do AI SDK | (a) núcleo sem IA; executor em `@alfredo-petri/scriptum/ai` com `ai` como `peerDependency` opcional (dev fixado em `7.1.16`); (b) `ai` como dependência de runtime; (c) sem executor, só o protocolo | (b) pesa em quem não usa agentes (`ai` traz `@ai-sdk/gateway`); (c) cada host reescreve o laço | Sim em (a) e (b): D06 | (a) |
| Q02 | Leituras delegadas durante a run | (a) só `claimRun` e `read_task_variant`, limitadas ao post e aos idiomas da tarefa; (b) só o instantâneo de `claimRun`; (c) leituras delegadas gerais | (b) a proposta nasce `stale` se a base mudar; (c) amplia superfície | Sim em todas: invariante 11 da 003; regras 1 e 5 da 002 | (a) |
| Q03 | Tipos de proposta | (a) `translation` e `revision` (variante de post existente, inclusive idioma novo com base nula); (b) (a) + `post`; (c) só `translation` | (b) nova regra de criação e slug; (c) limita agentes | Sim em (a)/(b): regra 5 da 002 | (a) |
| Q04 | Traduções por run × operações da 0.2 | (a) coexistir: `propose_translation` cria operação (geração `run:<runId>/<toolCallId>`) e proposta na mesma transação; (b) depreciar o fluxo 0.2; (c) runs não traduzem | (b) quebra hosts depois | Sim: D04 em (a); fluxo da 002 em (b) | (a) |
| Q05 | Esquema e visão das propostas | (a) evoluir `scriptum_proposals` e `ProposalView` como união discriminada por `kind` (quebra de tipos declarada, nota e teste de tipos); (b) tabela, visão e comandos próprios para propostas de run | (a) quebra só de tipos; (b) sem quebra, mas duplica aceite, rejeição, obsolescência e créditos da S4 | Sim: contrato de `ProposalView` | (a) |
| Q06 | Níveis de autonomia | (a) `supervised` e `propose`; `external` sempre com aprovação; (b) três níveis, com `external` liberável; (c) só sinalizador por ferramenta | (b) efeitos externos e exfiltração sem humano | Não | (a) |
| Q07 | Escopo e período do orçamento | (a) organização + agente opcional, mês UTC, reserva e liquidação no período da reserva, linha criada sob trava; (b) só organização; (c) só o teto por run | (b) um agente esgota tudo; (c) sem limite agregado | Não | (a) |
| Q08 | Origem do custo | (a) Scriptum calcula pelo uso informado e pelo preço congelado na run; (b) o worker informa `costMicros`, como na 0.2; (c) a porta do host calcula o custo a cada liquidação (`cost(usage)`) | (b) confia no worker; (c) o preço pode mudar no meio da run e a auditoria não reproduz o cálculo | Não | (a) |
| Q09 | Operações de tradução da 0.2 no orçamento (invariante 7 limitada a runs) | (a) só contabilizar no período corrente em `completeTranslation`, sem recusar, travando o orçamento antes da proposta; (b) reservar `maxCostMicros` em `requestTranslation`; (c) não contar | (a) o gasto aparece e pode esgotar reservas de runs; (b) reservas presas sem conclusão; (c) gasto invisível | (b) sim: contrato de `requestTranslation` | (a) |
| Q10 | Recorrência das agendas | (a) intervalo fixo em minutos (mín. 15) com âncora; (b) cron com fuso (`cron-parser`) | (b) dependência e horário de verão | Não | (a) |
| Q11 | Versão usada pela agenda | (a) fixada na criação; (b) segue a corrente | (b) ativar muda execuções não assistidas | Não | (a) |
| Q12 | Sobreposição e janelas perdidas | (a) pular janela com run ativa; recuperar só a última; (b) enfileirar todas | (b) rajadas | Não | (a) |
| Q13 | Códigos de erro | (a) códigos existentes com `reason` opcional enumerado; (b) novos `ErrorCode` | (b) amplia união de `switch` exaustivo | Não | (a) |
| Q14 | Estado da conversa e retomada | (a) porta opcional do host (`RunMemoryPort`) guarda as mensagens por etapa, com reinício controlado quando ausente; (b) `settleStep` aceita um `checkpoint` opaco (cifrado pelo host) que `claimRun` devolve; (c) transcrição no banco do Scriptum com retenção; (d) só reinício controlado | (b) blobs privados no banco do Scriptum; (c) dados privados e retenção na biblioteca; (d) perde contexto em runs longas | Não | (a) |
| Q15 | Worker morto e lease | (a) lease renovado a cada escrita e por `renewLease`; `reapRuns` do host; `maxAttempts`; (b) sem lease, só prazo e reentrega da fila | (b) run presa até o prazo | Não | (a) |
| Q16 | Reserva aberta no cancelamento e órfã | (a) a tentativa ativa pode liquidar com o uso real até o fim do lease; depois, `reapRuns` liquida pelo valor reservado; (b) liquidar pelo valor reservado no ato; (c) liberar | (b) superestima; (c) subestima se o provedor cobrou | Não | (a) |
| Q17 | `archiveAgent` e runs em curso | (a) O(1) no agente; `reapRuns` cancela `queued` e `awaiting_approval` em lotes; `running` termina na próxima escrita (`agent_archived`); (b) só impede novas runs | (b) agente problemático segue gastando | Não | (a) |
| Q18 | Entrega | (a) S3 inteira numa minor; (b) S3a (G01–G08, G11–G14, migração `0004` completa, inclusive tabelas de agenda) em `0.5.0` e S3b (agendas e executor, G09–G10) sem migração em minor posterior; (c) como (b), mas a S3b com migração própria depois da `0005` da S4 | (a) PR grande; (c) mistura numeração com a S4 | Não | (b) |
| Q19 | Nomes de ações e limites | Aprovar as ações de [contratos](#contratos-de-aplicação) (incluindo `revision.propose`) e os limites de R5, ou ajustar | Mudar depois quebra políticas | Não | Aprovar |
| Q20 | Item 1 da issue #6 em `runDuePublications` | (a) patch `0.4.1` sem migração, antes da S3, alinhada à Q17 da S4; (b) dentro da S3; (c) adiar | (b) mistura manutenção e escopo novo | Não | (a); os novos executores já nascem com o padrão |
| Q21 | Biblioteca Integrações | (a) não adotar; (b) avaliar e adotar com teste de contrato | (b) Mongoose e Next | Não | (a) |
| Q22 | Fila | (a) puxada pelo host; (b) adapter pg-boss | (b) dependência | Não | (a) |
| Q23 | Concorrência de runs por agente | (a) `maxConcurrentRuns` em `claimRun`; (b) só a fila do host | (a) trava quente | Não | (b) nesta fatia |
| Q24 | Conexão com MCP externos | (a) host conecta e descreve; Scriptum guarda IDs; (b) Scriptum guarda configuração e conecta | (b) segredos e transporte na biblioteca | Não | (a) |
| Q25 | Prazo da run | (a) tempo ativo acumulado (`timeoutMs`) mais teto global desde `startRun` (`maxRunAgeMs`); (b) relógio corrido desde o primeiro claim; (c) só tempo ativo, sem teto | (b) aprovações lentas matam runs; (c) runs eternas | Não | (a) |
| Q26 | Aprovação expirada | (a) equivale a negação com motivo `expired`; run reenfileirada; (b) a run falha; (c) sem expiração | (b) perde trabalho; (c) pendências eternas | Não | (a) |
| Q27 | Chamadas de ferramenta em paralelo | (a) cada uma decidida isoladamente; a run espera enquanto houver aprovação pendente; (b) executor desliga paralelismo (uma chamada por etapa) | (b) mais etapas e custo | Não | (a) |
| Q28 | Código na revogação | (a) tabela de [revogação por comando](#revogação-por-comando): `access_denied` (com `reason: "revoked"` quando a run termina), liquidações gravadas; (b) `conflict` com `reason: "revoked"` | (b) mistura revogação com estado | Não | (a) |
| Q29 | Escopo da delegação na política | (a) `agentId`, `agentVersionId` e `runId` opcionais em `AuthorizationRequest`; (b) host escopa só por `delegationId` | (a) aditivo; (b) host precisa mapear delegação → agente | Não | (a) |
| Q30 | Revogação × efeito externo | (a) `allowed` vale até `min(lease, 60 s)` e traz `idempotencyKey`; efeito "pelo menos uma vez" documentado; (b) sem janela | (b) decisão antiga executada depois de revogação | Não | (a) |
| Q31 | Isolamento por idioma nas aprovações | (a) ver argumentos e decidir exige `revision.read` em todos os idiomas da tarefa, senão argumentos ocultos e decisão negada; (b) só `run.approve`; (c) redigir argumentos por idioma | (b) vaza conteúdo de idioma negado; (c) inviável para JSON livre | Não | (a) |
| Q32 | Classificação de efeito | (a) normativa: `read` sem efeito e sem saída; rede e MCP são `external`; ferramentas de autoria proibidas e recusadas; descrições congeladas com hash; (b) confiar na declaração do host | (b) exfiltração por "leitura" | Não | (a) |
| Q33 | Agenda com dono revogado | (a) suspender e exigir `resumeAgentSchedule`; (b) manter ativa, falhando a cada janela; (c) cancelar | (b) ruído e carga; (c) perde configuração | Não | (a) |
| Q34 | Retenção e eliminação | (a) nada é apagado na S3; minimização (códigos enumerados, eventos sem IDs de ator) e política de retenção e eliminação da S4 aplicada também a argumentos de aprovação e entradas de tarefa; (b) definir retenção própria agora | (b) duas políticas divergentes | Não | (a) |
| Q35 | Teto de saída por reserva | (a) `reserveStep` devolve `grantedMaxOutputTokens` e o executor o aplica; (b) `maxOutputTokens` fixo da run | (b) ultrapassagens maiores | Não | (a) |
| Q36 | Corridas de `archiveAgent` | (a) serializar `archiveAgent`, `startRun`, `activateAgentVersion` e `claimRun` na linha do agente (claim em modo compartilhado); (b) conferir só o estado lido | (b) run nova de agente arquivado | Não | (a) |
| Q37 | Rollout 0.4 → 0.5 | (a) writers 0.4 online, `lock_timeout` documentado, automação desligada até `agents.enabled: true` após toda a frota estar na 0.5; (b) parar writers | (b) janela de manutenção | Não | (a) |
| Q38 | Confirmação de operações destrutivas | (a) `destructiveHint` em `archiveAgent`, `cancelRun` e `setBudget`, com confirmação humana exigida no host pelo manual (como `unpublish`); (b) também campo `confirm: true` na entrada | (b) diverge do padrão da 0.4 | Não | (a) |
| Q39 | Comandos do worker no MCP de autoria | (a) incluídos, como `get_translation_job` e `complete_translation`, com matriz explícita; (b) só no executor | (b) quebra a paridade | Não | (a) |
| Q40 | `startRun` com versão omitida | (a) payload comparado como enviado; repetição devolve a run com a versão congelada na primeira vez; (b) resolver a versão e incluí-la na chave | (b) repetição após ativação vira `key_conflict` | Não | (a) |
