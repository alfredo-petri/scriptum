# 002 — Núcleo editorial multilíngue

**Situação: proposta para aprovação.** A [v0.1.0](../CHANGELOG.md) entrega documentação, skill e leitor MCP. Não há API editorial, esquema de banco ou migração publicados. Esta especificação não autoriza implementação. As alternativas e os nomes abaixo não constituem uma API aprovada.

## Objetivo e requisitos vigentes

Entregar a [próxima fatia da 001](001-foundation.md#próxima-fatia): duas solicitações equivalentes de tradução, pela UI e pelo MCP, devem convergir para uma proposta auditável. Se o original mudar durante o trabalho, a proposta fica obsoleta. Revogar o acesso antes de publicar deve impedir a publicação. Em ambos os casos, o leitor continua vendo a revisão publicada anteriormente.

Aplicam-se a [constituição](../constitution.md), a [arquitetura](../aicontext/arquitetura.md) e o [fluxo de desenvolvimento](../aicontext/desenvolvimento.md). Os guias de [edição](../docs/editorial.md) e [agentes](../docs/agents.md) descrevem o fluxo planejado. São requisitos de integração desta fatia:

- Identificar a operação de forma durável por organização, ator, recurso, revisão, idioma e versão do agente. O canal e a tentativa de entrega não mudam a operação.
- Rejeitar a mesma chave com payload diferente. Persistir proposta e evento de domínio na mesma transação. Uma reentrega pode repetir a chamada externa, nunca os efeitos persistidos da operação.
- Isolar organizações em leituras e efeitos, verificar autorização atual na execução e exigir aprovação humana para ações sensíveis. Aceitar uma proposta não publica.

## Decisões pendentes do mantenedor

O restante da spec detalha **a primeira opção** de cada linha para que se possa avaliar seu efeito. Antes de implementar, registrar por ID a escolha aprovada e ajustar contratos, testes e tarefas afetados.

| ID | Proposta | Alternativa e impacto |
| --- | --- | --- |
| D01 | Testar duas entradas de aplicação distintas (UI e MCP) com o mesmo serviço, sem expor transportes editoriais. | Exigir clientes reais de autoria nesta entrega amplia a API, a superfície de autorização e os testes. O MCP documental permanece somente leitura em ambos os casos. |
| D02 | Usar a revisão corrente do original, inclusive rascunho autorizado. Mudança de revisão na origem ou no destino invalida a proposta pendente. Depois do aceite, a revisão de destino segue fluxo independente. | Traduzir apenas a publicação vigente muda o momento da invalidação e exclui originais inéditos. Exigir ainda a mesma origem ao publicar pode bloquear traduções já aceitas. |
| D03 | Manter uma linha de edição por idioma; reservar o slug na publicação por organização e idioma. Validar blocos com esquema fornecido pelo host. | Permitir rascunhos paralelos, reservar slugs na edição ou fornecer esquema próprio altera restrições, conflitos e formato persistido. |
| D04 | Usar o ator delegante como identidade da operação, uma geração inicial implícita e um identificador novo por intenção explícita de regenerar. Manter chaves enquanto houver histórico. | Exigir identificador compartilhado desde o primeiro pedido ou limitar a retenção exige coordenação entre canais e definição da janela de deduplicação. Confirmar campos da chave e do payload abaixo. |
| D05 | Exigir decisão humana explícita para aceitar, aprovar e publicar; permitir a mesma pessoa se a política vigente autorizar cada ação. Exigir garantia de autorização válida até a gravação. | Separar obrigatoriamente autor, revisor e publicador muda a política. Definir com o host como serializar revogação e escrita se a autoridade estiver fora do banco. |
| D06 | Entregar biblioteca TypeScript com portas, adapter PostgreSQL/Drizzle e migração explícita; propor versão minor via Changesets e artefatos JS/tipos consumíveis pela tag Git. | Uma API apenas interna ou outra estratégia de empacotamento muda o contrato de importação e o teste de distribuição. Aprovar dependências, versões suportadas e superfície exportada antes da instalação. |

## Escopo proposto e linguagem do domínio

- **Organização e autoria.** O host autentica, informa organização, ator, idiomas habilitados, delegação e política. O autor do `Post`, o autor de cada revisão, quem solicitou a tradução, o executor técnico e quem decidiu são papéis distintos. Um colaborador pode editar sem poder publicar.
- **Editorial.** `Post` mantém identidade estável entre idiomas. Cada variante existente tem uma revisão corrente e, opcionalmente, uma `Publication` apontando para a última revisão publicada. O conteúdo de `Revision` é imutável; preservar autoria, idioma, revisão anterior, origem da tradução e histórico de transições. Alterar conteúdo cria novo rascunho, sem herdar aprovação.
- **Tradução.** A operação congela as bases e a configuração versionada do pedido. `Proposal` registra resultado, operação, bases, versão do agente, estado e decisão. Pode nascer pendente ou obsoleta. Da pendência passa a aceita, rejeitada ou obsoleta, estados finais. O executor só pode propor dentro da delegação. Uma proposta não é uma revisão nem uma autorização. O evento de criação identifica organização, operação, proposta, bases e estado inicial.

Inclui o caminho mínimo para criar, revisar, publicar e consultar as duas variantes, solicitar e concluir uma tradução e decidir a proposta. Fora da fatia: editor visual, servidor HTTP, servidor MCP de autoria (D01), provedores reais, cadastro e execução geral de agentes, fila, agendamento, restauração, exclusões, mídia, taxonomia, comentários, busca e SEO de navegação. A versão do agente é uma referência de entrada; não criar um catálogo para demonstrar o fluxo.

## Contratos de aplicação propostos

Todos os comandos passam pelo mesmo serviço, independentemente do canal. Contexto confiável separado do payload: organização, ator autenticado, executor e delegação quando aplicável. Resolver recursos **dentro** da organização. Validar no servidor idioma, IDs, limites de tamanho, esquema registrado e referências de mídia; rejeitar conteúdo executável não registrado. Não confiar em autorizações, estado ou autoria declarados pelo cliente.

| Operação | Entrada além do contexto | Permissão, limite e efeito observável |
| --- | --- | --- |
| `createPost` / `saveDraft` | Autoria permitida; para editar, post, idioma, revisão esperada ou ausência explícita, título, slug, resumo, metadados e blocos | Criar / editar no idioma. Retornar ID estável / nova revisão; falhar se a base avançou. |
| `submitForReview` / `approve` | Post, idioma, revisão esperada e estado de partida | Submeter / aprovar aquela revisão: `draft → review → approved`. Registrar decisão, sem mudar a publicação. |
| `requestTranslation` | Post, idioma e revisão de origem, idioma de destino distinto, base de destino ou ausência, versão do agente e opções de execução | Ler origem e propor no destino. Retornar a mesma operação para pedidos equivalentes. Regenerar exige intenção explícita (D04). |
| `completeTranslation` | Operação e resultado estruturado | Executor delegado com escopos atuais. Validar resultado e bases; criar proposta pendente ou obsoleta. Em reentrega autorizada, retornar a existente no estado atual. |
| `acceptProposal` / `rejectProposal` | Proposta pendente, bases esperadas e decisão | Decidir no destino; aceitar também exige ler a origem e editar o destino. Criar um único rascunho vinculado ou registrar rejeição sem revisão. |
| `publish` | Post, idioma, revisão aprovada esperada e publicação anterior esperada ou ausência | Publicar naquele idioma por comando separado. Registrar `approved → published` e trocar o ponteiro atomicamente, preservando histórico. |
| `getProposal` / `getPublished` | ID da proposta / post ou slug e idioma | Inspecionar sob permissão editorial / ler apenas a revisão publicada no idioma, sem fallback para rascunho. |

Resultados distinguem sucesso com identidade e estado, entrada inválida, acesso negado, recurso indisponível, conflito de base/estado, chave reutilizada com outro payload e proposta obsoleta. Não revelar existência, IDs ou resultado de outra organização. Uma falha transitória de persistência permite repetir a mesma intenção. Não definir códigos HTTP nesta camada.

### Concorrência, autorização e publicação (D02, D03, D05)

1. Reavaliar organização, autoria, delegação, idioma, escopos, estado e bases na execução de cada ação, inclusive antes da chamada externa, ao persistir o resultado, em reentregas e antes de devolver resultado existente. Na execução delegada vale a interseção das permissões atuais do delegante, do executor e da delegação. Fila, skill, versão ou aprovação passada não concedem acesso.
2. Serializar as escritas sobre as variantes em ordem estável, inclusive a criação do primeiro destino. Conferir revisão e estado esperados sob a mesma proteção. Se dois editores partirem da mesma base, apenas um avança; o outro deve comparar e reenviar. Uma publicação nunca substitui silenciosamente outra.
3. Ao mudar uma base, marcar propostas pendentes dependentes como obsoletas na transação da edição. Ao concluir uma operação em curso, comparar novamente as duas bases e persistir o resultado já obsoleto se divergirem. Recusar aceitação obsoleta, inclusive em corrida com edição. Não alterar decisões históricas. Na opção proposta, após aceitar, a tradução segue revisão humana independente, com origem rastreável.
4. Revalidar permissão e aprovação da revisão exata no limite da escrita. Uma revogação efetivada antes da execução impede o efeito mesmo com comando já enfileirado. Para revogação concorrente, exigir ordenação verificável com a escrita, por exemplo via versão de política protegida na transação; falhar de forma segura se não houver decisão válida (D05).

### Identidade da operação e reentrega (D04)

- **Chave lógica proposta:** organização + ator delegante + tipo de operação + post + idioma e revisão de origem + idioma de destino + versão do agente + geração. Na primeira solicitação a geração é inicial, igual nos dois canais. A tentativa do worker, o canal, o relógio e o ID de transporte não participam.
- **Payload comparável:** campos semânticos do pedido, inclusive base de destino (ausência explícita), opções e referências congeladas de instruções, skills e modelo. Comparar representação canônica validada, com defaults explícitos, sem depender da ordem das propriedades. Não recalcular a configuração de um pedido já aceito a partir de versões mutáveis.
- **Mesmo pedido:** restrição única no banco resolve a corrida. Após autorizar, distinguir criação de operação nova, recuperação da existente com payload equivalente e conflito com payload diferente. Só abrir nova operação com bases atuais. Na recuperação, devolver o estado atual sem reiniciar trabalho nem tornar atual uma base antiga. Se só a base de destino mudou, o novo payload conflita na geração inicial; pedir regeneração explícita.
- **Reentrega:** reutilizar a operação durável. Se a chamada externa se repetir após falha, o primeiro resultado válido confirmado prevalece. Limitar a uma proposta e um evento de criação por operação; não comparar a resposta variável do provedor como se fosse o payload do pedido. Falha entre as duas escritas reverte ambas e a conclusão da operação.
- **Regeneração:** ação autorizada referencia a operação anterior, informa as bases atuais e fornece um novo ID de intenção, estável nas tentativas dessa ação. Com as mesmas bases e opções, produz outra operação e pode produzir outra proposta; preserva a anterior. Uma nova revisão de origem já diferencia a chave. Não transformar conflito ou timeout em regeneração automática.

## Aceite proposto

**A01 é o primeiro teste Vitest**, contra PostgreSQL real. Preparar um post com original `en` em `E1`, tradução `pt-BR` publicada em `P1` e autoridade inicialmente válida. Usar conexões independentes e barreiras determinísticas, sem temporizações:

1. Liberar simultaneamente os pedidos equivalentes nas entradas UI e MCP, pelo mesmo ator. Observar o mesmo ID e uma operação no banco. Suspender o executor depois de ler `E1`.
2. Gravar `E2`, concluir o resultado baseado em `E1` e consultar por uma conexão nova. Exigir **uma** proposta obsoleta, vinculada a `E1` e `P1`, **um** evento de criação e nenhuma aceitação possível. `getPublished` ainda devolve `P1`.
3. Para provar revogação sem falso positivo por obsolescência, preparar uma revisão de destino válida e aprovada, solicitar publicação, revogar o escopo antes de executar e exigir negativa por autorização. Conferir ponteiro, conteúdo e histórico de publicação de `P1` intactos, sem evento de publicação adicional.

| ID | Evidência adicional exigida |
| --- | --- |
| A02 | Reentregar após falha externa, após commit sem resposta e em paralelo com outro executor. Injetar falha entre proposta e evento: nenhum dos dois persiste parcialmente. Ao recuperar, contar uma proposta e um evento mesmo com respostas externas diferentes. |
| A03 | Mesmo pedido com propriedades reordenadas converge. Mesma chave com opções diferentes conflita sem escrita. Regenerar intencionalmente com as mesmas bases cria nova operação; repetir essa regeneração não cria uma terceira. Variar ator, idioma, versão ou revisão não reutiliza a operação errada. |
| A04 | Mudar origem ou destino depois da conclusão invalida a pendente. Disputar criação do primeiro destino, edição da mesma base, dupla aceitação e publicação concorrente: apenas a transição válida vence, sem perda do histórico. Dois posts na mesma organização e idioma não publicam o mesmo slug. |
| A05 | Caminho válido: aceitar cria só rascunho; publicar antes da aprovação falha. Revisar, aprovar e publicar explicitamente atualiza apenas o idioma escolhido. Rejeitar não cria revisão. Blocos inválidos e transições fora de ordem não produzem efeitos. |
| A06 | Duas organizações usam o mesmo slug e identificadores locais sem colisão. Cruzar IDs nas leituras, comandos, reentregas e eventos não expõe nem altera dados alheios. Testar revogação também antes da conclusão e da consulta a um resultado deduplicado. |
| A07 | Executar a mesma matriz de permissões, entradas, limites, efeitos e erros nas duas entradas de aplicação (D01). Provar que o leitor documental continua sem comandos de escrita. |
| A08 | Migração, CI, leitura integral do manual e consumo por tag em projeto limpo passam pelos critérios de entrega abaixo. |

## Plano técnico e tarefas após aprovação

- [ ] Registrar decisões por ID, contratos e matriz ação × ator × idioma × estado. Justificar cada dependência e fixar versões com pnpm. Preparar Vitest local ao Scriptum e PostgreSQL descartável; manter a suíte documental independente.
- [ ] Começar por A01: confirmar falha pela ausência do comportamento, não por configuração ou conexão. Implementar o menor caminho, confirmar verde e refatorar. Repetir vermelho → verde → refatoração por cenário A02–A07. Usar dublês apenas nas fronteiras externas, nunca para provar isolamento, unicidade ou transações.
- [ ] Separar domínio e casos de uso das portas de identidade/política, persistência transacional, execução externa e telemetria. Implementar em TypeScript estrito. Limitar trabalho por execução; manter chamadas demoradas fora de HTTP e da transação. Medir latência, falhas e versão sem textos, prompts, segredos ou dados pessoais.
- [ ] No adapter PostgreSQL, incluir organização nas chaves, referências compostas, índices únicos e consultas. Proteger a variante ainda inexistente pelo post. Confirmar a operação antes da execução externa. Em outra transação, bloquear a operação e gravar juntos conclusão, proposta e evento. Verificar pelo banco os efeitos duráveis, não só os retornos dos serviços.
- [ ] **Migração:** partir de banco vazio (0.1.0 não possui tabelas). Versionar esquema inicial e histórico de aplicação; executar explicitamente, nunca no import. Verificar segunda execução sem duplicação, falha sem esquema parcial e recuperação em banco descartável. Documentar backup, restauração e reversão da aplicação sem apagar histórico.
- [ ] **CI:** Node 26 LTS, pnpm do [manifesto](../package.json), lockfile congelado, tipos, build, Vitest e serviço PostgreSQL isolado por execução. Localmente, usar Docker com `--context rootless`, porta efêmera em loopback e banco exclusivo, com limpeza ao final. Não depender de uma instância na porta padrão.
- [ ] **Manual:** atualizar em inglês [índice público](../docs/INDEX.md), contratos, configuração, exemplo ponta a ponta, erros, migração e compatibilidade. Preservar a [verificação documental](../.github/workflows/docs.yml) em job separado com leitor Morphic `v0.1.0` em checkout isolado, via stdio, sem banco. Verificar `docs_version` contra a versão do Scriptum, descoberta, busca, seções, IDs inválidos e igualdade integral de cada arquivo por ferramenta e recurso. Manter a skill funcional.
- [ ] **Entrega:** Changeset com incremento SemVer aprovado e nota em inglês; conferir que o versionamento inclui o pacote privado. Verificar exports, tipos e migrações a partir de um projeto limpo instalado com pnpm por tag Git, sem workspace, checkout irmão ou dependência do leitor. Antes da release, ensaiar com tag candidata em repositório temporário na CI. Após publicação autorizada da tag imutável `vX.Y.Z`, repetir com a URL GitHub documentada, importar, compilar e executar o exemplo contra banco vazio. Sem publicação em registro.

## Compatibilidade e aprovação

Preservar o [contrato documental](../docs/mcp.md) e as [regras de atualização](../docs/releases.md). A versão do leitor, a do pacote, a do agente e as revisões editoriais são independentes. Diferenciar no manual capacidades entregues e planejadas. Qualquer incompatibilidade requer migração explícita. A aprovação de D01–D06 e dos critérios acima precede a implementação; publicar uma versão é uma etapa posterior.
