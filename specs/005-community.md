# 005 — Contribuidores, comentários e moderação (S4)

**Situação: proposta, revisada após as governanças SA e SB sobre `d555c64`; aguardando aprovação.** Nenhum código de produção nesta entrega. Base: `main` em `6bcb3a8` (tag [v0.4.0](../CHANGELOG.md), [spec 003](003-editorial-content.md) entregue). Aplicam-se a [constituição](../constitution.md), a [arquitetura](../aicontext/arquitetura.md), o [fluxo de desenvolvimento](../aicontext/desenvolvimento.md) e as decisões aprovadas das specs [002](002-editorial-core.md#decisões-aprovadas-d-003) e [003](003-editorial-content.md#decisões-aprovadas). As dúvidas Q01–Q24 estão em [questões abertas](#questões-abertas); o texto abaixo segue a recomendação de cada uma e indica a Q quando depende dela.

## Dependências e sequência

- **S3 antes da S4.** A S3 (agentes configuráveis e execução) é a spec 004, branch `spec/agents-s3`, migração `0004_agents.sql`. Esta spec usa o número 005 e a migração `0005_community.sql`. A implementação só começa depois do merge e da tag da S3, de modo que as migrações sejam aplicadas em série (`0004` → `0005`) e a S4 parta dos contratos entregues.
- **Lista de rebase.** Antes do harness, conferir contra a S3 entregue e emendar esta spec se algo divergir:
  1. A união `PolicyAction`, `Principal`, `Context`, `TelemetryEvent`, o catálogo de eventos e a lista de `createAuthoringTools`.
  2. A **invariante 12 da S3**: leitura delegada só pelos comandos escopados à run, como emenda da invariante 11 da 003. A invariante 5 abaixo nega contexto delegado em todo comando novo, o que é compatível com ela.
  3. A **ordem de travas combinada** (ver [concorrência](#concorrência-e-travas)): os degraus da S3 (agente → agenda de agente → run → aprovação → orçamento) ficam antes de proposta/operação, e os desta spec ficam depois de taxonomia.
  4. **Créditos em propostas de agentes.** `propose_revision` e `propose_translation` da S3 produzem `Content`, então passam pela mesma validação de `credits` (R2). Aceitar a proposta revalida. Um agente não ganha poder de gerir contribuidores.
- **Números reservados.** Se a S3 precisar de mais de uma migração ou for adiada, o número desta migração muda (Q16). O migrador recusa arquivos removidos (H09), então nenhuma numeração é renomeada depois de uma tag.
- **Versão.** Supondo S3 em `0.5.0`, a S4 sai em `0.6.0` (Q16).
- **Issue [#6](https://github.com/alfredo-petri/scriptum/issues/6).** A própria issue deixa comentários e moderação de fora. Esta spec não absorve seus itens. Para os comandos novos, adota a ordem de erros fixada em teste e a tabela do que uma resposta revela (item 5), e a trava compartilhada × exclusiva (item 6). O destino dos demais itens fica na Q17; uma eventual `0.4.1` sai sem migração.

## Objetivo

Dar ao conteúdo publicado identidade pública de autoria e uma conversa moderada por idioma:

1. **Contribuidores** (*contributors* no manual): perfis públicos por organização, creditados nas revisões como os termos e distintos do autor técnico da revisão (*author* fica reservado ao autor técnico).
2. **Comentários:** discussão por post e idioma publicados, com respostas de um nível, idempotência por pedido e retirada pelo autor.
3. **Moderação:** decisões humanas explícitas com histórico só de acréscimo, denúncias sem transição automática e eliminação de dados pessoais sem reescrever as decisões.

UI e MCP aplicam os mesmos casos de uso (R9 da 003). As políticas continuam no host: a S4 só acrescenta ações à porta existente.

**Fora do escopo:**

- notas editoriais internas (Q01);
- edição de comentário (Q06);
- comentários de convidados sem identidade por pessoa (Q21);
- reações e votos;
- notificações (o host usa os eventos);
- limitação de taxa e antispam, que ficam no host;
- moderação assistida por agentes (Q14);
- servidor HTTP e UI de moderação;
- busca textual e importação de comentários.

## Linguagem e contexto (DDD)

Dois contextos com fronteira explícita. Organização e idioma estão em toda chave.

**Editorial (estendido).**

- **Contribuidor** (agregado próprio): identidade estável por organização.
  - Nome público e slug não dependem de idioma (Q09); a bio é por idioma.
  - Avatar por chave de mídia registrada e vínculo opcional a um ator do host (Q11).
  - Estados: `active`, `archived` e `erased` (dados pessoais apagados, ID preservado).
  - Slug e chave do avatar são escolhidos pelo host. O manual orienta: o slug é público e costuma derivar do nome (o host pode usar pseudônimo); a chave do avatar não pode conter dados pessoais (R2 da 003); depois de `eraseContributor`, o host apaga o arquivo no próprio storage, e o Scriptum mantém só a linha da mídia.
- **Crédito:** par `(contributorId, role)` atribuído na revisão, em ordem, como conteúdo imutável (Q08). O papel vem de `creditRoles` (Q10).
- **Autoria técnica** (já existe): `author_id` da revisão, ator das transições e quem decidiu propostas. Créditos e autoria técnica nunca são derivados um do outro.

**Comunidade (novo).**

- **Discussão** (`CommentThread`): uma por post e idioma, `open` ou `closed`. Ausente equivale a aberta; no upgrade, as publicações existentes ganham discussão fechada (Q18).
- **Comentário** (agregado): pertence a uma discussão e guarda:
  - autor (ator do contexto, uma pessoa, Q21), nome de exibição, corpo em texto puro (Q02) e pai opcional (Q05);
  - `onRevisionId` (revisão publicada no momento) e estado de moderação `pending`, `approved` ou `rejected`;
  - remoção, quando houver: `withdrawn` (pelo autor), `redacted` (por um moderador) ou `erased` (pelo host);
  - marca de autor apagado (`author_erased_at`), independente da remoção.
- **Decisão de moderação:** registro só de acréscimo com origem (`human` ou `policy`), moderador (nulo na origem `policy`), decisão, estado de origem e destino, motivo e nota.
- **Denúncia:** sinal de um leitor sobre um comentário, com identidade própria (`report_id`), única por denunciante enquanto ele não for apagado, e sem efeito sobre o estado.

**Visível publicamente** = comentário `approved`, sem remoção, cujo pai (se houver) é visível ou removido (Q22), numa discussão cujo post tem publicação corrente no idioma.

## Invariantes

1. Organização em toda chave, leitura, efeito e evento. ID alheio se comporta como desconhecido (`not_found`).
2. **Autoria vem do contexto.** O autor do comentário, quem decide, quem denuncia, quem retira e quem cria o contribuidor são sempre o ator autenticado. Não existe campo de autor na entrada: propriedade desconhecida resulta em `invalid_input`. O host passa um ator por pessoa (Q21).
3. **Isolamento por idioma.** Um comentário pertence a um post e a um idioma. Listagens, fila, decisões e denúncias exigem a ação de política no idioma do comentário. Nada aparece em outro idioma, nem por fallback.
4. Comentário público só existe sobre uma publicação corrente. `unpublish` oculta a discussão sem apagá-la, e republicar a devolve.
5. Decisões de moderação, gestão de discussão e gestão de contribuidores exigem ator `human` sem delegação (D05). Contexto delegado recebe `access_denied` em todo comando novo, leitura ou escrita (invariante 11 da 003 e invariante 12 da S3).
6. **Histórico só de acréscimo.** Decisões e denúncias nunca sofrem `DELETE`. Os únicos `UPDATE` permitidos são anular `note` (remoção) e anular `reporter_id` (eliminação). Cada decisão parte de um estado esperado; entre decisões concorrentes sobre a mesma base, só uma vence.
7. **Nenhuma transição automática.** Denúncias, limiares, relógio e agentes não mudam o estado de moderação. Toda transição tem decisão humana registrada (`origin = human`, `actor_id` não nulo). A única exceção é o estado inicial `approved` concedido por `comment.publish` (Q04), registrado como decisão `origin = policy` com `actor_id` **nulo**. Um `CHECK` garante `origin = 'human'` ⇔ `actor_id IS NOT NULL`. O autor já está no comentário, e a decisão não duplica o dado pessoal.
8. **Créditos são conteúdo.** São imutáveis na revisão, validados contra contribuidores ativos da organização, mudam só por novo rascunho e não herdam aprovação. Os dados pessoais do contribuidor ficam na linha dele, nunca na revisão.
9. Leituras públicas de créditos e perfis mostram só contribuidores não apagados, creditados por publicações legíveis no idioma.
10. **Remoção e eliminação são irreversíveis e preservam o histórico.**
    - **Remoção** (`withdrawn`, `redacted`, `erased`): `body`, `display_name`, `request_hash` e as `note` das decisões daquele comentário ficam `NULL`.
    - **Eliminação do autor** (`eraseCommenter`): `author_id` e `request_id` ficam `NULL` em **todos** os comentários do ator, removidos ou não, sem trocar uma remoção existente. Os não removidos passam a `erased`. `reporter_id` fica `NULL` em todas as denúncias do ator.
    - Linhas, IDs, estados, decisões e eventos permanecem. Nenhum comando restaura conteúdo.
11. Eventos e telemetria nunca levam corpo, nome de exibição, nome, bio ou slug de contribuidor, nota, `request_hash`, nem IDs de autor, denunciante ou moderador. Levam só IDs de recurso, idiomas, estados e códigos de motivo enumerados.
12. **Idempotência.** `createComment` é idempotente por organização, autor e `requestId` (D04 aplicada a comentários):
    - **Comentário não removido:** o mesmo payload (comparado por `request_hash`) devolve o existente com `created: false`; outro payload responde `key_conflict`.
    - **Comentário `withdrawn` ou `redacted`** (o hash já foi anulado): devolve o existente no estado atual (`created: false`, `removal`), sem comparar payload e sem recriar.
    - **Depois de `eraseCommenter`:** o vínculo autor × pedido não existe mais, e o mesmo `requestId` cria um comentário novo. É o efeito esperado da eliminação, documentado no manual: o host encerra a sessão do titular antes de apagar.
    - `reportComment` é idempotente por denunciante não apagado.

## Requisitos

### R1. Contribuidores

- `createContributor` cria a identidade com:
  - `name`;
  - `slug` (formato do slug de post, único por organização entre os não apagados);
  - `actorId?`;
  - `avatarMediaKey?` (registrada, MIME pela opção `avatarImageTypes`, padrão `image/*`);
  - a primeira bio opcional em `language`.
- `updateContributor` muda nome, slug, avatar e vínculo com `expectedVersion`. Versão diferente responde `conflict`.
- `localizeContributor` grava a bio de um idioma.
- `archiveContributor` impede novos créditos e mantém os existentes e a leitura pública.
- `eraseContributor` exige `confirm: true` e anula nome, slug, bios, avatar e vínculo. O slug fica livre, e os créditos antigos continuam apontando para o ID, fora das leituras públicas.
- `listContributors` e `getContributor` têm dois escopos, como `listTerms`:
  - `editorial` (`contributor.read`), por ID;
  - `public` (`publication.read` por publicação), por slug: só quem tem crédito numa publicação legível. Slug negado ou sem crédito publicado responde `not_found`.

### R2. Créditos na revisão

- Campo opcional `credits: { contributorId, role }[]` em `Content`, até `creditsPerRevision` (padrão 16). Cada par aparece no máximo uma vez, e a ordem é preservada.
- Validação em `createPost`, `saveDraft`, `restoreRevision`, `acknowledgeSource`, `completeTranslation`, `acceptProposal` e nas propostas da S3: contribuidor ativo na organização e papel em `creditRoles`. Restaurar ou aceitar com contribuidor arquivado ou apagado responde `invalid_input`, como termo arquivado.
- `TranslationJob.source.credits` traz os créditos da origem. O resultado da tradução os informa como qualquer campo de conteúdo, e o manual orienta copiá-los.
- `getPublished` devolve `credits` resolvidos: `{ contributorId, role, name, slug, bio }`, com a bio no idioma ou `null` e sem os apagados.
- `listPublished` aceita o filtro `contributor?` (ID exato, combinável com `category` e `tag`; o cursor guarda os filtros).
- `compareRevisions` compara `credits` depois de `terms`.

### R3. Discussões

- `setCommentThread(ctx, { postId, language, status, expectedStatus })` abre ou fecha a discussão. Discussão ausente conta como `open`. Fechar não oculta os aprovados; só impede novos comentários e respostas.

### R4. Comentários

- `createComment(ctx, { postId, language, requestId, parentId?, body, displayName })`:
  - **Pré-condições:** publicação corrente no idioma e discussão aberta. O pai, se houver, é de primeiro nível, da mesma discussão e publicamente visível.
  - **Teto de pendentes:** no máximo `commentsPerAuthorPending` comentários `pending` não removidos por autor na organização; acima disso, `conflict` (Q23).
  - **Corpo** (Q02): texto puro de até `commentBody` caracteres, normalizado em NFC, sem espaços nas pontas e sem caracteres de controle além de `\n`.
  - **Estado inicial:** `approved` se a política conceder `comment.publish`, e `pending` caso contrário. A decisão sobre `comment.publish` é pedida **na mesma tentativa** que `comment.create` e `publication.read`, com a mesma `policyVersion`, e conferida sob a versão travada. Versão divergente refaz as três decisões, até três vezes (D05). Uma revogação de `comment.publish` confirmada antes da escrita resulta em `pending`.
  - **Persistência:** grava `onRevisionId` e `request_hash` (SHA-256 do payload canônico).
  - **Retorno:** `{ commentId, state, created, removal }`. O retry segue a invariante 12.
- `withdrawComment(ctx, { commentId, confirm: true })`: só o autor retira o próprio comentário, mesmo sem `comment.create` (Q12). Não removido passa a `withdrawn`; já removido responde `conflict`.
- **Visão pública de um comentário:** `commentId`, `parentId`, `displayName`, `body`, `createdAt`, `approvedAt`, `onRevisionId` e `mine` (o ator do contexto é o autor; sempre falso para autor apagado). Nunca `authorId` (Q24). Removidos com respostas visíveis aparecem como marcadores (`removed: true`, sem corpo nem nome).
- `listComments(ctx, { postId, language, cursor?, limit? })`: só visíveis e marcadores, ordem `(first_approved_at, comment_id)` ascendente, cursor opaco vinculado à organização, ao post e ao idioma.
  - **Garantia** (a mesma da R8 da 003 e de `listPublished`): um item visível durante toda a paginação aparece exatamente uma vez. Um item aprovado, rejeitado ou removido no meio pode aparecer ou faltar, e o evento correspondente informa. Ocultar e reaprovar mantém `first_approved_at`.
- `listMyComments(ctx, { postId?, language?, cursor?, limit? })`: os comentários do próprio autor, inclusive pendentes e rejeitados, sem notas nem motivos. Paginado por `(created_at, id)` e sem ação de política (Q19). Post desconhecido resulta em lista vazia.

### R5. Moderação

- `moderateComment(ctx, { commentId, expectedState, decision, reason?, note? })`:
  - `approve` vai de `pending` ou `rejected` para `approved`, e `reject` vai de `pending` ou `approved` para `rejected`.
  - `reason` é obrigatório em `reject`: `spam | abuse | off_topic | personal_data | legal | other`.
  - `note` é privada, até `moderationNote` caracteres.
  - Estado diferente do esperado, ou comentário removido, responde `conflict`.
  - A primeira aprovação grava `first_approved_at`.
- `redactComment(ctx, { commentId, reason, confirm: true })`: remoção `redacted` e decisão `redact` (`origin = human`). É irreversível.
- `listModerationQueue(ctx, { language, state?, reported?, cursor?, limit? })`:
  - padrão `pending`; `reported: true` filtra comentários com ao menos uma denúncia;
  - ordem estável `(created_at, comment_id)` ascendente, com cursor vinculado à organização, ao idioma e aos filtros, e a mesma garantia fraca de `listComments` (um comentário que muda de estado no meio pode aparecer ou faltar);
  - cada item traz corpo, nome, contagem de denúncias e motivos agregados, nunca denunciantes;
  - a contagem é informação, não chave de ordem, para não instabilizar o cursor.
- `getCommentHistory(ctx, { commentId })`: estado, remoção, se o autor foi apagado, decisões em ordem (origem, moderador ou `null`, decisão, origem e destino, motivo, nota se não anulada, instante) e denúncias por motivo.

### R6. Denúncias

- `reportComment(ctx, { commentId, reason })`: só sobre um comentário visível, com os motivos de `reject`. Repetir pelo mesmo ator devolve `{ reportId, created: false }`. Nunca muda o estado (Q13).

### R7. Eliminação de dados pessoais

- Chamada confiável do host, sem contexto: `eraseCommenter({ organizationId, actorId, limit? })`. Aplica a invariante 10 em lotes, em ordem de ID:
  - anula `author_id` e `request_id` de **todos** os comentários do ator e grava `author_erased_at`;
  - os não removidos passam a `erased` (com corpo, nome e hash anulados); `withdrawn` e `redacted` mantêm a remoção;
  - anula `reporter_id` das denúncias do ator.
  - **Retorno:** `{ comments, reports, remaining }`. Repetir sem pendências não gera efeito nem evento.
- Decisões não mudam. As de origem `policy` já não guardam ator (invariante 7). As de origem `human` guardam moderadores, que são atores do host sob outra base legal (Q07). Se o ator apagado também moderou, essas decisões ficam e o manual explica.
- `eraseContributor` (R1) cobre contribuidores.

### R8. Políticas e paridade

- **Ações novas** (todas recebem `postId` quando conhecido; nenhuma mudança na porta, Q12):

  | Ação | Idioma pedido |
  | --- | --- |
  | `contributor.manage` | `*` para identidade, arquivamento e eliminação; o idioma da bio em `localizeContributor` |
  | `contributor.read` | idioma da leitura |
  | `comment.create` | idioma do comentário |
  | `comment.publish` | idioma do comentário |
  | `comment.read` | idioma do comentário |
  | `comment.report` | idioma do comentário |
  | `comment.moderate` | idioma do comentário |

- **Políticas permissivas:** `() => true` passa a conceder as sete ações, inclusive `comment.publish`, que dispensa a moderação prévia. O quickstart lista ações explícitas, e as notas de release mandam revisar.
- **Paridade:** toda operação com contexto entra nas duas entradas e na matriz A07/C06/C12, com prova de mutação. `eraseCommenter` fica fora da matriz, com teste próprio.
- **Ferramentas MCP:**
  - 17 novas: `create_contributor`, `update_contributor`, `localize_contributor`, `archive_contributor`, `erase_contributor`, `list_contributors`, `get_contributor`, `set_comment_thread`, `create_comment`, `withdraw_comment`, `list_comments`, `list_my_comments`, `report_comment`, `moderate_comment`, `redact_comment`, `list_moderation_queue` e `get_comment_history`.
  - Destrutivas: `erase_contributor`, `redact_comment` e `withdraw_comment` exigem `confirm: true` na entrada e levam a anotação `destructiveHint: true`. As leituras levam `readOnlyHint`.
  - **Aviso de upgrade:** `createAuthoringTools` devolve todas as definições, então um host que monta a lista inteira passa a expor as 17 ferramentas sem mudar código. Filtre pelo nome antes de atualizar (notas de release e `mcp.md`). O MCP documental continua somente leitura.

## Contratos de aplicação

Mesmas regras das specs 002 e 003: contexto confiável separado do payload, validação no servidor, `Result` com os códigos existentes (nenhum código novo), propriedades desconhecidas recusadas, sem HTTP. “Humano ou agente” significa contexto sem `delegationId`.

| Comando | Ator | Política (idioma) | Estado exigido / efeito | Retorno | Erros específicos |
| --- | --- | --- | --- | --- | --- |
| `createContributor` | humano | `contributor.manage` (`*`; com bio, também no idioma) | Cria contribuidor `active`, `version = 1` | `{ contributorId, version }` | `conflict` (slug ou `actorId` em uso); `invalid_input` (mídia) |
| `updateContributor` | humano | `contributor.manage` (`*`) | Não apagado, versão esperada | `{ contributorId, version }` | `conflict` (versão, slug, `actorId`, apagado) |
| `localizeContributor` | humano | `contributor.manage` (idioma) | Não apagado; grava a bio | `{ contributorId, language }` | `conflict` (apagado) |
| `archiveContributor` | humano | `contributor.manage` (`*`) | `active → archived`; idempotente | `{ contributorId, archived }` | — |
| `eraseContributor` | humano | `contributor.manage` (`*`) | `confirm`; `→ erased` | `{ contributorId }` | `invalid_input` (sem `confirm`); `conflict` (já apagado) |
| `listContributors` | humano ou agente | editorial: `contributor.read`; público: `publication.read` por item | Público só com crédito publicado legível | `{ items, cursor }` | — |
| `getContributor` | humano ou agente | editorial por ID: `contributor.read`; público por slug: `publication.read` | Idem | perfil (editorial: com `actorId`, `state` e `version`) | `not_found` |
| `setCommentThread` | humano | `comment.moderate` (idioma, `postId`) | Status esperado | `{ postId, language, status }` | `conflict` (status) |
| `createComment` | humano | `comment.create` + `publication.read`; `comment.publish` decide o estado inicial | Publicação, discussão aberta, pai visível de primeiro nível, teto de pendentes | `{ commentId, state, created, removal }` | `not_found` (sem publicação); `conflict` (fechada, pai, teto); `key_conflict` |
| `withdrawComment` | humano, autor | nenhuma (Q12) | `confirm`; não removido `→ withdrawn` | `{ commentId, removal }` | `access_denied` (não é o autor); `conflict` (removido) |
| `listComments` | humano ou agente | `comment.read` + `publication.read` (idioma, `postId`) | Visíveis e marcadores | `{ items, cursor }` | `not_found` (sem publicação) |
| `listMyComments` | humano | nenhuma (Q19) | Só os próprios | `{ items, cursor }` | — |
| `reportComment` | humano | `comment.report` | Comentário visível | `{ reportId, created }` | `conflict` (não visível) |
| `moderateComment` | humano | `comment.moderate` | Estado esperado, não removido | `{ commentId, decisionId, state }` | `conflict`; `invalid_input` (motivo) |
| `redactComment` | humano | `comment.moderate` | `confirm`, não removido `→ redacted` | `{ commentId, decisionId }` | `invalid_input` (sem `confirm`); `conflict` |
| `listModerationQueue` | humano ou agente | `comment.moderate` (idioma) | Filtros e cursor estáveis | `{ items, cursor }` | — |
| `getCommentHistory` | humano ou agente | `comment.moderate` | — | histórico (R5) | — |
| `eraseCommenter` | host (sem contexto) | — | Lote; idempotente | `{ comments, reports, remaining }` | `invalid_input` (limite) |

Os comandos de conteúdo existentes aceitam `credits` sem ação nova: atribuir crédito é editar a revisão. `getPublished`, `listPublished`, `compareRevisions` e `getTranslationJob` são estendidos conforme R2.

### Ordem de verificações por comando

Padrão documentado: contexto → entrada → exigência de humano ou de ausência de delegação → política → busca e estado. Linhas concretas, cada uma fixada em teste nas duas entradas (M09):

| Comando | Ordem |
| --- | --- |
| `createContributor`, `listContributors`, `listModerationQueue` | padrão |
| `getContributor` editorial | padrão (política antes da busca) |
| `getContributor` público | contexto → entrada → delegação → resolver slug → política → `not_found` se negado ou sem crédito |
| `updateContributor`, `localizeContributor`, `archiveContributor`, `eraseContributor` | contexto → entrada (inclusive `confirm`) → humano → **busca do contribuidor** → política → estado |
| `setCommentThread`, `createComment`, `listComments` | padrão: política com o `postId` informado, depois busca da publicação e estado |
| `withdrawComment` | contexto → entrada (`confirm`) → humano → **busca** → autoria (`access_denied`) → estado |
| `reportComment`, `moderateComment`, `redactComment`, `getCommentHistory` | contexto → entrada → humano (exceto leitura) → **busca** → política no idioma e post do comentário → estado |
| `listMyComments` | contexto → entrada → humano → leitura filtrada pelo autor |

### O que uma resposta revela

| Comando | ID desconhecido, ator autorizado | Existente, idioma negado ou não autor | Contexto delegado |
| --- | --- | --- | --- |
| `updateContributor`, `localizeContributor`, `archiveContributor`, `eraseContributor` | `not_found` | `access_denied` | `access_denied` |
| `getContributor` editorial, `setCommentThread`, `createComment`, `listComments` | `not_found` | `access_denied` (política antes da busca) | `access_denied` |
| `getContributor` público | `not_found` | `not_found` (negado = desconhecido) | `access_denied` |
| `withdrawComment` | `not_found` | `access_denied` (não autor; IDs não são segredo na organização, Q03 da 003) | `access_denied` |
| `reportComment`, `moderateComment`, `redactComment`, `getCommentHistory` | `not_found` | `access_denied`, sem post nem idioma na mensagem | `access_denied` |
| `listMyComments` | lista vazia | — | `access_denied` |

### Opções e limites propostos (configuráveis)

Opções:

- `creditRoles`: padrão `["author", "editor", "translator", "illustrator", "photographer", "reviewer"]`, slugs `a-z` e hífens (Q10).
- `avatarImageTypes`: padrão `["image/*"]`.

Limites:

| Limite | Padrão |
| --- | --- |
| `contributorName` | 200 caracteres |
| `contributorBio` | 2.000 caracteres |
| `creditsPerRevision` | 16 |
| `commentBody` | 5.000 caracteres |
| `displayName` | 100 caracteres |
| `moderationNote` | 1.000 caracteres |
| `commentsPerAuthorPending` | 20 (Q23) |
| Páginas | `pageSize` |

## Eventos

Gravados na mesma transação, pelo contador de entrega existente. Só identificadores, idiomas, estados e códigos (invariante 11). O slug de contribuidor fica fora, porque é derivado de nome pessoal e o log não se apaga.

| Evento | Dados |
| --- | --- |
| `contributor.created` / `updated` / `localized` / `archived` / `erased` | `contributorId` (+ `language` em `localized`) |
| `comment.thread_changed` | `postId`, `language`, `status` |
| `comment.created` | `commentId`, `postId`, `language`, `parentId`, `state` |
| `comment.moderated` | `commentId`, `postId`, `language`, `decisionId`, `from`, `to`, `reason` |
| `comment.removed` | `commentId`, `postId`, `language`, `removal` (só quando a remoção muda) |

Pela Q20 (a + d), denúncias não emitem evento; a fila serve aos moderadores. `publication.published` não muda. O manual orienta invalidar a página do contribuidor em `publication.*` e `contributor.*`, e a discussão em `comment.*`.

## Concorrência e travas

**Ordem combinada com a S3** (conferida no rebase):

política (compartilhada) → post → agente → agenda de agente → run → aprovação → orçamento → agendamento de publicação ou proposta/operação → taxonomia → **contribuidores** → **discussão** → **pendentes do autor** → **comentário** (pai) → contador de eventos.

Nenhum comando trava depois do primeiro evento.

- **Contribuidores:** trava consultiva por organização (`scriptum.contributors:<org>`), compartilhada para quem atribui créditos e exclusiva para criar, mudar slug ou vínculo, arquivar e apagar (Q15, item 6 da issue #6).
- **`createComment`:**
  1. Post em `FOR SHARE`: lê uma publicação estável e só disputa com `publish` e `unpublish`.
  2. Discussão por `INSERT … ON CONFLICT DO NOTHING` e depois `SELECT … FOR SHARE`, para que comentários não se serializem entre si.
  3. Pai em `FOR SHARE`.
  4. Contagem de pendentes do autor sob uma trava consultiva exclusiva por organização e autor (`scriptum.pending:<org>:<author>`). Ela só serializa pedidos do mesmo autor e impede que pedidos simultâneos ultrapassem o teto.
- **`setCommentThread`:** política → post `FOR SHARE` → discussão `FOR UPDATE` (cria se ausente).
- **Comandos sobre um comentário:** `moderateComment`, `redactComment` e `withdrawComment` seguem política → comentário `FOR UPDATE`, sem travar o post.
- **`reportComment`:** política → comentário `FOR SHARE`, sem travar o post. **Corrida aceita:** uma denúncia concorrente com `unpublish` pode confirmar sobre um post recém-retirado. É inofensiva (sem efeito público) e fica documentada.
- **`eraseCommenter`:** comentários do ator em ordem de ID → denúncias → contador.
- **Corridas com dono definido:**
  - duas decisões com o mesmo estado esperado;
  - decisão × retirada;
  - resposta × rejeição do pai;
  - criação × `unpublish` e × fechamento;
  - atribuição × arquivamento;
  - dois `createComment` com o mesmo `requestId` (restrição única);
  - criação × revogação de `comment.publish`.

## Migração `0005_community.sql` e compatibilidade

Pré-requisito: `0004` aplicada. A migração é aditiva. Meta: escritores da versão anterior seguem online (P17).

| Objeto | Definição | Proteção |
| --- | --- | --- |
| `scriptum_contributors` | `organization_id`, `id`, `name?`, `slug?`, `actor_id?`, `avatar_media_key?` (FK composta para `scriptum_media`), `state` (`active`, `archived`, `erased`), `version`, `created_by`, `created_at` | Únicos parciais `(org, slug)` e `(org, actor_id)` com valor não nulo; `CHECK`: campos pessoais nulos ⇔ `erased` |
| `scriptum_contributor_bios` | PK `(org, contributor_id, language)` | Linhas apagadas em `erase`: são dados pessoais, não histórico |
| `scriptum_revision_credits` | `(org, revision_id, contributor_id, role, ordinal)`, PK `(org, revision_id, contributor_id, role)`; índice por contribuidor | Gatilho contra `UPDATE` e `DELETE`. Inserção tardia por SQL manual: mesma limitação do item 7 da issue #6 |
| `scriptum_comment_threads` | PK `(org, post_id, language)`, `status`, FK post | Na Q18 (d), a migração insere `closed` para cada par com publicação corrente |
| `scriptum_comments` | `id`, `post_id`, `language`, `parent_id?` (FK composta), `author_id?`, `author_erased_at?`, `request_id?`, `request_hash?`, `display_name?`, `body?`, `state`, `on_revision_id` (FK), `created_at`, `first_approved_at?`, `removal?`, `removed_at?` | Único `(org, author_id, request_id)` (nulos não colidem). `CHECK`: `author_id IS NULL` ⇔ `author_erased_at IS NOT NULL` ⇔ `request_id IS NULL`; `removal IS NOT NULL` ⇒ `body`, `display_name` e `request_hash` nulos. Gatilho permite só: `state`; `first_approved_at` de nulo para valor; remoção (de nulo para valor, nunca o inverso nem a troca); anulação de autor e pedido |
| `scriptum_comment_decisions` | `id`, `comment_id`, `origin` (`human`, `policy`), `actor_id?`, `decision` (`approve`, `reject`, `redact`), `from_state`, `to_state`, `reason?`, `note?`, `created_at` | `CHECK (origin = 'human') = (actor_id IS NOT NULL)`; gatilho recusa `DELETE` e todo `UPDATE` além de anular `note` |
| `scriptum_comment_reports` | PK `(org, id)` (`report_id`), `comment_id`, `reporter_id?`, `reason`, `created_at` | Único parcial `(org, comment_id, reporter_id) WHERE reporter_id IS NOT NULL`; `reporter_id` nulo é o marcador de eliminação; gatilho recusa `DELETE` e todo `UPDATE` além de anular `reporter_id` |
| Índices | Público: `(org, post_id, language, first_approved_at, id)` com `state = 'approved' AND removal IS NULL`. Fila: `(org, language, state, created_at, id)`. Meus: `(org, author_id, created_at, id)`. Pendentes por autor: parcial com `state = 'pending' AND removal IS NULL` | — |

- **Dados existentes:** nenhuma reescrita. Revisões antigas ficam sem créditos. Pela Q18 (d), as discussões das publicações existentes nascem fechadas, e as publicações novas, abertas. Publicações feitas por escritores antigos depois do commit da migração ganham discussão implícita aberta: o manual manda revisar a política (`comment.create`) antes de liberar.
- **API:** `Content.credits`, as visões, `PolicyAction` e os eventos crescem de forma aditiva. `switch` exaustivo precisa tratar os novos valores. Implementações próprias de `StoreTransaction` ganham primitivas, listadas nas notas. Clientes antigos não preservam `credits` em novos rascunhos.
- **Rollout:**
  - **0.5 → 0.6:** escritores 0.5.0 seguem online. Uma instância 0.5.0 que migra na partida é recusada depois da `0005`, como na 0.4.0.
  - **0.4 → 0.6:** o migrador 0.6.0 aplica `0004` e `0005` na mesma transação (travas mantidas até o fim, conforme o manual de operações). Escritores 0.4.0 seguem online se a `0004` permitir (G14 da S3).

## Aceite

Todos os testes rodam contra PostgreSQL real (16 e 18 na CI), com conexões independentes e barreiras determinísticas, sem temporizações. Os efeitos são verificados no banco. Os arquivos seguem o padrão `test/m*-*.test.ts`. M01–M14 formam o gate; M15 é informativo.

| ID | Evidência |
| --- | --- |
| M01 | **Primeiro teste: autoria, isolamento e histórico.**<br>**Montagem:** organizações A e B com o mesmo slug, posts publicados em `en` e `pt-BR`, política por ator, ação e idioma.<br>**Autoria e visibilidade:** a primeira asserção é `expect(scriptum).toHaveProperty("createComment")`, para o vermelho ser de asserção. O leitor L comenta em `pt-BR` em A: o comentário nasce `pending`, com `author_id = L` no banco, e um payload com `authorId` resulta em `invalid_input` sem linha. O comentário fica fora de `listComments` em `pt-BR` e em `en`, e fora da organização B.<br>**Moderação:** M_en (só `comment.moderate` em `en`) recebe `access_denied`. M_pt e M_pt2 decidem em paralelo com `expectedState: pending`, liberados por uma **barreira** depois de ler a versão de política: uma decisão grava (`origin = human`, `actor_id = M_pt`), a outra recebe `conflict`. O histórico tem exatamente uma decisão, e o comentário passa a aparecer só em `pt-BR` de A.<br>**Integridade:** `UPDATE` e `DELETE` diretos na decisão falham. O ID usado na organização B responde `not_found`. |
| M02 | Créditos: atribuição em `saveDraft`, imutável no banco e distinta de `author_id`. Contribuidor arquivado, apagado ou de outra organização é recusado sem efeito; par repetido e papel fora de `creditRoles` resultam em `invalid_input`. `getTranslationJob` devolve `source.credits`; tradução copia e aceite valida. `getPublished` resolve créditos com bio ou `null`; `listPublished` filtra por `contributor`; `compareRevisions` mostra `credits`. Aprovação não é herdada. |
| M03 | Perfis: slug único por organização e livre depois de `erase`; mesmo slug em duas organizações. `updateContributor` com versão antiga resulta em `conflict`. `getContributor` público só para quem tem crédito em publicação legível no idioma; antes da publicação e depois de `unpublish`, `not_found`. `erase` sem `confirm` resulta em `invalid_input`; com `confirm`, colunas pessoais e bios nulas, créditos fora das leituras públicas e revisões intactas. |
| M04 | Criação de comentário: sem publicação, `not_found`; discussão fechada, pai rejeitado, pai de segundo nível ou teto de pendentes, `conflict`. `comment.publish` produz `approved` com decisão `origin = policy` e `actor_id` nulo. Dois `createComment` concorrentes com o mesmo `requestId` geram uma linha; payload diferente resulta em `key_conflict`. Retry depois de `withdrawn` devolve o existente com `removal` e sem nova linha; retry depois de `eraseCommenter` cria um comentário novo. Limites e caracteres de controle resultam em `invalid_input` sem efeito. `listMyComments` pagina só os próprios. |
| M05 | Moderação sob concorrência, com barreiras: decisão × retirada nas duas ordens; resposta × rejeição do pai; `createComment` × `unpublish` e × fechamento; criação × atribuição de créditos × `archiveContributor`. Revogação de `comment.moderate` entre a decisão e a escrita leva a nova decisão e negativa, sem efeito. Revogação de `comment.publish` confirmada entre a decisão e a escrita de `createComment` leva a nova tentativa e estado `pending`. `redactComment` anula corpo, nome, hash e notas e grava a decisão `redact`. |
| M06 | Listagem pública: ordem `(first_approved_at, id)`; rejeitar retira o item e reaprovar o devolve na mesma posição; marcadores só para removidos com respostas visíveis; respostas de pai rejeitado ficam ocultas e voltam com a reaprovação (Q22); `unpublish` faz a listagem responder `not_found`, e republicar a devolve; cursor de outro post, idioma ou organização resulta em `invalid_input`.<br>**Caso concorrente com barreira:** uma aprovação lê o relógio e pausa antes do commit; o leitor pagina além do instante; a aprovação confirma; o leitor termina. Itens visíveis durante toda a paginação aparecem exatamente uma vez; o aprovado pode faltar, e `listEvents` entrega `comment.moderated`. O mesmo caso vale para a fila de moderação. |
| M07 | Privacidade: um comentário aprovado por `comment.publish`, um `withdrawn`, um `redacted` com nota e um pendente do mesmo ator L; dois denunciantes D1 e D2 no mesmo comentário. Depois de `eraseCommenter(L)`, `eraseCommenter(D1)` e `eraseCommenter(D2)`, em lotes com `remaining`:<br>**Ator apagado:** `author_id` e `request_id` nulos nos quatro comentários; `withdrawn` e `redacted` mantêm a remoção; os outros passam a `erased`.<br>**Denúncias:** duas linhas com `reporter_id` nulo e contagem preservada.<br>**Varredura de todas as tabelas `scriptum_`:** não acha o ID de L, D1 ou D2 (inclusive em `scriptum_comment_decisions.actor_id`, pois L não moderou), nem corpo, nome, nota ou `request_hash` de comentários removidos.<br>**Eventos e telemetria:** varridos pelos mesmos valores.<br>**Repetição:** sem efeito nem evento novo. |
| M08 | Denúncias: idempotentes por denunciante não apagado; nunca mudam o estado; sem evento (Q20 d); a fila filtra `reported` e não expõe denunciantes; denunciar comentário não visível resulta em `conflict`. |
| M09 | Ordem de verificações e tabela de revelação: cada linha das duas tabelas fixada nas duas entradas. |
| M10 | Contexto delegado recebe `access_denied` em todos os comandos novos, inclusive leituras. Agente não delegado lê `listComments`, `listModerationQueue` e `getCommentHistory` quando a política permite, e recebe `access_denied` em toda escrita. |
| M11 | Paridade UI × MCP com prova de mutação; `eraseCommenter` fora da matriz; ferramentas destrutivas com `confirm` e `destructiveHint`; MCP documental sem escrita. |
| M12 | Migração com oráculo: o esquema resultante tem paridade Drizzle e é idêntico ao de uma instalação em banco vazio (comparação do catálogo), e os dados semeados ficam inalterados (checksums por tabela). Rollouts 0.5 → 0.6 com escritor concorrente e 0.4 → 0.6 (`0004` + `0005`). Falha sem esquema parcial. Discussões fechadas criadas para as publicações existentes (Q18 d). Todos os gatilhos e `CHECK` exercitados. |
| M13 | **Asserção de travas:** um vigia registra a ordem de aquisição em cada comando novo e nos existentes que atribuem créditos e falha em qualquer inversão da ordem combinada. Com barreiras, sem impasse: atribuição × `archiveContributor`; termos e créditos × `moveTerm`; `unpublish` e `advancePolicyVersion` concluem durante uma rajada de `createComment` concorrentes na mesma organização, e nenhuma escrita autorizada antes do avanço confirma depois dele. |
| M14 | Entrega: CI (16 e 18), `check:dist`, leitura integral do manual via MCP, `check:consumer` com o quickstart atualizado (créditos e um comentário moderado). |
| M15 | **Medição informativa, fora do gate:** rajada de 200 `createComment` concorrentes numa organização, medindo p95 e p99 de `durationMs` de `saveDraft` na mesma organização contra a linha de base sem rajada, na CI com PostgreSQL 18. O resultado vai para o PR e alimenta o limiar da Q20. |

## Plano TDD e tarefas

1. **Aprovação:** responder Q01–Q24. Nenhuma dependência nova prevista; se surgir, fixar versão exata antes de instalar.
2. **Pré-condição:** S3 com merge e tag. Rebase e [lista de rebase](#dependências-e-sequência); emenda aqui se algo divergir.
3. **Harness, antes do M01:** fixtures de duas organizações com posts publicados em `en` e `pt-BR`, política tabelada por ator, ação e idioma, ajudante de barreira e vigia de travas, validados em `test/harness.test.ts`. Depois, o esqueleto: tipos, ações, assinaturas e ferramentas, sem comportamento.
4. **M01**, com o vermelho pela asserção descrita (`TypeError`, import, conexão ou migração ausente não contam), depois verde e refatoração.
5. **M09 e M10 logo depois do M01**, para fixar ordem de erros e negação delegada antes de ampliar a superfície.
6. Depois M04, M05, M06, M08, M07 (comentários e privacidade), M02, M03 (contribuidores) e M13, um por vez, sempre com vermelho pelo motivo certo.
7. **Arquitetura:**
   - domínio em `src/core` (`community.ts` para estados e transições de comentário; créditos junto da validação de conteúdo);
   - portas sem mudança; primitivas novas em `StoreTransaction`; SQL só no adapter;
   - política fora da transação, ordem de travas combinada, eventos por último.
8. **Paridade e migração:** M11 e M12; H08 e P06 estendidos às tabelas novas. M15 roda e é registrado.
9. **Manual em inglês**, servido 100% pelo leitor (`pnpm test:docs`):
   - Terminologia: *contributor* e *credit* para autoria pública; *author* só para o autor técnico; *commenter* para quem comenta.
   - Novo `docs/community.md`: contribuidores, créditos, slug e avatar no host, comentários, moderação, privacidade, eliminação e retry depois dela.
   - Atualizar `INDEX`, `reference` (comandos, retornos, ações, limites, eventos, ordem de erros, tabela de revelação, ferramentas MCP), `publishing`, `editorial`, `agents` (`source.credits`), `operations` (travas, contenção, `eraseCommenter` em lotes, upgrade para `0005`), `releases` (aviso das 17 ferramentas, políticas permissivas, discussões fechadas no upgrade), `quickstart`, `mcp` e a skill.
10. **Entrega:** Changeset (`0.6.0`, Q16), `dist/` em todo commit que muda `src/`, data no `CHANGELOG`, tag após revisão independente e CI.
11. **Contexto interno:** decisões por ID em `aicontext/arquitetura.md` e no índice, na mesma entrega.

## Riscos

| Risco | Efeito | Mitigação |
| --- | --- | --- |
| A S3 muda contratos compartilhados | Retrabalho no rebase | Lista de rebase; emenda antes de codificar |
| A S3 atrasa ou usa mais de uma migração | O número `0005` muda | Q16; o número só é fixado no rebase |
| Volume de comentários contra o contador de eventos | Escritas editoriais mais lentas sob tráfego público | Q20 (a + d), M13 (sem impasse) e M15 (medição); limiar objetivo para (b) ou (c) |
| Abuso e spam | Fila inundada | Moderação prévia, teto de pendentes, `requestId`, limites; limitação de taxa e captcha no host |
| Dados pessoais em comentários, notas, hashes e nomes | Obrigação de apagar sem perder auditoria | Invariante 10, R7, M07 com varredura |
| Política permissiva concede `comment.publish` ou o host monta todas as ferramentas | Publicação sem moderação ou ferramentas expostas no upgrade | Notas de release, quickstart explícito, aviso em `mcp.md` |
| Ator compartilhado (por exemplo `public-site`) usado para comentar | Autoria, idempotência, teto e eliminação misturam pessoas | Q21; manual exige ator por pessoa |
| Conflito em `aicontext/INDEX.md` e na regra de travas com a S3 | Merge manual | Resolver no rebase |
| Inserção tardia em `scriptum_revision_credits` por SQL | Créditos mudam numa revisão existente | Mesma decisão do item 7 da issue #6 |

## Questões abertas

A coluna **Emenda** indica quando a escolha altera spec ou decisão aprovada.

| ID | Dúvida | Opções | Impacto | Emenda | Recomendação |
| --- | --- | --- | --- | --- | --- |
| Q01 | Alcance de “comentários” | (a) só públicos, sobre publicações; (b) também notas editoriais internas; (c) só notas | (b) dobra modelo e testes; (c) não atende moderação pública | Não | (a) |
| Q02 | Formato do corpo | (a) texto puro normalizado; (b) subconjunto do registro de blocos; (c) Markdown | (b) mais superfície de XSS; (c) parser e sanitização no host | Não | (a) |
| Q03 | Nome exibido de quem comenta | (a) `displayName` informado pelo host a partir da sessão, apagável; (b) nenhum nome no Scriptum, o host resolve pelo `authorId`; (c) perfil de comentarista persistido | (b) exige expor ou mapear `authorId` em cada leitura (ver Q24); (c) mais dados pessoais | Não | (a) |
| Q04 | Moderação prévia | (a) `pending` por padrão, e `comment.publish` publica direto, decidido na tentativa com a versão travada; (b) opção global `pre`/`post`; (c) sempre prévia | (a) reaproveita a porta e é granular por pessoa e idioma | Não | (a) |
| Q05 | Profundidade das respostas | (a) um nível; (b) árvore até N; (c) sem respostas | (b) ordenação e marcadores complexos | Não | (a) |
| Q06 | Edição pelo autor | (a) não, retirar e comentar de novo; (b) edição versionada que volta a `pending` | (b) histórico de versões e nova moderação | Não | (a) |
| Q07 | Eliminação de dados pessoais | (a) remoção com marcador, `eraseCommenter` anulando autor, pedido e denunciante, decisões preservadas (`policy` sem ator); (b) `DELETE` físico; (c) sem chamada em lote | (b) quebra histórico, FKs e eventos; (c) sem caminho eficiente | Não | (a) |
| Q08 | Onde vivem os créditos | (a) na revisão, imutáveis, como termos; (b) no post, por idioma, fora da revisão | (b) crédito publicado diverge do revisado | Não | (a) |
| Q09 | Localização do contribuidor | (a) nome e slug sem idioma, bio por idioma; (b) tudo localizado | (b) crédito some quando falta tradução | Não | (a) |
| Q10 | Papéis de crédito | (a) enum fixo; (b) livres; (c) `creditRoles` configurável com padrão | (a) rígido; (b) sem validação | Não | (c) |
| Q11 | Vínculo contribuidor × ator | (a) sem vínculo; (b) `actorId` opcional e único, só no escopo editorial; (c) (b) mais selo em comentários | (c) acopla os contextos | Não | (b) |
| Q12 | Quem pode retirar o próprio comentário (inclusive banido) | (a) autor + `comment.create` no idioma: banido não retira; (b) porta **aditiva**: campo opcional `resourceOwnerId` em `AuthorizationRequest`, decisão do host; (c) só a autoria, sem ação de política: retirar só reduz exposição e não concede nada | (a) prende conteúdo de banido até um moderador agir; (b) campo novo e opcional, sem quebra, mas cada host precisa tratá-lo; (c) regra fixa e simples | (b) amplia a porta de forma aditiva, sem emenda de decisão | (c) |
| Q13 | Denúncias | (a) incluir, sem transição automática; (b) limiar que devolve a `pending`; (c) adiar | (b) decisão automática contraria D05 | (b) sim: D05 | (a) |
| Q14 | Agentes | (a) não delegados só leem; delegados negados; moderação assistida depois, como novo tipo de proposta da S3; (b) agentes delegados propõem moderação já na S4 | (b) cria leitura e escrita delegadas fora da run | (b) sim: **invariante 12 da S3** (emenda da invariante 11 da 003) e regras 1 e 5 da 002 | (a) |
| Q15 | Trava de créditos | (a) trava própria, compartilhada para atribuir e exclusiva para gerir; (b) reaproveitar a de taxonomia | (b) mais contenção nas escritas com termos | Não | (a) |
| Q16 | Versão e critério para dividir | (a) S4 inteira em `0.6.0`, `0005`; (b) dividir já: S4a contribuidores (`0005`, `0.6.0`) e S4b comentários (`0006`, `0.7.0`); (c) (a) com critério objetivo: dividir como em (b) se, ao fim do M06, o diff de `src/` + `migrations/` (sem `dist/` e testes) passar de 1,5× o do PR #5 (0.4.0), antes de qualquer tag | (b) mais coordenação de migrações com a S3; (c) decide com dado medido | Não | (c) |
| Q17 | Destino da issue #6 | (a) `0.4.1` **sem migração** antes da S3 com os itens 2, 3, 4, 5, 7 e 8; item 1 na S3; item 6 em monitoramento; (b) tudo na S3; (c) tudo na S4 | (a) libera S3 e S4 de pendências alheias | Não | (a), com a principal e a S3 |
| Q18 | Discussões no upgrade e por padrão | (a) aberta implícita para todas; (b) fechada por padrão, abrir por post; (c) opção global; (d) aberta implícita para publicações novas, e a migração cria `closed` para as existentes | (a) conteúdo antigo passa a aceitar comentários sem decisão; (b) atrito; (c) duplica a política; (d) migração com dados, comportamento novo só para o novo | Não | (d) |
| Q19 | Leitura dos próprios comentários | (a) `listMyComments` paginado, sem ação de política; (b) exigir `comment.read` | (b) leitor sem a ação não vê o que enviou | Não | (a), coerente com a Q12 (c) |
| Q20 | Eventos de comunidade × contador por organização | (a) eventos no contador existente; (b) sem evento em `comment.created` pendente; (c) fluxo de entrega separado; (d) sem evento em denúncias. **Limiar:** se no M15 o p95 de `saveDraft` passar de 2× a linha de base ou o p99 passar de 250 ms, adotar (b) antes da tag; (c) só em versão futura | (b) perde notificação de pendentes (a fila cobre); (c) novo cursor e tabela; (d) denúncias só pela fila | (c) sim: invariante 9 e Q18 da 003 | (a) + (d), com (b) pelo limiar |
| Q21 | Identidade de quem comenta | (a) ator do host por pessoa, obrigatório; convidados fora do escopo; (b) convidados com ID pseudônimo por sessão gerado pelo host; (c) convidados com verificação de e-mail no Scriptum | (b) idempotência, teto e eliminação por sessão, não por pessoa; (c) dados pessoais e fluxo novo | Não | (a) |
| Q22 | Respostas quando o pai é rejeitado | (a) continuam visíveis, com o pai como marcador; (b) ocultas enquanto o pai não estiver visível ou removido, sem mudar o estado delas, voltando com a reaprovação; (c) rejeitar em cascata | (a) expõe contexto de conteúdo rejeitado; (c) transição automática contra a invariante 7 | (c) sim: D05 | (b) |
| Q23 | `commentsPerAuthorPending` | (a) teto na criação (pendentes não removidos por autor e organização; acima, `conflict`), com `listMyComments` paginado; (b) só limite de página de `listMyComments`; (c) teto por discussão | (a) freio antispam simples, com trava por autor; (b) nenhum freio; (c) não limita espalhar por posts | Não | (a) |
| Q24 | Visão de leitores públicos (contexto compartilhado do site) | (a) só `displayName` e `mine`, nunca `authorId`; (b) pseudônimo estável por organização (HMAC do `authorId`) para agrupar autores; (c) expor `authorId` | (b) exige segredo e é correlacionável; (c) expõe IDs do host | Não | (a) |
