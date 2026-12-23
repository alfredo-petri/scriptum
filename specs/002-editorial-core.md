# 002 — Núcleo editorial multilíngue

**Situação: aprovada (D-003).** A [v0.1.0](../CHANGELOG.md) entrega documentação, skill e leitor MCP, sem API editorial, esquema ou migração. Esta spec autoriza a implementação para `0.2.0`; publicar a tag é etapa posterior.

## Objetivo e requisitos vigentes

Entregar a [próxima fatia da 001](001-foundation.md#próxima-fatia): duas solicitações equivalentes de tradução, pela UI e pelo MCP, devem convergir para uma proposta auditável. Se o original mudar durante o trabalho, a proposta fica obsoleta. Revogar o acesso antes de publicar deve impedir a publicação. Em ambos os casos, o leitor continua vendo a revisão publicada anteriormente.

Aplicam-se a [constituição](../constitution.md), a [arquitetura](../aicontext/arquitetura.md) e o [fluxo de desenvolvimento](../aicontext/desenvolvimento.md). Os guias de [edição](../docs/editorial.md) e [agentes](../docs/agents.md) descrevem o fluxo planejado. São requisitos de integração desta fatia:

- Identificar a operação de forma durável por organização, ator, recurso, revisão, idioma e versão do agente. O canal e a tentativa de entrega não mudam a operação.
- Rejeitar a mesma chave com payload diferente. Persistir proposta e evento de domínio na mesma transação. Uma reentrega pode repetir a chamada externa, nunca os efeitos persistidos da operação.
- Isolar organizações em leituras e efeitos, verificar autorização atual na execução e exigir aprovação humana para ações sensíveis. Aceitar uma proposta não publica.

## Decisões aprovadas (D-003)

**D-003 (Alfredo, 2026-12-20):** spec e plano aprovados com a primeira opção de D01–D06 e os detalhes abaixo, sem bloqueantes de governança. As opções alternativas ficam registradas apenas como histórico.

**Emendas pela [spec 003](003-editorial-content.md#decisões-aprovadas) (2026-12-20):** Q01 — aceite e rejeição recebem só `proposalId`; a proposta já congela as bases, e o aceite as reconfere sob trava, falhando com `stale`. Q19 amplia D01: além dos adaptadores de teste, a `0.3.0` exporta definições das ferramentas MCP de autoria, sem SDK nem transporte.

**Emendas pela [spec 004](004-agents.md) (2026-12-22, nota normativa vinculada à S3a; `regenerateTranslation` de operação criada por run segue a [emenda E5](004-agents.md#emendas-da-s3b)):** emendam a D05 e as regras 1, 4 e 5 de [Concorrência, autorização e publicação](#concorrência-autorização-e-publicação-d02-d03-d05) para a automação, sem reescrever o registro histórico aprovado:
- **D05:** as exceções estritas e fechadas à ordenação por versão de política ficam enumeradas na invariante 6 e na [tabela de revogação](004-agents.md#revogação-por-comando) da spec 004: retomada pelo host (`recoverRetention`/`runDataRetention`) de decisão de retenção já `authorized`, registro de `remove_confirmed_at`, finalização de retenção, criação da decisão automática de retenção sem principal com política só para ordenação, `reapRuns` com política só para ordenação, `settleStep` de reserva aberta com lease válido após revogação e `recordToolResult` de efeito externo já executado em voo; nenhuma cria permissão nova nem dispensa trava/política para novas ações, e toda nova chamada humana a `purgeRun` continua exigindo trava/versão. Decisões humanas de aceitar, rejeitar, aprovar e publicar permanecem como no texto aprovado.
- **Regra 1:** em execuções de agente da spec 004 (runs, ferramentas de run, worker, agendas e retenção), a reavaliação de escopos inclui os campos opcionais `agentId`/`agentVersionId`/`runId` da porta, a tarefa (post/idiomas/leituras) e, em `claimRun` e `callRunTool`, `run.execute` + ação da tarefa + leituras de tarefa exigidas pelo tipo de ferramenta/tarefa, sem `publication.read` (o retorno de `claimRun` não traz conteúdo publicado; `publication.read` só é exigido por `read_task_variant` quando devolve o publicado); em `recordToolResult`, o passo (3) confere identidade, vínculo estrutural e política do chamador/executor e o passo (5) avalia só a política do delegante e do principal da delegação; a autorização corrente precede estado final. `AuthorizationRequest` é emenda aditiva; `ProposalView` é quebra de tipos declarada (não aditiva), conforme a spec 004.
- **Regra 4:** a ordenação D05 (ler a versão, pedir a decisão ao host e travar/comparar a versão na transação da gravação) permanece, com as exceções fechadas da invariante 6/tabela de revogação da spec 004 listadas acima; `reapRuns` e a decisão automática de `runDataRetention` travam a política em modo compartilhado só para ordenação global, sem `authorize`, comparação ou retentativa de versão; `settleStep` e `recordToolResult` em voo seguem a tabela; run negada em `recordToolResult`/controlador segue a spec 004.
- **D04:** operações de tradução criadas por run usam geração `run:<runId>/<toolCallId>`, coexistindo com o fluxo 0.2; o fluxo 0.2 (`requestTranslation`/`completeTranslation`) permanece inalterado e avança noutra geração.
- **D06:** a versão fixada de `drizzle-orm`, `zod` e das ferramentas de desenvolvimento não muda; na S3b o executor opcional usa `ai@~7.1.16` (faixa da [emenda E7](004-agents.md#emendas-da-s3b); desenvolvimento em `7.1.16`) como `peerDependency` opcional somente do subcaminho `@alfredo-petri/scriptum/ai`, e o núcleo e os demais subcaminhos continuam sem dependência de IA (não existe `./ai` nem `ai` na S3a `0.5.0`).
- **Regra 5:** a restrição de que executores só leem a tarefa e concluem tradução é ampliada pela spec 004: executor delegado também pode chamar `claimRun` (que devolve tarefa e `argsCanonical`, exigindo a política de execução completa da tarefa: `run.execute` + ação da tarefa + todas as leituras da tarefa; `claimRun` não exige `publication.read` porque não devolve conteúdo publicado), `read_task_variant` (leitura congelada da tarefa; demais idiomas da revisão leem a revisão corrente), `reserveStep`, `settleStep`, `callRunTool`/`recordToolResult`/`renewLease`/`finishRun`/`registerMemoryWrite` e criar propostas `translation`/`revision` dentro da delegação, sem publicar, aprovar, decidir ou gerir taxonomia/mídia/agenda; leitura delegada fica limitada a `getTranslationJob`, `claimRun` e `read_task_variant`, como na [invariante 11](003-editorial-content.md#invariantes) emendada.

| ID | Decisão aprovada | Impacto registrado |
| --- | --- | --- |
| D01 | Duas entradas de aplicação distintas (UI e MCP) sobre o mesmo serviço, sem expor transportes editoriais. | As entradas existem só como adaptadores de teste; o MCP documental segue somente leitura. |
| D02 | Traduzir a revisão corrente da origem, inclusive rascunho autorizado. Nova revisão na origem ou no destino invalida a proposta pendente. Após o aceite, nova revisão da origem marca a tradução como **desatualizada**: sinalização consultável, sem bloquear edição, aprovação ou publicação e sem publicar por fallback. | Cada revisão traduzida guarda a revisão de origem; `getVariant` informa `outdated`. |
| D03 | Uma linha de edição por idioma; slug reservado na publicação por organização e idioma; blocos validados por esquema do host. | Unicidade de slug só em publicações; o esquema é uma porta compatível com Standard Schema. |
| D04 | Ator delegante na chave, geração inicial implícita e ID novo por intenção explícita de regenerar; chaves mantidas enquanto houver histórico. | Sem janela de expiração; sem exclusão nesta fatia. |
| D05 | Decisão humana explícita para aceitar, rejeitar, aprovar e publicar. A mesma pessoa pode acumular papéis apenas se a política autorizar cada ação. Revogação × escrita ordenadas pela versão de política verificada na transação da gravação; divergência ou ausência de decisão válida falha sem efeito. | Porta de política recebe a versão lida; o host avança a versão após cada revogação. |
| D06 | Biblioteca TypeScript com portas, adapter PostgreSQL/Drizzle, migração explícita, versão `0.2.0` via Changesets e consumo por tag Git. | Dependências e versões fixadas abaixo antes da instalação. |

### Dependências e versões suportadas (D06)

Versões exatas no manifesto e lockfile congelado. Nenhuma dependência de runtime além das listadas.

| Pacote | Versão | Papel e justificativa |
| --- | --- | --- |
| `drizzle-orm` | 0.45.4 | Runtime do adapter: consultas tipadas e transações (decisão D06). Última estável; 1.0 ainda é RC. |
| `zod` | 4.6.7 | Runtime: validação de comandos no servidor, já adotado pelo leitor Morphic. |
| `pg` | peer `^8.23.1` | Driver fornecido pelo host (`Pool`), que controla conexões e credenciais. |
| `typescript` | 6.0.3 | Dev: compilação estrita e emissão de tipos; a 7.x muda API e emissão. |
| `vitest` | 4.1.12 | Dev: suíte local, mesma major da suíte documental do Morphic. |
| `@types/node`, `@types/pg` | 26.6.12, 8.23.1 | Dev: tipos de Node 26 e do driver. |
| `@changesets/cli` | 3.2.0 | Dev: versão e notas (`0.2.0`). |

Sem `drizzle-kit`: a migração é SQL versionado aplicado por executor próprio, transacional, com checksum e trava consultiva; um teste compara o esquema do banco com o do Drizzle. Suportados: Node 26 LTS e PostgreSQL 16, 17 e 18 (CI testa 16 e 18). Superfície exportada: `@alfredo-petri/scriptum` (núcleo, portas, tipos e erros) e `@alfredo-petri/scriptum/postgres` (`createPostgresStore`, `migrate`); as tabelas Drizzle ficam internas.

**Descoberta na implementação:** o pnpm 11 recusa o `prepare` de dependências Git sem `allowBuilds` com o commit exato no consumidor. Por isso `dist/` é versionado, a CI exige que corresponda ao build (`pnpm check:dist`) e a tag instala sem scripts.

## Escopo e linguagem do domínio

- **Organização e autoria.** O host autentica, informa organização, ator, idiomas habilitados, delegação e política. O autor do `Post`, o autor de cada revisão, quem solicitou a tradução, o executor técnico e quem decidiu são papéis distintos. Um colaborador pode editar sem poder publicar.
- **Editorial.** `Post` mantém identidade estável entre idiomas. Cada variante existente tem uma revisão corrente e, opcionalmente, uma `Publication` apontando para a última revisão publicada. O conteúdo de `Revision` é imutável; preservar autoria, idioma, revisão anterior, origem da tradução e histórico de transições. Alterar conteúdo cria novo rascunho, sem herdar aprovação.
- **Tradução.** A operação congela as bases e a configuração versionada do pedido. `Proposal` registra resultado, operação, bases, versão do agente, estado e decisão. Pode nascer pendente ou obsoleta. Da pendência passa a aceita, rejeitada ou obsoleta, estados finais. O executor só pode propor dentro da delegação. Uma proposta não é uma revisão nem uma autorização. O evento de criação identifica organização, operação, proposta, bases e estado inicial.

Inclui o caminho mínimo para criar, revisar, publicar e consultar as duas variantes, solicitar e concluir uma tradução e decidir a proposta. Fora da fatia: editor visual, servidor HTTP, servidor MCP de autoria (D01), provedores reais, cadastro e execução geral de agentes, fila, agendamento, restauração, exclusões, mídia, taxonomia, comentários, busca e SEO de navegação. A versão do agente é uma referência de entrada; não criar um catálogo para demonstrar o fluxo.

## Contratos de aplicação

Todos os comandos passam pelo mesmo serviço, independentemente do canal. Contexto confiável separado do payload: organização, ator autenticado, executor e delegação quando aplicável. Resolver recursos **dentro** da organização. Validar no servidor idioma, IDs, limites de tamanho, esquema registrado e referências de mídia; rejeitar conteúdo executável não registrado. Não confiar em autorizações, estado ou autoria declarados pelo cliente.

| Operação | Entrada além do contexto | Permissão, limite e efeito observável |
| --- | --- | --- |
| `createPost` / `saveDraft` | Autoria permitida; para editar, post, idioma, revisão esperada ou ausência explícita, título, slug, resumo, metadados e blocos | Criar / editar no idioma. Retornar ID estável / nova revisão; falhar se a base avançou. |
| `submitForReview` / `approve` | Post, idioma, revisão esperada e estado de partida | Submeter / aprovar aquela revisão: `draft → review → approved`. Registrar decisão, sem mudar a publicação. |
| `requestTranslation` | Post, idioma e revisão de origem, idioma de destino distinto, base de destino ou ausência, versão do agente e opções de execução | Ler origem e propor no destino. Retornar a mesma operação para pedidos equivalentes. Regenerar exige intenção explícita (D04). |
| `completeTranslation` | Operação e resultado estruturado | Executor delegado com escopos atuais. Validar resultado e bases; criar proposta pendente ou obsoleta. Em reentrega autorizada, retornar a existente no estado atual. |
| `acceptProposal` / `rejectProposal` | Proposta pendente (só `proposalId`; emenda Q01 da [spec 003](003-editorial-content.md#decisões-aprovadas)) | Decidir no destino; aceitar também exige ler a origem e editar o destino. Criar um único rascunho vinculado ou registrar rejeição sem revisão. |
| `publish` | Post, idioma, revisão aprovada esperada e publicação anterior esperada ou ausência | Publicar naquele idioma por comando separado. Registrar `approved → published` e trocar o ponteiro atomicamente, preservando histórico. |
| `getProposal` / `getPublished` | ID da proposta / post ou slug e idioma | Inspecionar sob permissão editorial / ler apenas a revisão publicada no idioma, sem fallback para rascunho. |
| `getVariant` | Post e idioma | Ler sob permissão editorial a revisão corrente, estado, publicação e, para traduções, origem e sinal `outdated` (D02). |
| `getTranslationJob` | Operação | Executor delegado: devolver origem congelada e configuração do pedido, reautorizando antes da chamada externa. |
| `regenerateTranslation` | Operação anterior, ID de intenção, bases atuais | Mesmas permissões de `requestTranslation`; nova operação idempotente por intenção (D04). |
| `advancePolicyVersion` | Organização | Chamado pelo host após confirmar uma revogação; invalida decisões tomadas sob versões anteriores (D05). |

Resultados distinguem sucesso com identidade e estado, entrada inválida, acesso negado, recurso indisponível, conflito de base/estado, chave reutilizada com outro payload e proposta obsoleta. Não revelar existência, IDs ou resultado de outra organização. Uma falha transitória de persistência permite repetir a mesma intenção. Não definir códigos HTTP nesta camada.

### Matriz ação × ator × idioma × estado

| Comando | Ator | Ações consultadas na política (idioma) | Estado exigido |
| --- | --- | --- | --- |
| `createPost` | humano | `post.create` (idioma inicial) | — |
| `saveDraft` | humano | `revision.edit` (idioma) | base esperada corrente ou ausência explícita |
| `submitForReview` / `approve` | humano / humano | `revision.submit` / `revision.approve` (idioma) | `draft` / `review`, revisão corrente |
| `publish` | humano | `publication.publish` (idioma) | `approved`, revisão corrente, publicação anterior esperada |
| `requestTranslation` / `regenerateTranslation` | humano (delegante) | `source.read` (origem), `translation.request` (destino) | bases correntes |
| `getTranslationJob` / `completeTranslation` | executor com delegação | delegante, executor e delegação: `source.read` (origem), `translation.complete` (destino) | operação pendente ou concluída (devolve a existente); `completeTranslation` trava política → operations → post → orçamento da organização → taxonomia (ordem global, orçamento antes da taxonomia) → escrita/evento, com barreira testada contra `propose_translation`/`propose_revision` nos dois ordenamentos |
| `acceptProposal` | humano | `proposal.decide`, `revision.edit` (destino), `source.read` (origem) | proposta `pending` e bases correntes |
| `rejectProposal` | humano | `proposal.decide` (destino) | proposta `pending` |
| `getVariant` / `getProposal` | qualquer | `revision.read` / `proposal.read` (idioma) | — |
| `getPublished` | qualquer | `publication.read` (idioma) | publicação existente |

### Concorrência, autorização e publicação (D02, D03, D05)

1. Reavaliar organização, autoria, delegação, idioma, escopos, estado e bases na execução de cada ação, inclusive antes da chamada externa, ao persistir o resultado, em reentregas e antes de devolver resultado existente. Na execução delegada vale a interseção das permissões atuais do delegante, do executor e da delegação. Fila, skill, versão ou aprovação passada não concedem acesso.
2. Serializar as escritas sobre as variantes em ordem estável, inclusive a criação do primeiro destino. Conferir revisão e estado esperados sob a mesma proteção. Se dois editores partirem da mesma base, apenas um avança; o outro deve comparar e reenviar. Uma publicação nunca substitui silenciosamente outra.
3. Ao mudar uma base, marcar propostas pendentes dependentes como obsoletas na transação da edição. Ao concluir uma operação em curso, comparar novamente as duas bases e persistir o resultado já obsoleto se divergirem. Recusar aceitação obsoleta, inclusive em corrida com edição. Não alterar decisões históricas. Após aceitar, a tradução segue revisão humana independente, com origem rastreável; nova revisão da origem só a sinaliza como desatualizada (D02).
4. Revalidar permissão e aprovação da revisão exata no limite da escrita. Uma revogação efetivada antes da execução impede o efeito mesmo com comando já enfileirado. Ordenação (D05): o serviço lê a versão de política da organização, pede a decisão ao host informando essa versão e, na transação da gravação, trava a versão em modo compartilhado e a compara. Versão diferente descarta a decisão: reavaliar, no máximo três vezes, e falhar sem efeito. O host revoga, confirma e chama `advancePolicyVersion`, cuja atualização espera as gravações em curso. A revogação vale a partir desse commit: nenhuma escrita autorizada antes dele confirma depois.
5. Decisões humanas (D05): aceitar, rejeitar, aprovar e publicar exigem ator `human` sem delegação. Executores só leem a tarefa e concluem a tradução.

### Limites e medição

Limites validados no servidor e configuráveis pelo host, com padrões: título 300 caracteres, slug 200 (`a-z0-9` e hífens), resumo 1.000, metadados 16 KiB, documento e resultado 512 KiB em JSON, opções 4 KiB. O pedido congela limites de execução (`maxOutputTokens`, `maxCostMicros`, `timeoutMs`); a conclusão informa uso (tokens, custo em micro-unidades, duração) e é rejeitada sem efeito se exceder o congelado. Cada comando emite pela porta de telemetria: operação, resultado, código de erro, duração, tentativas de política, uso declarado e versão do pacote. Nunca textos, slugs, títulos, blocos, prompts, IDs de ator, segredos ou dados pessoais.

### Identidade da operação e reentrega (D04)

- **Chave lógica:** organização + ator delegante + tipo de operação + post + idioma e revisão de origem + idioma de destino + versão do agente + geração. Na primeira solicitação a geração é inicial, igual nos dois canais. A tentativa do worker, o canal, o relógio e o ID de transporte não participam.
- **Payload comparável:** campos semânticos do pedido, inclusive base de destino (ausência explícita), opções e referências congeladas de instruções, skills e modelo. Comparar representação canônica validada, com defaults explícitos, sem depender da ordem das propriedades. Não recalcular a configuração de um pedido já aceito a partir de versões mutáveis.
- **Mesmo pedido:** restrição única no banco resolve a corrida. Após autorizar, distinguir criação de operação nova, recuperação da existente com payload equivalente e conflito com payload diferente. Só abrir nova operação com bases atuais. Na recuperação, devolver o estado atual sem reiniciar trabalho nem tornar atual uma base antiga. Se só a base de destino mudou, o novo payload conflita na geração inicial; pedir regeneração explícita.
- **Reentrega:** reutilizar a operação durável. Se a chamada externa se repetir após falha, o primeiro resultado válido confirmado prevalece. Limitar a uma proposta e um evento de criação por operação; não comparar a resposta variável do provedor como se fosse o payload do pedido. Falha entre as duas escritas reverte ambas e a conclusão da operação.
- **Regeneração:** ação autorizada referencia a operação anterior, informa as bases atuais e fornece um novo ID de intenção, estável nas tentativas dessa ação. Com as mesmas bases e opções, produz outra operação e pode produzir outra proposta; preserva a anterior. Uma nova revisão de origem já diferencia a chave. Não transformar conflito ou timeout em regeneração automática.

## Aceite

**A01 é o primeiro teste Vitest**, contra PostgreSQL real. Preparar um post com original `en` em `E1`, tradução `pt-BR` publicada em `P1` e autoridade inicialmente válida. Usar conexões independentes e barreiras determinísticas, sem temporizações:

1. Liberar simultaneamente os pedidos equivalentes nas entradas UI e MCP, pelo mesmo ator. Observar o mesmo ID e uma operação no banco. Suspender o executor depois de ler `E1`.
2. Gravar `E2`, concluir o resultado baseado em `E1` e consultar por uma conexão nova. Exigir **uma** proposta obsoleta, vinculada a `E1` e `P1`, **um** evento de criação e nenhuma aceitação possível. `getPublished` ainda devolve `P1`.
3. Para provar revogação sem falso positivo por obsolescência, preparar uma revisão de destino válida e aprovada, solicitar publicação, revogar o escopo antes de executar e exigir negativa por autorização. Conferir ponteiro, conteúdo e histórico de publicação de `P1` intactos, sem evento de publicação adicional.

| ID | Evidência adicional exigida |
| --- | --- |
| A02 | Reentregar após falha externa, após commit sem resposta e em paralelo com outro executor. Injetar falha entre proposta e evento: nenhum dos dois persiste parcialmente. Ao recuperar, contar uma proposta e um evento mesmo com respostas externas diferentes. |
| A03 | Mesmo pedido com propriedades reordenadas converge. Mesma chave com opções diferentes conflita sem escrita. Regenerar intencionalmente com as mesmas bases cria nova operação; repetir essa regeneração não cria uma terceira. Variar ator, idioma, versão ou revisão não reutiliza a operação errada. |
| A04 | Mudar origem ou destino depois da conclusão invalida a pendente. Disputar criação do primeiro destino, edição da mesma base, dupla aceitação, aceite × edição concorrente (nos dois ordenamentos) e publicação concorrente: apenas a transição válida vence, sem perda do histórico. Dois posts na mesma organização e idioma não publicam o mesmo slug. Após aceite, nova revisão da origem marca a tradução `outdated` sem bloquear sua publicação. |
| A05 | Caminho válido: aceitar cria só rascunho; publicar antes da aprovação falha. Revisar, aprovar e publicar explicitamente atualiza apenas o idioma escolhido. Rejeitar não cria revisão. Blocos inválidos, limites excedidos (tamanho, uso e custo) e transições fora de ordem não produzem efeitos. Decisões por executor são negadas. A telemetria registra duração e uso sem conteúdo privado. |
| A06 | Duas organizações usam o mesmo slug e identificadores locais sem colisão. Cruzar IDs nas leituras, comandos, reentregas e eventos não expõe nem altera dados alheios. Testar revogação também antes da conclusão e da consulta a um resultado deduplicado, e concorrente à gravação nos dois ordenamentos: revogação confirmada entre decisão e escrita nega sem efeito; escrita com a versão travada termina antes e a revogação espera. |
| A07 | Executar a mesma matriz de permissões, entradas, limites, efeitos e erros nas duas entradas de aplicação (D01). Provar que o leitor documental continua sem comandos de escrita. |
| A08 | Migração, CI, leitura integral do manual e consumo por tag em projeto limpo passam pelos critérios de entrega abaixo. |

## Plano técnico e tarefas

- [x] Registrar decisões por ID, contratos e matriz ação × ator × idioma × estado. Justificar cada dependência e fixar versões com pnpm. Preparar Vitest local ao Scriptum e PostgreSQL descartável; manter a suíte documental independente.
- [x] Começar por A01: confirmar falha pela ausência do comportamento, não por configuração ou conexão. Implementar o menor caminho, confirmar verde e refatorar. Repetir vermelho → verde → refatoração por cenário A02–A07. Usar dublês apenas nas fronteiras externas, nunca para provar isolamento, unicidade ou transações.
- [x] Separar domínio e casos de uso das portas de identidade/política, persistência transacional, execução externa e telemetria. Implementar em TypeScript estrito. Limitar trabalho por execução; manter chamadas demoradas fora de HTTP e da transação. Medir latência, falhas e versão sem textos, prompts, segredos ou dados pessoais.
- [x] No adapter PostgreSQL, incluir organização nas chaves, referências compostas, índices únicos e consultas. Proteger a variante ainda inexistente pelo post. Confirmar a operação antes da execução externa. Em outra transação, bloquear a operação e gravar juntos conclusão, proposta e evento. Verificar pelo banco os efeitos duráveis, não só os retornos dos serviços.
- [x] **Migração:** partir de banco vazio (0.1.0 não possui tabelas). Versionar esquema inicial e histórico de aplicação; executar explicitamente, nunca no import. Verificar segunda execução sem duplicação, falha sem esquema parcial e recuperação em banco descartável. Documentar backup, restauração e reversão da aplicação sem apagar histórico.
- [x] **CI:** Node 26 LTS, pnpm do [manifesto](../package.json), lockfile congelado, tipos, build, Vitest e serviço PostgreSQL isolado por execução (16 e 18), em job separado do documental. Localmente, usar Docker com `--context rootless`, porta efêmera em loopback e banco exclusivo, com limpeza ao final. Não depender de uma instância na porta padrão.
- [x] **Manual:** atualizar em inglês [índice público](../docs/INDEX.md), contratos, configuração, exemplo ponta a ponta, erros, migração e compatibilidade. Preservar a [verificação documental](../.github/workflows/docs.yml) em job separado com leitor Morphic `v0.1.0` em checkout isolado, via stdio, sem banco. Verificar `docs_version` contra a versão do Scriptum, descoberta, busca, seções, IDs inválidos e igualdade integral de cada arquivo por ferramenta e recurso. Manter a skill funcional.
- [x] **Entrega:** Changeset com incremento SemVer aprovado e nota em inglês; conferir que o versionamento inclui o pacote privado (`privatePackages.version`). Verificar exports, tipos e migrações a partir de um projeto limpo instalado com pnpm por tag Git, sem workspace, checkout irmão ou dependência do leitor (`pnpm check:consumer` executa o exemplo do [quickstart](../docs/quickstart.md)). Antes da release, ensaiar com tag candidata em repositório temporário na CI.
- [ ] **Após publicação autorizada** da tag imutável `vX.Y.Z`, repetir com a URL GitHub documentada, importar, compilar e executar o exemplo contra banco vazio. Sem publicação em registro.

## Compatibilidade e aprovação

Preservar o [contrato documental](../docs/mcp.md) e as [regras de atualização](../docs/releases.md). A versão do leitor, a do pacote, a do agente e as revisões editoriais são independentes. Diferenciar no manual capacidades entregues e planejadas. Qualquer incompatibilidade requer migração explícita. D01–D06 aprovadas em D-003; publicar uma versão é uma etapa posterior.
