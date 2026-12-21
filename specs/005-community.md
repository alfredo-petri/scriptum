# 005 — Contribuidores, comentários e moderação (S4)

**Situação: proposta, aguardando aprovação.** Nenhum código de produção nesta entrega. Base: `main` em `6bcb3a8` (tag [v0.4.0](../CHANGELOG.md), [spec 003](003-editorial-content.md) entregue). Aplicam-se a [constituição](../constitution.md), a [arquitetura](../aicontext/arquitetura.md), o [fluxo de desenvolvimento](../aicontext/desenvolvimento.md) e as decisões aprovadas das specs [002](002-editorial-core.md#decisões-aprovadas-d-003) e [003](003-editorial-content.md#decisões-aprovadas). As dúvidas Q01–Q20 estão em [questões abertas](#questões-abertas), cada uma com alternativas e recomendação.

## Dependências e sequência

- **S3 antes da S4.** A S3 (agentes configuráveis e execução) é especificada em paralelo na spec 004, branch `spec/agents-s3`, e ocupa a migração `0004`. Esta spec usa o número 005 e a migração `0005_community.sql`. A implementação da S4 só começa depois do merge e da tag da S3. Assim, as migrações são aplicadas em série (`0004` → `0005`), e a S4 parte dos contratos já entregues.
- **Rebase de contratos.** Antes do primeiro teste, conferir contra a S3 entregue: a união `PolicyAction`, `Principal`, `Context`, o catálogo de eventos, a lista de ferramentas MCP, `TelemetryEvent` e a ordem de travas. Se a S3 mudar qualquer um deles, esta spec recebe uma emenda antes da implementação, não durante.
- **Números reservados.** Se a S3 precisar de mais de uma migração ou for adiada, o número desta migração muda (ver Q16). O migrador recusa lacunas e arquivos removidos (H09), então a numeração não é renomeada depois de publicada.
- **Versão.** Supondo S3 em `0.5.0`, a S4 sai em `0.6.0` (Q16).
- **Issue [#6](https://github.com/alfredo-petri/scriptum/issues/6).** A própria issue deixa comentários e moderação de fora. Esta spec não absorve seus itens. Para os comandos novos, adota as regras que a issue pede (ordem de erros documentada e fixada em teste, item 5; tabela do que uma resposta revela, item 5; trava compartilhada × exclusiva, item 6). O destino dos demais itens fica na Q17.

## Objetivo

Dar ao conteúdo publicado identidade pública de autoria e uma conversa moderada por idioma:

1. **Contribuidores:** perfis públicos por organização, creditados nas revisões (imutáveis como os termos) e lidos com a publicação, distintos do autor técnico da revisão.
2. **Comentários:** discussão por post e idioma publicados, com respostas de um nível, idempotência por pedido e retirada pelo autor.
3. **Moderação:** decisões humanas explícitas, com histórico só de acréscimo, denúncias sem transição automática e eliminação de dados pessoais sem reescrever o histórico de decisões.

UI e MCP aplicam os mesmos casos de uso (R9 da spec 003). As políticas continuam no host: a S4 acrescenta ações à porta existente, sem papéis próprios.

**Fora do escopo:** notas editoriais internas em revisões (Q01), edição de comentário (Q06), reações e votos, notificações por e-mail (o host usa eventos), limitação de taxa e antispam (responsabilidade do host, ver [riscos](#riscos)), moderação assistida por agentes (Q14, depende da S3), servidor HTTP, UI de moderação, busca textual e importação de comentários de outros sistemas.

## Linguagem e contexto (DDD)

Dois contextos com fronteira explícita. Organização e idioma estão em toda chave.

**Editorial (estendido).**

- **Contribuidor** (agregado próprio): identidade estável por organização. Nome público e slug não dependem de idioma (Q09). Bio por idioma, avatar por chave de mídia registrada, vínculo opcional a um ator do host (Q11). Estados: `active`, `archived` e `erased` (dados pessoais apagados, ID preservado).
- **Crédito:** par `(contributorId, role)` atribuído na revisão, em ordem, como parte do conteúdo imutável (Q08). O papel vem de uma lista configurável (Q10).
- **Autoria técnica** (já existe): `author_id` da revisão, ator das transições e quem decidiu uma proposta. Crédito e autoria técnica são papéis distintos e nunca são derivados um do outro.

**Comunidade (novo).**

- **Discussão** (`CommentThread`): uma por post e idioma, `open` ou `closed`. Nasce aberta e de forma implícita (Q18).
- **Comentário** (agregado): pertence a uma discussão. Guarda autor (ator do contexto), nome de exibição, corpo em texto puro (Q02), pai opcional (Q05), revisão publicada no momento da criação, estado de moderação e remoção.
  - Estado de moderação: `pending`, `approved` ou `rejected`.
  - Remoção: `withdrawn` (pelo autor), `redacted` (por um moderador) ou `erased` (host). A remoção é final e esvazia corpo e nome, sem apagar a linha.
- **Decisão de moderação:** registro só de acréscimo com moderador, decisão, estado de origem e destino, motivo e nota opcional.
- **Denúncia:** sinal de um leitor sobre um comentário, único por denunciante, sem efeito sobre o estado.

**Visível publicamente** = comentário `approved`, sem remoção, numa discussão cujo post tem publicação corrente naquele idioma.

## Invariantes

1. Organização em toda chave, leitura, efeito e evento. ID alheio se comporta como desconhecido (`not_found`).
2. **Autoria vem do contexto.** O autor do comentário, quem decide, quem denuncia, quem retira e quem cria o contribuidor são sempre o ator autenticado. A entrada não tem campo de autor: propriedade desconhecida resulta em `invalid_input`.
3. **Isolamento por idioma.** Um comentário pertence a um post e a um idioma. Listagens, fila, decisões e denúncias exigem a ação de política no idioma do comentário. Nada aparece em outro idioma, nem por fallback.
4. Comentário público só existe sobre uma publicação corrente. Retirar a publicação oculta a discussão sem apagá-la, e republicar a devolve.
5. Decisões de moderação, criação de discussão e decisões sobre créditos exigem ator `human` sem delegação (D05). Contexto delegado recebe `access_denied` em todo comando novo, leitura ou escrita (invariante 11 da 003).
6. **Histórico só de acréscimo.** Decisões e denúncias nunca sofrem `UPDATE` nem `DELETE`. A única exceção são os campos pessoais apagados por remoção ou pela chamada `eraseCommenter` (Q07). Cada decisão parte de um estado esperado. Decisões concorrentes sobre a mesma base: só uma vence.
7. **Nenhuma transição automática.** Denúncias, limiares, relógio e agentes não mudam o estado de moderação. Toda transição tem uma decisão humana registrada, exceto o estado inicial `approved` concedido por `comment.publish` (Q04), que fica registrado como decisão de origem `policy` com o ator que comentou.
8. **Créditos são conteúdo.** Créditos são imutáveis na revisão, validados contra contribuidores ativos da organização, mudam só por novo rascunho e não herdam aprovação. Dados pessoais do contribuidor ficam na linha do contribuidor, nunca na revisão, para que apagá-lo não reescreva a revisão.
9. Leituras públicas de créditos e perfis mostram só contribuidores não apagados que foram creditados por publicações legíveis no idioma. Um perfil sem crédito publicado não é exposto.
10. **Remoção é irreversível e preserva o histórico.** Corpo, nome de exibição e notas ficam `NULL`. Linhas, IDs, decisões e eventos permanecem. Nenhum comando restaura conteúdo removido.
11. Eventos e telemetria nunca levam corpo, nome de exibição, nome ou bio de contribuidor, slug de contribuidor, motivo livre, nota, nem IDs de autor, denunciante ou moderador. Levam apenas IDs de recurso, idiomas, estados e códigos de motivo enumerados.
12. **Idempotência.** Criar comentário é idempotente por organização, autor e `requestId`: o mesmo payload devolve o existente, e outro payload responde `key_conflict` (D04 aplicada a comentários). Denunciar é idempotente por denunciante.

## Requisitos

### R1. Contribuidores

- `createContributor` cria a identidade com `name`, `slug` (mesmo formato do slug de post, único por organização entre os não apagados), `actorId?`, `avatarMediaKey?` (registrada, MIME pela opção `avatarImageTypes`, padrão `image/*`) e, opcionalmente, a primeira bio em `language`.
- `updateContributor` muda nome, slug, avatar e vínculo com `expectedVersion`. Versão diferente responde `conflict`, sem sobrescrita silenciosa.
- `localizeContributor` grava a bio de um idioma.
- `archiveContributor` impede novos créditos e mantém os existentes e a leitura pública.
- `eraseContributor` exige `confirm: true` e apaga nome, slug, bios, avatar e vínculo. O slug fica livre. Créditos antigos continuam apontando para o ID e somem das leituras públicas.
- `listContributors` e `getContributor` em dois escopos, como `listTerms`: `editorial` (`contributor.read`) e `public` (`publication.read`, só creditados por publicações legíveis no idioma, invariante 9). A busca pública é por slug, e slug negado ou sem crédito publicado responde `not_found` (Q03 da 003).

### R2. Créditos na revisão

- Novo campo opcional `credits: { contributorId, role }[]` em `Content`, até `creditsPerRevision` (padrão 16). O par se repete no máximo uma vez, e a ordem é preservada.
- Validação em `createPost`, `saveDraft`, `restoreRevision`, `acknowledgeSource`, `completeTranslation` e `acceptProposal`: contribuidor ativo na organização e papel da lista configurada. Restaurar ou aceitar com contribuidor arquivado ou apagado responde `invalid_input`, como termos arquivados.
- `TranslationJob.source` inclui os créditos. O resultado da tradução os informa como qualquer campo de conteúdo; o manual orienta copiar os da origem.
- `getPublished` devolve `credits` resolvidos, `{ contributorId, role, name, slug, bio }`, com a bio no idioma ou `null`. Créditos de apagados ficam de fora. `listPublished` aceita o filtro `contributor?` (ID exato, combinável com `category` e `tag`; o cursor guarda os filtros, como na 0.4.0).
- `compareRevisions` passa a comparar `credits`, depois de `terms`.

### R3. Discussões

- `setCommentThread(ctx, { postId, language, status, expectedStatus })` abre ou fecha a discussão. Uma discussão inexistente conta como `open` (Q18). Fechar não oculta os aprovados; só impede novos comentários e respostas.

### R4. Comentários

- `createComment(ctx, { postId, language, requestId, parentId?, body, displayName })`. Exige publicação corrente no idioma e discussão aberta.
  - O pai deve ser de primeiro nível, da mesma discussão, e estar publicamente visível (Q05).
  - O corpo é texto puro (Q02): até `commentBody` caracteres, sem caracteres de controle além de `\n`, normalizado em NFC e sem espaços nas pontas. O host escapa ao renderizar.
  - O estado inicial é `approved` se a política conceder `comment.publish` no idioma, e `pending` caso contrário (Q04).
  - Grava `onRevisionId`, a revisão publicada naquele momento.
- `withdrawComment(ctx, { commentId })`: só o autor (Q12) retira o próprio comentário e esvazia corpo e nome. Repetir sobre um comentário já removido responde `conflict`.
- Visão pública de um comentário: `commentId`, `parentId`, `displayName`, `body`, `createdAt`, `approvedAt`, `onRevisionId` e `mine` (verdadeiro quando o ator do contexto é o autor). Comentários removidos que têm respostas visíveis aparecem como marcadores (`removed: true`, sem corpo nem nome), para preservar a estrutura.
- `listComments(ctx, { postId, language, cursor?, limit? })` lista só os publicamente visíveis, mais os marcadores, na ordem estável `(first_approved_at, comment_id)` ascendente, com cursor opaco vinculado à organização, ao post e ao idioma.
  - Um comentário aprovado durante a paginação entra no fim e não aparece duplicado.
  - Ocultar e reaprovar mantém `first_approved_at` e, portanto, a posição.
  - O autor vê os próprios pendentes em `listMyComments(ctx, { postId, language })`, que devolve no máximo `commentsPerAuthorPending` (padrão 20) e não exige `comment.read`.

### R5. Moderação

- `moderateComment(ctx, { commentId, expectedState, decision, reason?, note? })`:
  - `approve` vai de `pending` ou `rejected` para `approved`, e `reject` vai de `pending` ou `approved` para `rejected`.
  - `reason` é obrigatório em `reject` e vem da lista `spam | abuse | off_topic | personal_data | legal | other`.
  - `note` é texto privado, até `moderationNote` caracteres.
  - Estado diferente do esperado, ou comentário removido, responde `conflict`.
  - Na primeira aprovação, grava `first_approved_at`.
- `redactComment(ctx, { commentId, reason, confirm: true })`: o moderador esvazia corpo, nome e as notas das decisões daquele comentário e registra uma decisão `redact`. É irreversível.
- `listModerationQueue(ctx, { language, state?, reported?, cursor?, limit? })`: padrão `pending`, ordenação por denúncias decrescente e depois `(created_at, id)`. Inclui corpo, nome, contagem de denúncias e motivos agregados. Não inclui IDs de denunciantes.
- `getCommentHistory(ctx, { commentId })`: estado, remoção, decisões em ordem (moderador, decisão, origem, destino, motivo, nota se não apagada, instante) e contagem de denúncias por motivo.

### R6. Denúncias

- `reportComment(ctx, { commentId, reason })`: só sobre um comentário publicamente visível, com a mesma lista de motivos de `reject`. Repetir pelo mesmo ator devolve `{ created: false }`. Nunca muda o estado (invariante 7, Q13).

### R7. Eliminação de dados pessoais

- Chamada confiável do host, sem contexto, como `advancePolicyVersion`: `eraseCommenter({ organizationId, actorId, limit? })`.
  - Remove (`erased`) os comentários do ator, apaga o `author_id` desses comentários e o `reporter_id` das denúncias dele, gravando o marcador `erased`, e devolve `{ erased, remaining }` para lotes repetidos.
  - Não altera decisões: os moderadores são atores do host, com outra base legal, a cargo do host (Q07).
- `eraseContributor` (R1) cobre contribuidores.

### R8. Políticas e paridade

- Novas ações:

  | Ação | Idioma pedido |
  | --- | --- |
  | `contributor.manage` | `*` para identidade, arquivamento e eliminação; o idioma da bio em `localizeContributor` |
  | `contributor.read` | idioma da leitura |
  | `comment.create` | idioma do comentário |
  | `comment.publish` | idioma do comentário |
  | `comment.read` | idioma do comentário |
  | `comment.report` | idioma do comentário |
  | `comment.moderate` | idioma do comentário |

  Todas recebem `postId` quando conhecido. A porta não muda (Q12).
- Nota de migração para políticas permissivas: `() => true` passa a conceder as sete ações, inclusive `comment.publish`, que dispensa a moderação prévia. O quickstart lista ações explícitas, e as notas de release mandam revisar.
- Toda operação com contexto entra nas duas entradas e na matriz de paridade (A07/C06/C12), com prova de mutação. `eraseCommenter` fica fora da matriz, como as demais chamadas do host, com teste próprio.
- Ferramentas MCP: `create_contributor`, `update_contributor`, `localize_contributor`, `archive_contributor`, `erase_contributor`, `list_contributors`, `get_contributor`, `set_comment_thread`, `create_comment`, `withdraw_comment`, `list_comments`, `list_my_comments`, `report_comment`, `moderate_comment`, `redact_comment`, `list_moderation_queue` e `get_comment_history`. `erase_contributor`, `redact_comment` e `withdraw_comment` são marcadas `destructiveHint` e exigem confirmação humana. O MCP documental continua somente leitura.

## Contratos de aplicação

Mesmas regras das specs 002 e 003: contexto confiável separado do payload, validação no servidor, `Result` com os códigos existentes (nenhum código novo), propriedades desconhecidas recusadas, sem HTTP. “Humano ou agente” significa contexto sem `delegationId`.

| Comando | Ator | Política (idioma) | Estado exigido / efeito | Erros específicos |
| --- | --- | --- | --- | --- |
| `createContributor` | humano | `contributor.manage` (`*`); com bio, também no idioma | Contribuidor `active`, `version = 1` | `conflict` (slug ou `actorId` em uso); `invalid_input` (mídia) |
| `updateContributor` | humano | `contributor.manage` (`*`) | Não apagado, versão esperada; `version + 1` | `conflict` (versão, slug, `actorId`, apagado) |
| `localizeContributor` | humano | `contributor.manage` (idioma) | Não apagado; grava a bio | `conflict` (apagado) |
| `archiveContributor` | humano | `contributor.manage` (`*`) | `active → archived`; repetir devolve `archived: true` | — |
| `eraseContributor` | humano | `contributor.manage` (`*`) | `confirm: true`; `→ erased`, irreversível | `invalid_input` (sem confirmação); `conflict` (já apagado) |
| `listContributors` / `getContributor` | humano ou agente | `contributor.read` (editorial) / `publication.read` (público, por item) | Público: só creditados por publicações legíveis | `not_found` (slug negado ou sem crédito publicado) |
| `setCommentThread` | humano | `comment.moderate` (idioma, `postId`) | Status esperado; cria a linha se ausente | `conflict` (status) |
| `createComment` | humano | `comment.create` + `publication.read` (idioma, `postId`); `comment.publish` decide o estado inicial | Publicação corrente, discussão aberta, pai visível de primeiro nível | `not_found` (post sem publicação no idioma); `conflict` (fechada, pai inválido); `key_conflict` |
| `withdrawComment` | humano, autor | `comment.create` (idioma, `postId`) | Não removido; `→ withdrawn` | `access_denied` (não é o autor); `conflict` (removido) |
| `listComments` | humano ou agente | `comment.read` + `publication.read` (idioma, `postId`), uma decisão por chamada | Só visíveis e marcadores | `not_found` (sem publicação) |
| `listMyComments` | humano | nenhuma além de autenticação; só os próprios | Os próprios, inclusive pendentes e rejeitados, sem notas nem motivos | — |
| `reportComment` | humano | `comment.report` (idioma, `postId`) | Comentário visível; uma denúncia por ator | `conflict` (não visível) |
| `moderateComment` | humano | `comment.moderate` (idioma, `postId`) | Estado esperado, não removido; acrescenta uma decisão | `conflict`; `invalid_input` (motivo ausente em `reject`) |
| `redactComment` | humano | `comment.moderate` (idioma, `postId`) | `confirm: true`, não removido; `→ redacted` + decisão | `conflict` (removido) |
| `listModerationQueue` | humano ou agente | `comment.moderate` (idioma) | Filtrada pelo idioma pedido | — |
| `getCommentHistory` | humano ou agente | `comment.moderate` (idioma, `postId`) | — | — |
| `eraseCommenter` | host (sem contexto) | — | Lote por transação; idempotente | `invalid_input` (limite) |

Os comandos de conteúdo existentes (`createPost`, `saveDraft`, `restoreRevision`, `acknowledgeSource`, `completeTranslation` e `acceptProposal`) aceitam `credits`, sem ação nova: atribuir crédito é editar a revisão. `getPublished`, `listPublished` e `compareRevisions` são estendidos conforme R2.

### Ordem de verificações e o que a resposta revela

Segue a ordem documentada: contexto → entrada → exigência de humano ou de ausência de delegação → política → busca e estado. Exceções, que resolvem o recurso antes da política porque idioma e post vêm dele: `withdrawComment`, `reportComment`, `moderateComment`, `redactComment` e `getCommentHistory` (comentário), e `updateContributor`, `localizeContributor`, `archiveContributor` e `eraseContributor` (contribuidor). Para essas, ID desconhecido responde `not_found`, e ID existente em idioma negado responde `access_denied`, sem post nem idioma na mensagem, como `getProposal` (Q03 da 003). `getContributor` e `listComments` por slug ou por post seguem a regra dos slugs: negado equivale a desconhecido. A tabela [What an answer reveals](../docs/reference.md#what-an-answer-reveals) recebe todas as linhas novas, e um teste fixa cada resposta (alinhado ao item 5 da issue #6).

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
| `commentsPerAuthorPending` | 20 |
| Páginas | `pageSize` |

## Eventos

Gravados na mesma transação, pelo contador de entrega existente (cursor da 0.3.0). Só identificadores, idiomas, estados e códigos (invariante 11). O slug de contribuidor fica fora: é derivado de nome pessoal e não pode persistir num log que não se apaga.

| Evento | Dados |
| --- | --- |
| `contributor.created` / `contributor.updated` / `contributor.localized` / `contributor.archived` / `contributor.erased` | `contributorId` (+ `language` em `localized`) |
| `comment.thread_changed` | `postId`, `language`, `status` |
| `comment.created` | `commentId`, `postId`, `language`, `parentId`, `state` |
| `comment.moderated` | `commentId`, `postId`, `language`, `decisionId`, `from`, `to`, `reason` |
| `comment.removed` | `commentId`, `postId`, `language`, `removal` (`withdrawn`, `redacted` ou `erased`) |
| `comment.reported` | `commentId`, `postId`, `language`, `reason` |

`publication.published` não muda: créditos novos chegam por nova publicação. O manual orienta invalidar a página do contribuidor em `publication.published`, `publication.unpublished` e `contributor.*`, e a discussão em `comment.*`.

## Concorrência e travas

A ordem global ganha dois degraus:

**política** (compartilhada) → **post** → agendamento ou proposta → **taxonomia** → **contribuidores** → **discussão** → **comentário** → **contador de eventos**.

Nenhum comando adquire trava depois de inserir o primeiro evento.

- **Contribuidores:** uma trava consultiva por organização (`scriptum.contributors:<org>`). Ela é compartilhada para quem atribui créditos e exclusiva para criar, mudar slug ou vínculo, arquivar e apagar (Q15, padrão sugerido no item 6 da issue #6). Assim, atribuições não se serializam entre si, e arquivamento e atribuição concorrentes têm um vencedor definido.
- **Comentários:**
  - `createComment` trava o post em modo **compartilhado** (`FOR SHARE`) para ler uma publicação estável, sem serializar comentários com outros comentários. `unpublish` e `publish` (exclusivos) esperam ou vencem. Depois trava a discussão (`FOR UPDATE`, criando-a se ausente) e, se houver, o pai (`FOR SHARE`).
  - `setCommentThread` segue política → post compartilhado → discussão.
  - `moderateComment`, `redactComment`, `withdrawComment` e `reportComment` seguem política → comentário (`FOR UPDATE`), sem travar o post.
  - `eraseCommenter` trava só comentários e denúncias, em ordem de ID.
- Corridas com dono definido: duas decisões com o mesmo estado esperado; decisão × retirada; resposta × rejeição do pai; criação × `unpublish`; criação × fechamento; atribuição × arquivamento; dois `createComment` com o mesmo `requestId` (restrição única).

## Migração `0005_community.sql` e compatibilidade

Pré-requisito: `0004` (S3) aplicada. A migração é apenas aditiva. Meta: escritores da versão anterior seguem online (P17).

| Objeto | Definição | Proteção |
| --- | --- | --- |
| `scriptum_contributors` | `organization_id`, `id`, `name?`, `slug?`, `actor_id?`, `avatar_media_key?` (FK composta para `scriptum_media`), `state` (`active`, `archived`, `erased`), `version`, `created_by`, `created_at` | Únicos parciais `(org, slug)` e `(org, actor_id)` com o valor não nulo; `CHECK` exige nome e slug fora de `erased` e campos pessoais nulos em `erased` |
| `scriptum_contributor_bios` | PK `(org, contributor_id, language)` | — |
| `scriptum_revision_credits` | `(org, revision_id, contributor_id, role, ordinal)`, PK `(org, revision_id, contributor_id, role)`; índice por contribuidor | Gatilho de imutabilidade contra `UPDATE` e `DELETE`. Inserção tardia por SQL manual: mesma limitação do item 7 da issue #6, documentada e tratada junto com ela |
| `scriptum_comment_threads` | PK `(org, post_id, language)`, `status`, FK post | — |
| `scriptum_comments` | `id`, `post_id`, `language`, `parent_id?` (FK composta), `author_id?`, `request_id`, `request_hash`, `display_name?`, `body?`, `state`, `on_revision_id` (FK), `created_at`, `first_approved_at?`, `removal?`, `removed_at?` | Único `(org, author_id, request_id)`. Gatilho permite só a mudança de `state` e de `first_approved_at` (de nulo para valor) e a remoção, que esvazia `body` e `display_name` (e `author_id` em `erased`). `CHECK` garante removido ⇔ corpo nulo |
| `scriptum_comment_decisions` | `id`, `comment_id`, `actor_id`, `origin` (`human` ou `policy`), `decision`, `from_state`, `to_state`, `reason?`, `note?`, `created_at` | Gatilho recusa `DELETE` e todo `UPDATE` que não seja anular `note` |
| `scriptum_comment_reports` | PK `(org, comment_id, reporter_id)`, `reason`, `created_at` | Gatilho permite só trocar `reporter_id` pelo marcador de eliminação |
| Índices | Público: `(org, post_id, language, first_approved_at, id)` com `state = 'approved' AND removal IS NULL`. Fila: `(org, language, state, created_at, id)` | — |

- **Dados existentes:** nenhuma reescrita. Revisões antigas ficam sem créditos, e posts antigos com discussão implícita aberta.
- **Atenção na implantação:** pela Q18, discussões já nascem abertas. Para quem concedeu `comment.create` por política permissiva, as publicações existentes passam a aceitar comentários (pendentes, salvo `comment.publish`). Clientes antigos não preservam `credits` em novos rascunhos (mesma ressalva dos termos na 0.4.0).
- **API:** `Content.credits`, as visões e `PolicyAction` crescem de forma aditiva. `switch` exaustivo sobre ações ou eventos precisa tratar as novas. Implementações próprias de `StoreTransaction` ganham primitivas novas, listadas nas notas.
- **Teste de atualização:** aplicar até `0004`, semear dados equivalentes à versão da S3, migrar com um escritor concorrente e ler, publicar e comentar pela API nova. Esquema Drizzle com paridade completa (H08/P06).

## Aceite

Todos os testes rodam contra PostgreSQL real (16 e 18 na CI), com conexões independentes e barreiras determinísticas, sem temporizações. Os efeitos são verificados no banco. Os arquivos seguem o padrão `test/m0*-*.test.ts`.

| ID | Evidência |
| --- | --- |
| M01 | **Primeiro teste: autoria, isolamento e histórico.** Duas organizações com o mesmo slug, cada post publicado em `en` e `pt-BR`. O leitor L comenta em `pt-BR` na organização A. O comentário nasce `pending`, com `author_id = L` lido no banco, e um payload com `authorId` é recusado com `invalid_input`, sem linha. O comentário não aparece em `listComments` de `pt-BR`, de `en` nem na organização B. O moderador M_en (só `comment.moderate` em `en`) recebe `access_denied`. M_pt e M_pt2 aprovam em paralelo com `expectedState: pending`: uma decisão grava, a outra recebe `conflict`. O histórico tem exatamente uma decisão, com `actor_id = M_pt`, e o comentário passa a aparecer só em `pt-BR` da organização A. `UPDATE` e `DELETE` diretos na decisão falham. O ID usado pela organização B responde `not_found`. |
| M02 | Créditos: atribuição em `saveDraft`, imutável no banco e distinta de `author_id`. Contribuidor arquivado, apagado ou de outra organização é recusado sem efeito. Mesmo par repetido e papel fora de `creditRoles` respondem `invalid_input`. Tradução copia créditos e o aceite os valida. `getPublished` devolve créditos resolvidos com bio no idioma ou `null`. `listPublished` filtra por `contributor`. `compareRevisions` mostra `credits`. Aprovação não é herdada. |
| M03 | Perfis: slug único por organização e livre após `erase`; mesmo slug em duas organizações. `updateContributor` com versão antiga responde `conflict`. `getContributor` público só para quem tem crédito numa publicação legível no idioma; antes da publicação e depois de `unpublish` responde `not_found`. `eraseContributor` sem `confirm` responde `invalid_input`; com `confirm`, as colunas pessoais ficam nulas no banco e os créditos somem das leituras públicas, enquanto as revisões permanecem iguais. |
| M04 | Criação de comentário: post sem publicação no idioma responde `not_found`; discussão fechada, pai rejeitado ou pai de segundo nível respondem `conflict`. `comment.publish` produz `approved` e a decisão `origin: policy`. Dois `createComment` concorrentes com o mesmo `requestId` geram uma linha; payload diferente responde `key_conflict`. Limites de corpo, nome e caracteres de controle respondem `invalid_input` sem efeito. `listMyComments` mostra os próprios pendentes e nunca os de outro autor. |
| M05 | Moderação sob concorrência: decisão × retirada nas duas ordens; resposta × rejeição do pai; `createComment` × `unpublish` e × `setCommentThread(closed)`, sempre com um vencedor. Revogação de `comment.moderate` entre a decisão da política e a escrita leva a nova decisão e negativa, sem efeito (D05). `redactComment` anula corpo, nome e notas e grava uma decisão `redact`. |
| M06 | Listagem pública: ordem `(first_approved_at, id)`. Um aprovado durante a paginação aparece uma vez, no fim. Rejeitar depois de aprovar retira o item; reaprovar o devolve na mesma posição. Marcadores só para removidos com respostas visíveis. `unpublish` faz a listagem responder `not_found`, e republicar a devolve. Cursor de outro post, idioma ou organização responde `invalid_input`. |
| M07 | Privacidade: depois de `withdrawComment`, `redactComment` e `eraseCommenter` (em lotes com `remaining`), a varredura do banco não acha corpo, nome nem `author_id`/`reporter_id` apagados. As decisões permanecem. Eventos e telemetria sem corpo, nomes, slug de contribuidor, notas nem IDs de ator, verificados por varredura. Repetir `eraseCommenter` não gera efeito nem evento novo. |
| M08 | Denúncias: idempotentes por ator; nunca mudam o estado; a fila ordena por contagem e não expõe denunciantes; denunciar comentário não visível responde `conflict`. |
| M09 | Ordem de erros e oráculo: cada linha nova da tabela de revelação fixada em teste, nas duas entradas. |
| M10 | Contexto delegado responde `access_denied` em todos os comandos novos, inclusive leituras. Agente não delegado lê `listComments`, `listModerationQueue` e `getCommentHistory` quando a política permite e recebe `access_denied` em toda escrita. |
| M11 | Paridade UI × MCP para todas as operações com contexto, com prova de mutação. `eraseCommenter` fora da matriz, com teste próprio. MCP documental sem escrita. Ferramentas destrutivas anotadas. |
| M12 | Migração `0005` a partir do esquema da S3 com dados e escritor concorrente; sem esquema parcial em falha; gatilhos de imutabilidade testados; paridade Drizzle. |
| M13 | Travas sem impasse: atribuição de créditos × `archiveContributor`; comando com termos e créditos × `moveTerm`; `createComment` em massa numa organização medido contra o contador de eventos (registrar p95 no PR para a Q20). |
| M14 | Entrega: CI (16 e 18), `check:dist`, leitura integral do manual via MCP, `check:consumer` com o quickstart atualizado (créditos e um comentário moderado). |

## Plano TDD e tarefas

1. **Aprovação:** responder Q01–Q20. Nenhuma dependência nova prevista; se surgir, fixar versão exata antes de instalar.
2. **Pré-condição:** S3 com merge e tag. Rebase desta branch, conferência dos contratos listados em [dependências](#dependências-e-sequência) e emenda aqui se algo divergir.
3. **Esqueleto sem comportamento:** tipos, ações, assinaturas no `Scriptum`, ferramentas MCP e stubs que devolvem `unavailable`, além de `0005` vazia de regras. O vermelho do M01 precisa ser de **asserção** (`ok: false` onde se espera `pending`, comentário visível em outro idioma, decisão duplicada). `TypeError`, import, conexão ou migração ausente não contam.
4. **M01 → verde → refatoração.** Depois M04, M05, M06 e M08 (comentários), M02 e M03 (contribuidores), M07, M09, M10 e M13, um por vez, sempre vermelho pelo motivo certo.
5. **Arquitetura:**
   - Domínio em `src/core`: módulo `community.ts` para estados e transições de comentário; contribuidores junto da validação de conteúdo.
   - Portas sem mudança.
   - Primitivas novas em `StoreTransaction`; SQL só no adapter.
   - Política fora da transação, travas na ordem acima, eventos por último.
6. **Paridade e migração:** M11 e M12; P06 e H08 estendidos às tabelas novas.
7. **Manual em inglês:**
   - Novo `docs/community.md` (contribuidores, créditos, comentários, moderação, privacidade e eliminação).
   - Atualizar `INDEX`, `reference` (comandos, ações, limites, eventos, tabela de revelação, ferramentas MCP), `publishing` (créditos e discussão na página, invalidação), `editorial` (créditos na revisão), `agents` (créditos no job), `operations` (travas, contenção do contador, `eraseCommenter` em lotes, upgrade para `0005`), `releases`, `quickstart`, `mcp` e a skill.
   - 100% servido pelo leitor (`pnpm test:docs`).
8. **Entrega:** Changeset (`0.6.0`, Q16), `dist/` em todo commit que muda `src/`, data no `CHANGELOG`, tag após revisão independente e CI.
9. **Contexto interno:** decisões por ID em `aicontext/arquitetura.md` e no índice, na mesma entrega.

## Riscos

| Risco | Efeito | Mitigação |
| --- | --- | --- |
| A S3 muda contratos compartilhados (`PolicyAction`, `Principal`, eventos, MCP, travas) | Retrabalho ou conflito de rebase | Passo 2 do plano; emenda antes de codificar |
| A S3 atrasa ou usa mais de uma migração | O número `0005` muda | Q16; o número só é fixado no rebase, nunca depois de tag |
| Volume de comentários contra o contador de eventos por organização (Q18 da 003) | Escritas da organização serializadas no fim da transação; latência editorial sob tráfego público | M13 mede; Q20 define eventos e alternativa |
| Abuso e spam | Fila inundada | Moderação prévia por padrão; `requestId`; limites; limitação de taxa e captcha ficam no host (documentado) |
| Dados pessoais em comentários, notas e nomes | Obrigação legal de apagar sem perder auditoria | Remoção com marcador, `eraseCommenter`, eventos e telemetria sem conteúdo (M07) |
| Política permissiva concede `comment.publish` | Comentários publicados sem moderação após o upgrade | Notas de release e quickstart com lista explícita |
| Conflito no índice `aicontext/INDEX.md` com a branch da S3 | Merge manual | Linhas independentes; resolver no rebase |
| Inserção tardia em `scriptum_revision_credits` por SQL | Créditos mudam numa revisão existente | Mesma decisão do item 7 da issue #6 |

## Questões abertas

A coluna **Emenda** indica quando a escolha altera spec ou decisão aprovada.

| ID | Dúvida | Opções | Impacto | Emenda | Recomendação |
| --- | --- | --- | --- | --- | --- |
| Q01 | Alcance de “comentários” | (a) só públicos, sobre publicações; (b) também notas editoriais internas em revisões; (c) só notas editoriais | (b) dobra modelo e testes; (c) não atende moderação pública | Não | (a); notas editoriais numa fatia posterior |
| Q02 | Formato do corpo | (a) texto puro normalizado; (b) subconjunto do registro de blocos (`comments: defineBlocks`); (c) Markdown | (b) mais superfície de XSS e validação; (c) parser e sanitização no host | Não | (a) |
| Q03 | Identidade pública de quem comenta | (a) `displayName` informado pelo host na entrada (tirado da sessão), apagável, com `authorId` nunca exposto ao público; (b) só `authorId`, e o host resolve o nome; (c) perfil de comentarista persistido no Scriptum | (a) guarda um nome pessoal, apagável; (b) expõe IDs do host ou exige mapeamento a cada leitura; (c) amplia o escopo e os dados pessoais | Não | (a) |
| Q04 | Moderação prévia | (a) `pending` por padrão, e `comment.publish` publica direto, decidido pela política; (b) opção global `pre`/`post`; (c) sempre prévia | (a) reaproveita a porta e permite confiança por pessoa ou idioma; (b) uma opção a mais, menos granular | Não | (a) |
| Q05 | Profundidade das respostas | (a) um nível de resposta; (b) árvore até N; (c) sem respostas | (b) ordenação e marcadores mais complexos | Não | (a) |
| Q06 | Edição pelo autor | (a) não; retirar e comentar de novo; (b) edição versionada que volta a `pending` | (b) histórico de versões e nova moderação | Não | (a) |
| Q07 | Eliminação de dados pessoais | (a) remoção com marcador (`withdraw`, `redact`) e chamada do host `eraseCommenter`, sem `DELETE` e com decisões preservadas; (b) `DELETE` físico; (c) só os comandos, sem chamada em lote | (b) quebra histórico, FKs e eventos; (c) deixa o direito de eliminação sem caminho eficiente | Não (coerente com “nunca apagar histórico”) | (a) |
| Q08 | Onde vivem os créditos | (a) na revisão, imutáveis, como termos (Q13 da 003); (b) no post, por idioma, fora do fluxo de revisão | (a) mudança de crédito passa por revisão e publicação; (b) crédito publicado diverge do conteúdo revisado | Não | (a) |
| Q09 | Localização do contribuidor | (a) nome e slug independentes de idioma, bio por idioma; (b) tudo localizado, como termos | (b) crédito some quando falta tradução do perfil | Não | (a) |
| Q10 | Papéis de crédito | (a) enum fixo; (b) papéis livres; (c) lista configurável `creditRoles` com padrão | (a) rígido; (b) sem validação | Não | (c) |
| Q11 | Vínculo contribuidor × ator | (a) sem vínculo; (b) `actorId` opcional e único, visível só no escopo editorial; (c) (b) mais um selo “autor” em comentários | (c) amplia a visão pública e acopla os contextos | Não | (b) |
| Q12 | Regra de “próprio comentário” | (a) regra fixa no Scriptum (autor = ator do contexto) mais `comment.create` no idioma; (b) ampliar `AuthorizationRequest` com `resourceOwnerId` e deixar a decisão ao host | (b) muda a porta de política, usada por todos os comandos | (b) sim: interface da porta (D05) | (a) |
| Q13 | Denúncias | (a) incluir, sem transição automática; (b) incluir com limiar que devolve a `pending`; (c) adiar | (b) decisão automática contraria D05 e a invariante 7 | (b) sim: D05 | (a) |
| Q14 | Agentes | (a) agentes não delegados só leem; delegados negados; assistência de moderação depois da S3; (b) agentes delegados propõem moderação já na S4 | (b) amplia leituras delegadas | (b) sim: invariante 11 da 003 e regras 1 e 5 da 002 | (a) |
| Q15 | Trava de créditos | (a) trava própria de contribuidores, compartilhada para atribuir e exclusiva para gerir; (b) reaproveitar a trava de taxonomia | (b) mais contenção nas escritas com termos | Não | (a) |
| Q16 | Versão e fatias | (a) S4 inteira em `0.6.0`, um PR, migração `0005`; (b) S4a contribuidores (`0005`, `0.6.0`) e S4b comentários (`0006`, `0.7.0`) | (b) PRs menores, duas migrações, mais coordenação com a S3 | Não | (a), revendo se o PR passar do tamanho do da 0.4.0 |
| Q17 | Destino da issue #6 | (a) patch `0.4.1` antes da S3 com os itens 2, 3, 4, 5, 7 e 8 (docs e ordem de erros), item 1 na S3 (execução) e item 6 em monitoramento; (b) tudo na S3; (c) tudo na S4 | (a) libera S3 e S4 de pendências alheias; (b)/(c) misturam escopos | Não | (a), a decidir pela principal junto com a S3 |
| Q18 | Estado inicial da discussão | (a) aberta implicitamente; `comment.create` já controla quem comenta; (b) fechada, exigindo abrir por post; (c) opção global | (b) atrito por post; (c) duplica o papel da política | Não | (a), com aviso de upgrade |
| Q19 | Leitura dos próprios pendentes | (a) `listMyComments` sem ação de política, só os próprios; (b) exigir `comment.read` | (b) leitor sem `comment.read` não vê o que enviou | Não | (a) |
| Q20 | Eventos de comentário e contador por organização | (a) todos os eventos de comentário no contador existente, medindo no M13; (b) sem evento em `comment.created` pendente (a fila serve aos moderadores), mantendo os demais; (c) fluxo de entrega separado para eventos de comunidade | (a) simples, com risco de contenção; (b) reduz volume, mas perde notificação de novos pendentes; (c) novo cursor e nova tabela, mais superfície | (c) sim: invariante 9 e Q18 da 003 | (a), com (b) como mitigação se o M13 mostrar contenção |
