# 005 — Contribuidores, comentários e moderação (S4)

**Situação: proposta, aguardando aprovação.** Nenhum código de produção nesta entrega. Base: `main` em `6bcb3a8` (tag [v0.4.0](../CHANGELOG.md), [spec 003](003-editorial-content.md) entregue). Aplicam-se a [constituição](../constitution.md), a [arquitetura](../aicontext/arquitetura.md), o [fluxo de desenvolvimento](../aicontext/desenvolvimento.md) e as decisões aprovadas das specs [002](002-editorial-core.md#decisões-aprovadas-d-003) e [003](003-editorial-content.md#decisões-aprovadas). As dúvidas Q01–Q24 estão em [questões abertas](#questões-abertas); o texto abaixo segue a recomendação de cada uma e indica a Q quando depende dela.

## Dependências e sequência

- **Sequência combinada.** `0.4.1` (patch de manutenção, sem migração, antes da S3, com o item 1 da [issue #6](https://github.com/alfredo-petri/scriptum/issues/6) em `runDuePublications`) → S3a `0.5.0` (`0004_agents.sql` completa) → S3b `0.6.0` (agendas e executor, **sem migração**) → S4 `0.7.0` (`0005_community.sql`). Não há renumeração: a S4 faz rebase sobre a S3.
- **S3 antes da S4.** A S3 (agentes configuráveis e execução) é a spec 004 (S3), branch `spec/agents-s3`; um snapshot histórico da spec 004 foi consultado apenas como referência, e prevalecem os contratos da tag real da S3 no rebase, sem identificadores de revisão acoplados a contratos. A implementação da S4 só começa depois do merge e da tag da S3, de modo que as migrações sejam aplicadas em série (`0004` → `0005`) e a S4 parta dos contratos entregues.
- **Lista de rebase.** Antes do harness, conferir contra a S3 entregue e emendar esta spec se algo divergir:
  1. A união `PolicyAction`, `Principal`, `Context`, `TelemetryEvent`, o catálogo de eventos e a lista de `createAuthoringTools`.
  2. A **invariante 12 da S3**: leitura delegada só pelos comandos escopados à run, como emenda da invariante 11 da 003. A invariante 5 abaixo nega contexto delegado em todo comando novo, o que é compatível com ela.
  3. A **ordem de travas combinada** (ver [concorrência](#concorrência-e-travas)): os degraus da S3 (agente → agenda de agente → run → aprovação → orçamento) ficam antes de agendamento de publicação ou proposta, e os desta spec ficam depois de taxonomia.
  4. `ProposalView` e `AuthorizationRequest` da S3: `ProposalView` passa a união discriminada por `kind`, com `usage` anulável e origem de agente/versão; `AuthorizationRequest` ganha `agentId`, `agentVersionId` e `runId` opcionais; o catálogo de `reason`/`endReason` da S3 (`conflict.reason`, `access_denied.reason`, `endReason`) não é ampliado por esta spec. Se a S3 entregar outra forma, esta spec é emendada no rebase.
  5. **Créditos em propostas de agentes (decisão explícita).** `propose_revision` e `propose_translation` da S3 produzem `Content`, então passam pela validação de `credits` (R2), inclusive no aceite. Agentes nunca gerem contribuidores (`contributor.manage` é humano), nunca recebem crédito automático pela run ou pelo agente, e uma proposta não concede crédito: o crédito só existe depois de decisão humana e validação de contribuidores ativos. O aceite revalida; contribuidor arquivado ou apagado nesse intervalo resulta em `invalid_input`.
  6. **Limpeza de dados na S3.** Cabe à S3, desde a introdução (`0.5.0`), a limpeza de dados sensíveis de execuções encerradas após 30 dias configuráveis, automática pelo host e antecipável sob demanda, preservando integralmente as propostas editoriais — inclusive `result`, em todos os estados —, as publicações, o histórico e o ledger; dados de execução são distintos das propostas editoriais. A S4 não implementa essa limpeza nem apaga tabelas da S3: `eraseContributor` e `eraseCommenter` cobrem só contribuidores, comentários e denúncias. O rebase confere que essa limpeza está entregue e documentada; o manual da S4 a referencia.
- **Números reservados.** O migrador aplica `0004` antes de `0005`. A S3b não tem migração; a S4 usa `0005` sem renumeração. O migrador recusa arquivos removidos (H09); nenhuma numeração é renomeada depois de uma tag.
- **Versão.** A S4 sai em `0.7.0` (Q16), depois de `0.4.1`, S3a `0.5.0` e S3b `0.6.0`.
- **Issue [#6](https://github.com/alfredo-petri/scriptum/issues/6).** A própria issue deixa comentários e moderação de fora. Esta spec não absorve seus itens. Para os comandos novos, adota a ordem de erros fixada em teste e a tabela do que uma resposta revela (item 5), e a trava compartilhada × exclusiva (item 6). A `0.4.1` **sem migração**, antes da S3, cobre **exclusivamente o item 1** (telemetria por item, `internal_error` separado e rotação do executor de agendamentos em `runDuePublications`); os itens 2–8 permanecem acompanhados na própria issue #6, sem promessa de entrega nesse patch (Q17).
- **Dependências concretas da S4:** a S4 depende da S3 entregue (migração `0004` e contratos da spec 004, inclusive a limpeza de dados das execuções encerradas) e de `0.4.1` aplicada antes dela como passo operacional da sequência. Nenhum item 2–8 da issue #6 é dependência da S4; as regras de ordem de erros, revelação e trava que tocam os comandos novos são adotadas dentro do escopo da S4 (itens 5 e 6) e a limitação de inserção tardia em créditos é documentada junto do item 7.

## Objetivo

Dar ao conteúdo publicado identidade pública de autoria e uma conversa moderada por idioma:

1. **Contribuidores** (*contributors* no manual): perfis públicos por organização, creditados nas revisões como os termos e distintos do **autor técnico** da revisão. Terminologia fixa: *author* / `author_id` é o ator técnico que gravou a revisão ou a transição; *contributor* / *credit* é a identidade pública creditada. Um nunca é derivado do outro, e o manual não usa "author" para crédito público.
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
- busca textual e importação de comentários;
- moderação pós-publicação sem aprovação ou que dispense a política: a configuração só escolhe padrões e restrições, nunca concede permissão (invariante 13);
- árvores de resposta com mais de um nível e preferências fora dos campos de comunidade listados.

## Linguagem e contexto (DDD)

Dois contextos com fronteira explícita. Organização e idioma estão em toda chave.

**Editorial (estendido).**

- **Contribuidor** (agregado próprio): identidade estável por organização.
  - Nome público e slug não dependem de idioma (Q09); a bio é por idioma.
  - Avatar por chave de mídia registrada e vínculo opcional a um ator do host (Q11).
  - Estados: `active`, `archived` e `erased` (dados pessoais apagados, ID preservado).
  - Slug e chave do avatar são escolhidos pelo host. O manual orienta: o slug é público e costuma derivar do nome (o host pode usar pseudônimo); a chave do avatar não pode conter dados pessoais (R2 da 003); depois de `eraseContributor`, o host apaga o arquivo no próprio storage, e o Scriptum mantém só a linha da mídia.
- **Crédito:** par `(contributorId, role)` atribuído na revisão, em ordem, como conteúdo imutável (Q08). O papel vem de `creditRoles` (Q10). O papel público `author` da lista de créditos é apenas crédito editorial/público de autoria e nunca se confunde com o autor técnico (`author_id`); o manual usa “credited author” para o crédito e “revision author” para a autoria técnica.
- **Autoria técnica** (já existe): `author_id` da revisão, ator das transições e quem decidiu propostas. Créditos e autoria técnica nunca são derivados um do outro.

**Comunidade (novo).**

- **Discussão** (`CommentThread`): uma por post e idioma, `open` ou `closed`. Ausente equivale a aberta; no upgrade, as publicações existentes ganham discussão fechada (Q18 d).
- **Comentário** (agregado): pertence a uma discussão e guarda:
  - autor (ator do contexto, uma pessoa, Q21), nome de exibição, corpo em texto puro (Q02) e pai opcional (Q05);
  - `onRevisionId` (revisão publicada no momento) e estado de moderação `pending`, `approved` ou `rejected`;
  - remoção, quando houver: `withdrawn` (pelo autor), `redacted` (por um moderador) ou `erased` (pelo host);
  - marca de autor apagado (`author_erased_at`), independente da remoção.
- **Decisão de moderação:** registro só de acréscimo com origem (`human` ou `policy`), moderador (nulo na origem `policy`), decisão (`approve`, `reject`, `redact`), estado de origem e destino, motivo e nota.
- **Denúncia:** sinal de um leitor sobre um comentário, com identidade própria (`report_id`), única por denunciante enquanto ele não for apagado, e sem efeito sobre o estado.

**Configuração de comunidade.** Preferências editoriais padronizadas pelo host e sobrescritas, quando configuradas, pela organização: `threadDefault` (abertura de discussões), `moderation` (moderação prévia), `replies` (respostas), `rejectedParentReplies` (visibilidade de respostas aprovadas sob pai rejeitado) e `creditRoles` (papéis de crédito); `limits` é parcialmente opcional, com fonte única em `createScriptum.limits` (valores padrão e teto do host) e redução opcional pela organização. As preferências são fornecidas em `createScriptum.community` (padrões do host) e, opcionalmente, por uma porta de configuração da organização; nunca vêm do payload. Ela não é autorização: policy e identidade continuam sendo verificadas em todo comando.

**Visível publicamente** = comentário `approved`, sem remoção, cujo pai (se houver) é visível, removido (marcador normal) ou está rejeitado sob `rejectedParentReplies: "visibleWithoutParent"` (Q22), numa discussão cujo post tem publicação corrente no idioma. No modo `"visibleWithoutParent"`, a resposta a pai rejeitado — **mesmo que esse pai seja depois removido** — aparece sem o pai: a projeção pública zera `parentId` e nunca inclui corpo, nome, ID ou marcador do pai; rejeição e remoção preservam essa ocultação. O vínculo armazenado e o estado da resposta não mudam; se o pai voltar a ser aprovado, a estrutura reaparece. A resposta continua armazenada como segundo nível: responder a ela é recusado (`conflict`), pois `parentId` só aceita comentário de primeiro nível. No modo `"hidden"`, a resposta fica oculta enquanto o pai estiver rejeitado (e, se o pai for removido depois, fica oculta porque não há reaprovação possível).

## Invariantes

1. Organização em toda chave, leitura, efeito e evento. ID alheio se comporta como desconhecido (`not_found`).
2. **Autoria vem do contexto.** O autor do comentário, quem decide, quem denuncia, quem retira e quem cria o contribuidor são sempre o ator autenticado. Não existe campo de autor na entrada: propriedade desconhecida resulta em `invalid_input`. A garantia de **identidade individual por pessoa** para escrita de comunidade é do host e da política, inclusive quando o host oferece perfil pseudônimo individual; o Scriptum **não infere** individualidade de `Context.actor` nem altera `Context`. Identidade compartilhada (por exemplo `public-site`) não deve ser usada para escrever (Q21).
3. **Isolamento por idioma.** Um comentário pertence a um post e a um idioma. Listagens, fila, decisões e denúncias exigem a ação de política no idioma do comentário. Nada aparece em outro idioma, nem por fallback. Exceção: `listMyComments` não consulta a política e devolve só os comentários do próprio autor, filtrados pelo idioma quando informado (Q19).
4. Comentário público só existe sobre uma publicação corrente. `unpublish` oculta a discussão sem apagá-la, e republicar a devolve.
5. Decisões de moderação, gestão de discussão e gestão de contribuidores exigem ator `human` sem delegação (D05). Contexto delegado recebe `access_denied` em todo comando novo, leitura ou escrita (invariante 11 da 003 e invariante 12 da S3). `listMyComments` também é humano sem delegação.
6. **Histórico só de acréscimo.** Decisões e denúncias nunca sofrem `DELETE`. Os únicos `UPDATE` permitidos são anular `note` (remoção ou eliminação) e anular `reporter_id` (eliminação). Cada decisão parte de um estado esperado; entre decisões concorrentes sobre a mesma base, só uma vence. O CHECK de contribuidor exige `name` e `slug` preenchidos fora de `erased` e admite nulos os campos opcionais (`actor_id`, `avatar_media_key`); em `erased` todos ficam nulos.
7. **Nenhuma transição automática.** Denúncias, limiares, relógio e agentes não mudam o estado de moderação. Toda transição tem decisão humana registrada (`origin = human`, `actor_id` não nulo). A única exceção é o estado inicial `approved` concedido por `comment.publish` (Q04), registrado como decisão `origin = policy` com `actor_id` **nulo**. Um `CHECK` garante `origin = 'human'` ⇔ `actor_id IS NOT NULL`. O autor já está no comentário, e a decisão não duplica o dado pessoal.
8. **Créditos são conteúdo.** São imutáveis na revisão, validados contra contribuidores ativos da organização, mudam só por novo rascunho e não herdam aprovação. Os dados pessoais do contribuidor ficam na linha dele, nunca na revisão.
9. Leituras públicas de créditos e perfis mostram só contribuidores não apagados, creditados por publicações legíveis no idioma.
10. **Remoção e eliminação são irreversíveis e preservam o histórico.**
    - **Remoção** (`withdrawn` pelo autor, `redacted` por um moderador ou `erased` pelo host): `body`, `display_name`, `request_hash` e **as `note` das decisões daquele comentário** ficam `NULL`. Decisão explícita: a retirada pelo autor também anula notas privadas, porque elas podem citar o texto retirado; as decisões com motivo enumerado permanecem.
    - **Eliminação do autor** (`eraseCommenter`): `author_id` e `request_id` ficam `NULL` em **todos** os comentários do ator, removidos ou não, sem trocar uma remoção existente. Os não removidos passam a `erased` (com corpo, nome, hash e notas anulados); `withdrawn` e `redacted` mantêm a remoção. `reporter_id` fica `NULL` em todas as denúncias do ator.
    - **Eliminação do contribuidor** (`eraseContributor`): dados pessoais anulados e as linhas de `scriptum_contributor_bios` **apagadas** (são dados pessoais, não histórico). Créditos e IDs permanecem fora das leituras públicas.
    - Linhas, IDs, estados, decisões e eventos permanecem. Nenhum comando restaura conteúdo.
11. Eventos e telemetria nunca levam corpo, nome de exibição, nome, bio ou slug de contribuidor, nota, `request_hash`, nem IDs de autor, denunciante ou moderador. Levam só IDs de recurso, idiomas, estados e códigos de motivo enumerados.
12. **Idempotência.** `createComment` é idempotente por organização, autor e `requestId` (D04 aplicada a comentários):
    - **Comentário não removido:** o mesmo payload (comparado por `request_hash`) devolve o existente com `created: false`; outro payload responde `key_conflict`.
    - **Comentário `withdrawn` ou `redacted`** (o hash já foi anulado): devolve o existente no estado atual (`created: false`, `removal`), sem comparar payload e sem recriar.
    - **Depois de `eraseCommenter`:** o vínculo autor × pedido não existe mais, e o mesmo `requestId` cria um comentário novo. É o efeito esperado da eliminação, documentado no manual: o host encerra a sessão do titular antes de apagar.
    - `reportComment` é idempotente por denunciante não apagado.
13. **Configuração não é autorização.** Configuração do host ou da organização escolhe padrões, restringe ou limita comportamento editorial; não concede ação de política, não altera organização, idioma, identidade ou autoria, não muda mídia nem acessibilidade e não reescreve linhas existentes (discussões, comentários, créditos, decisões). Precedência: padrão embutido → configuração do host (`createScriptum`) → sobrescrita da organização (porta) → estado explícito do recurso (por exemplo, linha de discussão criada por `setCommentThread` ou pela migração). Limites são parcialmente opcionais: cada campo omitido usa o padrão embutido; a organização só reduz dentro do valor efetivo do host. Valores inválidos não têm efeito. Cada comando lê a configuração efetiva uma vez, depois de contexto, entrada e exigência de humano/delegação, e antes da política; a política continua sendo a única fonte de permissão.

## Requisitos

### R1. Contribuidores

- `createContributor(ctx, { name, slug, actorId?, avatarMediaKey?, language?, bio? })`:
  - `slug` no formato do slug de post, único por organização entre os não apagados; `actorId` único entre os não apagados;
  - `avatarMediaKey` registrada na organização, MIME aceita por `avatarImageTypes` (padrão `image/*`);
  - `language` e `bio` opcionais, ambos ou nenhum; o idioma tem de estar habilitado e a bio respeita `contributorBio`;
  - cria `active`, `version = 1` e emite `contributor.created` (e `contributor.localized` se houver bio).
- `updateContributor(ctx, { contributorId, expectedVersion, name?, slug?, actorId?: string | null, avatarMediaKey?: string | null })`: muda só os campos informados; `null` em `actorId`/`avatarMediaKey` desvincula/remove o avatar; `version + 1`. Contribuidor `erased` resulta em `conflict`; `expectedVersion` diferente, slug ou `actorId` em uso resultam em `conflict`.
- `localizeContributor(ctx, { contributorId, language, bio })`: grava a bio do idioma habilitado; texto vazio limpa a localização. **Trava de contribuidores exclusiva antes de reler o estado**, serializada com `eraseContributor` (ver [concorrência](#concorrência-e-travas)); `erased` resulta em `conflict`.
- `archiveContributor(ctx, { contributorId })`: `active → archived`; repetir em `archived` devolve `archived: true` sem novo evento; `erased` resulta em `conflict`. Impede novos créditos e mantém os existentes e a leitura pública.
- `eraseContributor(ctx, { contributorId, confirm: true })`:
  - `confirm: true` é validado como **entrada** (`invalid_input`, path `confirm`) antes da exigência de humano e da política, inclusive para ID desconhecido;
  - sobre `erased`, `conflict`; caso contrário anula `name`, `slug`, `actor_id` e `avatar_media_key`, apaga as linhas de `scriptum_contributor_bios`, passa a `erased` e emite `contributor.erased`. O slug fica livre; créditos antigos apontam para o ID, fora das leituras públicas. O host apaga o objeto do avatar no storage depois do sucesso.
  - **Mídia e estado `erased`:** `CHECK` exige `name` e `slug` não nulos fora de `erased`, admite `actor_id` e `avatar_media_key` nulos em qualquer estado e exige todos nulos em `erased`; `updateContributor`, `localizeContributor` e `archiveContributor` respondem `conflict`; `eraseContributor` de novo responde `conflict`; leituras respondem `not_found` (abaixo).
- O host mantém um **mapa privado `contributorId → slug antigo/novo`** para invalidar caches e URLs ao mudar ou apagar slug; o Scriptum não expõe esse histórico.
- **Leituras de contribuidores** (formato e idioma):
  - `listContributors(ctx, { language, scope?, cursor?, limit? })` → `{ items, cursor }`; `language` habilitado é obrigatório (`invalid_input` se ausente ou inválido), `scope` padrão `editorial`, `limit` até `pageSize`. Ordem estável `(slug, contributor_id)`; o cursor é opaco e vinculado à organização, ao escopo e ao idioma. `bio` é a do idioma pedido ou `null` (sem fallback). Contribuidores `erased` nunca aparecem.
    - `scope: "editorial"` (`contributor.read` no idioma): `active` e `archived`; item `{ contributorId, name, slug, avatarMediaKey, bio, state, version, actorId }`, com `avatarMediaKey` e `actorId` nulos quando ausentes.
    - `scope: "public"` (`publication.read` pedida por publicação legível), item `{ contributorId, name, slug, avatarMediaKey, bio }`: só não apagados creditados por publicações legíveis no idioma; itens negados são omitidos e a página pode vir menor que `limit` (mesma garantia fraca de `listPublished`).
  - `getContributor(ctx, { contributorId, language })` (editorial, `contributor.read` no idioma) devolve o item editorial; `erased` ou ID desconhecido → `not_found`.
  - `getContributor(ctx, { slug, language })` (público, `publication.read` por publicação) devolve o item público se houver crédito em publicação legível no idioma; slug não apagado sem crédito ou negado pela política → `not_found`; `erased` → `not_found`. O idioma é obrigatório nos dois modos, porque bio e publicação são por idioma.

### R2. Créditos na revisão

- Campo opcional `credits: { contributorId, role }[]` em `Content`, até `creditsPerRevision` (padrão 16). Cada par aparece no máximo uma vez, e a ordem é preservada.
- Validação em `createPost`, `saveDraft`, `restoreRevision`, `acknowledgeSource`, `completeTranslation`, `acceptProposal` e nas propostas da S3 (`propose_revision`, `propose_translation`): contribuidor ativo na organização e papel no `creditRoles` efetivo (host ou subconjunto da organização). Restaurar, aceitar ou aceitar proposta de agente com contribuidor arquivado ou apagado responde `invalid_input`, como termo arquivado.
- **Créditos de agentes (decisão explícita):** agentes não criam, editam, arquivam nem apagam contribuidores; só humanos com `contributor.manage`. Uma proposta de agente pode trazer `credits` em `Content` e sujeita-se à mesma validação; o crédito não é concedido na run, só depois do aceite humano e nova validação. Nenhum crédito é derivado do agente, da versão ou do executor.
- `TranslationJob.source.credits` traz os créditos da origem. O resultado da tradução os informa como qualquer campo de conteúdo, e o manual orienta copiá-los.
- `getPublished` devolve `credits` resolvidos: `{ contributorId, role, name, slug, bio }`, com a bio no idioma ou `null` e sem os apagados.
- `listPublished` aceita o filtro `contributor?` (ID exato, combinável com `category` e `tag`; o cursor guarda os filtros).
- `compareRevisions` compara `credits` depois de `terms`.

### R3. Discussões

- `setCommentThread(ctx, { postId, language, status, expectedStatus })` abre ou fecha a discussão. Discussão ausente conta como o `threadDefault` efetivo (padrão recomendado `open`); `expectedStatus` usa esse mesmo valor. Fechar não oculta os aprovados; só impede novos comentários e respostas. Enquanto a discussão **não está materializada** (não existe linha em `scriptum_comment_threads`), vale o `threadDefault` efetivo corrente, relido a cada comando. Ao materializar (por `setCommentThread`, por `createComment` ou pela migração), a linha guarda o status e passa a prevalecer sobre qualquer mudança futura do default; linhas existentes (inclusive as criadas `closed` pela migração para publicações anteriores) nunca são alteradas por mudança de `threadDefault`.
- **Criação concorrente:** `setCommentThread` e `createComment` criam a discussão ausente com `INSERT … ON CONFLICT DO NOTHING` seguido de `SELECT … FOR UPDATE` (no fechamento) ou `FOR SHARE` (no comentário), na ordem combinada. Duas criações concorrentes produzem uma linha; `createComment` × `setCommentThread(closed)` tem ordem definida: ou o comentário vê a discussão fechada e falha com `conflict`, ou é criado antes do fechamento (e o fechamento o mantém).

### R4. Comentários

- **Identidade para escrita e `mine` (Q21, Q24):** `createComment`, `reportComment` e `withdrawComment` usam o ator autenticado pelo host; não há identidade no payload. A individualidade por pessoa é garantida pelo host e pela política, não inferida de `Context.actor`; `Context` não muda. O host pode fornecer perfil pseudônimo individual, mas não deve atribuir escritas a ator compartilhado (por exemplo `public-site`); a política pode negá-lo. `mine` compara o ator do contexto ao autor armazenado e segue essa responsabilidade do host/política; `authorId` nunca é exposto em visão, evento ou telemetria.
- `createComment(ctx, { postId, language, requestId, parentId?, body, displayName })`:
  - **Pré-condições:** publicação corrente no idioma e discussão aberta (cria a linha da discussão se ausente, R3, com o `threadDefault` efetivo). O pai, se houver, só é aceito quando `replies` efetivo é `"one"` (padrão recomendado; `"none"` recusa `parentId` não nulo com `invalid_input`, path `parentId`), e deve ser de primeiro nível, da mesma discussão e publicamente visível.
  - **Teto de pendentes:** no máximo o `commentsPerAuthorPending` efetivo (host ou organização) de comentários `pending` não removidos por autor na organização; acima disso, `conflict` (Q23). A paginação de `listMyComments` é independente do teto: usa `pageSize` e nunca é reduzida nem substituída pelo valor do teto.
  - **Corpo** (Q02): texto puro de até `commentBody` caracteres, normalizado em NFC, sem espaços nas pontas e sem caracteres de controle além de `\n`.
  - **Estado inicial e `moderation` efetivo:** em `"policy"` (padrão recomendado), `approved` se a política conceder `comment.publish`, e `pending` caso contrário. Em `"pre"`, o comentário nasce sempre `pending` e **`comment.publish` não é pedido à política em `createComment`**: as únicas ações consultadas são `comment.create` e `publication.read` no idioma (configuração só restringe; não há consulta para aprovação direta). Em `"policy"`, a decisão sobre `comment.publish` é pedida **na mesma tentativa** que `comment.create` e `publication.read`, com a mesma `policyVersion`, e conferida sob a versão travada. Versão divergente refaz as três decisões, até três vezes (D05). Uma revogação de `comment.publish` confirmada antes da escrita resulta em `pending`.
  - **Persistência:** grava `onRevisionId` e `request_hash` (SHA-256 do payload canônico).
  - **Retorno:** `{ commentId, state, created, removal }`. O retry segue a invariante 12.
- `withdrawComment(ctx, { commentId, confirm: true })`: só o autor retira o próprio comentário, mesmo sem `comment.create` (Q12 c). `confirm` ausente ou falso é `invalid_input` (path `confirm`) na etapa de entrada, antes de humano, busca e autoria. Não removido passa a `withdrawn`, anula corpo, nome, hash e as notas das decisões daquele comentário (invariante 10); emitir `comment.removed`; já removido responde `conflict`. Exige humano sem delegação (invariante 5).
- **Visão pública de um comentário:** `commentId`, `parentId`, `displayName`, `body`, `createdAt`, `approvedAt`, `onRevisionId` e `mine` (verdadeiro quando o ator do contexto é igual ao autor armazenado; a garantia de identidade individual é do host/política; falso para autor apagado). Nunca `authorId` (Q24). Removidos com respostas visíveis aparecem como marcadores (`removed: true`, sem corpo nem nome). Respostas de pai rejeitado seguem `rejectedParentReplies` (R9): no padrão `hidden` ficam ocultas; em `visibleWithoutParent` aparecem com `parentId: null`, sem qualquer dado do pai (corpo, nome, ID ou marcador), inclusive se o pai rejeitado for depois removido, sem mudar o estado. A resposta continua armazenada como segundo nível; responder a ela (`parentId` igual ao ID dessa resposta) é recusado com `conflict`, pois pai só pode ser de primeiro nível.
- `listComments(ctx, { postId, language, cursor?, limit? })`: só visíveis e marcadores, ordem `(first_approved_at, comment_id)` ascendente, cursor opaco vinculado à organização, ao post e ao idioma.
  - **Garantia** (a mesma da R8 da 003 e de `listPublished`): um item visível durante toda a paginação aparece exatamente uma vez. Um item aprovado, rejeitado ou removido no meio pode aparecer ou faltar, e o evento correspondente informa. Ocultar e reaprovar mantém `first_approved_at`.
- `listMyComments(ctx, { postId?, language?, cursor?, limit? })`: exceção explícita de política (Q19): não pede ação à política, só exige humano sem delegação e filtra pelo autor do contexto. Devolve os comentários não removidos do próprio autor (inclusive `pending` e `rejected`), sem notas nem motivos, paginados por `(created_at, id)`, cursor vinculado à organização, ao autor, ao post e ao idioma. `postId` desconhecido resulta em página vazia.

### R5. Moderação

- `moderateComment(ctx, { commentId, expectedState, decision, reason?, note? })`:
  - `approve` vai de `pending` ou `rejected` para `approved`, e `reject` vai de `pending` ou `approved` para `rejected`.
  - `reason` é obrigatório em `reject`: `spam | abuse | off_topic | personal_data | legal | other`.
  - `note` é privada, até `moderationNote` caracteres; é anulada em qualquer remoção (invariante 10).
  - Estado diferente do esperado, ou comentário removido, responde `conflict`.
  - A primeira aprovação grava `first_approved_at`; emitir `comment.moderated`.
- `redactComment(ctx, { commentId, reason, confirm: true })`: `reason` é **obrigatório** e da mesma lista enumerada de `reject` (`invalid_input` se ausente ou inválido); `confirm: true` é validado na entrada. Comentário não removido passa a `removed`, `removal = redacted`, corpo, nome, hash e notas anulados; grava decisão `redact` (`origin = human`, `actor_id` do moderador, `from_state = to_state` = estado corrente, `reason` enumerado, sem `note`); emite `comment.moderated` (`decision: "redact"`, `reason`) e `comment.removed` (`removal: "redacted"`). A decisão aparece em `getCommentHistory`. É irreversível; já removido → `conflict`.
- `listModerationQueue(ctx, { language, state?, reported?, cursor?, limit? })`:
  - padrão `pending`; `reported: true` filtra comentários com ao menos uma denúncia;
  - ordem estável `(created_at, comment_id)` ascendente, com cursor vinculado à organização, ao idioma e aos filtros, e a mesma garantia fraca de `listComments` (um comentário que muda de estado no meio pode aparecer ou faltar);
  - cada item traz corpo, nome, contagem de denúncias e motivos agregados, nunca denunciantes;
  - a contagem é informação, não chave de ordem, para não instabilizar o cursor.
- `getCommentHistory(ctx, { commentId })`: estado, remoção, se o autor foi apagado, decisões em ordem (origem, moderador ou `null`, decisão, origem e destino, motivo, nota se não anulada, instante) e denúncias por motivo.

### R6. Denúncias

- `reportComment(ctx, { commentId, reason })`: só sobre um comentário visível, com os motivos de `reject`. Repetir pelo mesmo ator devolve `{ reportId, created: false }`. Nunca muda o estado (Q13).

### R7. Eliminação de dados pessoais

- Chamada confiável do host, sem contexto: `eraseCommenter({ organizationId, actorId, limit? })`.
  - `limit` é inteiro de 1 a `eraseBatch` efetivo; fora disso `invalid_input` (path `limit`). Omitido, vale `min(100, eraseBatch efetivo)`.
  - Aplica a invariante 10 em lotes, em ordem de ID:
    - anula `author_id` e `request_id` de **todos** os comentários do ator e grava `author_erased_at`;
    - os não removidos passam a `erased` (corpo, nome, hash e notas anulados; emitir `comment.removed` com `removal: "erased"` por item); `withdrawn` e `redacted` mantêm a remoção (as notas já foram anuladas na remoção anterior);
    - anula `reporter_id` das denúncias do ator.
  - **Retorno:** `{ comments, reports, remaining }`. Repetir sem pendências não gera efeito nem evento.
- Decisões não são apagadas nem têm estado alterado; a eliminação de um comentário não removido anula a `note` das decisões dele como na invariante 10. As de origem `policy` já não guardam ator (invariante 7). As de origem `human` guardam moderadores, que são atores do host sob outra base legal (Q07). Se o ator apagado também moderou, essas decisões ficam e o manual explica.
- `eraseContributor` (R1) cobre os dados do contribuidor, inclusive as bios. A limpeza dos dados sensíveis das execuções encerradas da S3 é responsabilidade da S3 desde a introdução: automática pelo host após 30 dias configuráveis e antecipável sob demanda, preservando integralmente as propostas editoriais — inclusive `result`, em todos os estados —, as publicações, o histórico e o ledger; dados de execução são distintos. A S4 não implementa essa limpeza.

### R8. Políticas e paridade

- **Ações novas** (todas recebem `postId` quando conhecido; nenhuma mudança na porta, Q12):

  | Ação | Idioma pedido |
  | --- | --- |
  | `contributor.manage` | `*` para identidade, arquivamento e eliminação; o idioma da bio em `localizeContributor` |
  | `contributor.read` | idioma da leitura |
  | `comment.create` | idioma do comentário |
  | `comment.publish` | idioma do comentário; só é pedida em `moderation: "policy"` (em `"pre"`, nunca) |
  | `comment.read` | idioma do comentário |
  | `comment.report` | idioma do comentário |
  | `comment.moderate` | idioma do comentário |

- **Exceção `listMyComments`:** é a única operação nova com contexto que não consulta a política (Q19); continua exigindo humano sem delegação e só devolve os próprios comentários.
- **Políticas permissivas:** `() => true` passa a conceder as sete ações, inclusive `comment.publish`, que dispensa a moderação prévia. O quickstart lista ações explícitas, e as notas de release mandam revisar.
- **Paridade:** toda operação com contexto entra nas duas entradas e na matriz A07/C06/C12, com prova de mutação. `eraseCommenter` fica fora da matriz, com teste próprio.
- **Ferramentas MCP:**
  - 17 novas: `create_contributor`, `update_contributor`, `localize_contributor`, `archive_contributor`, `erase_contributor`, `list_contributors`, `get_contributor`, `set_comment_thread`, `create_comment`, `withdraw_comment`, `list_comments`, `list_my_comments`, `report_comment`, `moderate_comment`, `redact_comment`, `list_moderation_queue` e `get_comment_history`.
  - Destrutivas: `erase_contributor`, `redact_comment` e `withdraw_comment` exigem `confirm: true` na entrada e levam a anotação `destructiveHint: true`. As leituras levam `readOnlyHint`.
  - **Aviso de upgrade:** `createAuthoringTools` devolve todas as definições, então um host que monta a lista inteira passa a expor as 17 ferramentas sem mudar código. Filtre pelo nome antes de atualizar (notas de release e `mcp.md`). O MCP documental continua somente leitura.

### R9. Configuração de comunidade

Preferências de produto que podem coexistir entre hosts e organizações viram opções com o padrão recomendado. A política continua sendo a única autorização; configuração não concede ação, não escolhe organização ou idioma, não altera dados existentes e não cria recursos fora do escopo.

```ts
type CommunityPreferences = {
  threadDefault: "open" | "closed"
  moderation: "policy" | "pre"
  replies: "one" | "none"
  rejectedParentReplies: "hidden" | "visibleWithoutParent"
  creditRoles: string[]
}
type CommunityLimits = Partial<Pick<Limits, "commentBody" | "displayName" | "moderationNote"
  | "commentsPerAuthorPending" | "contributorName" | "contributorBio"
  | "creditsPerRevision" | "eraseBatch">>
type CommunitySettings = Partial<CommunityPreferences> & { limits?: CommunityLimits }
```

**Fontes, teto e precedência:**

1. **Padrão embutido:** o recomendado abaixo quando o host nada configura; cada limite omitido usa o padrão da tabela de [limites](#opções-e-limites-propostos-configuráveis).
2. **Host:** `createScriptum.community?: Partial<CommunityPreferences>` é validado no início; valor inválido (campo desconhecido, tipo/valor fora das listas, `creditRoles` vazio ou slug inválido) lança erro de configuração sem iniciar o serviço. Limites não entram em `community`: a **fonte única** é `createScriptum.limits?: Partial<Limits>`, validado no início; cada campo é parcialmente opcional (inclusive os internos `commentsPerAuthorPending`, `creditsPerRevision` e `eraseBatch`) e o valor efetivo do host (override ou padrão embutido) é o teto global intransponível.
3. **Organização:** porta opcional `communitySettings` fornecida pelo host devolve `Partial<CommunitySettings> | null` (nunca payload), validada a cada comando:
   ```ts
   interface CommunitySettingsPort {
     get(input: { organizationId: string }): Partial<CommunitySettings> | null | Promise<Partial<CommunitySettings> | null>
   }
   ```
   Cada campo preenchido substitui o valor do host; `creditRoles` da organização é subconjunto não vazio de `creditRoles` do host; `limits` da organização é explicitamente **restritivo** e parcialmente opcional: cada campo presente pode apenas reduzir dentro de 1..valor efetivo do host, nunca aumentá-lo, e campos omitidos mantêm o host/padrão. Configuração malformada da organização (campo desconhecido, tipo/valor inválido, limite fora de 1..teto ou papel fora do host) é erro de programação: lança com telemetria `internal_error`, sem efeito. Rejeição da porta é `unavailable` retryable, sem efeito. Ausência/`null` usa o host.
4. **Estado explícito do recurso:** linha de discussão materializada (criada por `setCommentThread`, por `createComment` ou semeada `closed` pela migração para publicações anteriores) prevalece sobre `threadDefault`; enquanto ausente, vale o `threadDefault` efetivo corrente. `parentId`, corpo e limites são validados pela configuração efetiva do comando; créditos já gravados e papéis antigos não são reescritos quando `creditRoles` muda.

**Campos, valores e padrões recomendados:**

| Campo | Valores | Padrão recomendado | Efeito |
| --- | --- | --- | --- |
| `threadDefault` | `"open"`, `"closed"` | `"open"` | Status da discussão enquanto não materializada e o usado ao criá-la; linha explícita (inclusive `closed` da migração) nunca é reescrita (Q18). |
| `moderation` | `"policy"`, `"pre"` | `"policy"` | Em `"policy"`, `comment.publish` permite `approved` direto; em `"pre"`, todo comentário nasce `pending`, `comment.publish` não é pedido e só `moderateComment` aprova. Nunca dispensa `comment.create`/`comment.moderate` nem cria modo pós sem política (Q04). |
| `replies` | `"one"`, `"none"` | `"one"` | `"one"` aceita pai de primeiro nível e respostas; `"none"` recusa `parentId` não nulo (`invalid_input`). Respostas existentes continuam legíveis ao mudar para `"none"` (Q05). |
| `rejectedParentReplies` | `"hidden"`, `"visibleWithoutParent"` | `"hidden"` | Resposta `approved` de pai `rejected` fica oculta no padrão; em `"visibleWithoutParent"` aparece sem o pai (`parentId: null`, sem corpo/nome/ID/marcador), inclusive se o pai rejeitado for depois removido. A resposta continua armazenada como segundo nível e responder a ela é recusado (`conflict`); em ambos os modos o estado da resposta não muda; pai reaprovado restaura a estrutura (Q22). |
| `limits` | parcialmente opcional: `commentBody`, `displayName`, `moderationNote`, `commentsPerAuthorPending`, `contributorName`, `contributorBio`, `creditsPerRevision`, `eraseBatch` | padrão embutido ou `createScriptum.limits` | Fonte única em `createScriptum.limits`; organização só reduz campo a campo dentro de 1..valor efetivo do host; campos omitidos herdam. `0`, não inteiro, desconhecido ou acima é inválido. Mudança vale para comandos seguintes; conteúdo existente não é reescrito (Q23). |
| `creditRoles` | lista não vazia de slugs `a-z` e hífens | `["author", "editor", "translator", "illustrator", "photographer", "reviewer"]` | Papel efetivo precisa estar na lista; organização escolhe subconjunto do host; créditos existentes permanecem. `author` aqui é papel público de crédito, distinto do autor técnico `author_id` (Q10). |

**Regras gerais:** a configuração efetiva é lida uma vez por comando depois da entrada e da exigência de humano/delegação, e antes da política; mudanças valem para comandos seguintes. Ela não altera acessibilidade, SEO, mídia, idioma, identidade ou dados existentes. Leitura de contribuidores (`listContributors`/`getContributor`) usa `pageSize` (limite global do host) e devolve a bio existente no idioma mesmo que `contributorBio` seja reduzido depois; `contributorName`, `contributorBio`, `creditsPerRevision`, `commentBody`, `displayName` e `moderationNote` são validados nas escritas novas. `eraseCommenter` usa o `eraseBatch` efetivo como teto do `limit` e, omitido, `min(100, eraseBatch efetivo)`. O teto `commentsPerAuthorPending` efetivo vale para a criação por autor; `listMyComments` pagina por `pageSize`, independente do teto. O mapa privado do host `contributorId → slug antigo/novo` (R1/Eventos) é responsabilidade do host e não é exposto. Testar padrão, sobrescrita da organização (parcial, incluindo `limits` e `rejectedParentReplies`), precedência do estado explícito, valor inválido de host (lança no startup), valor inválido de organização (lança sem efeito), porta indisponível (`unavailable` sem efeito), ordem das verificações (configuração antes da política) e que nenhuma configuração substitui uma negação da política (M16).

## Contratos de aplicação

Mesmas regras das specs 002 e 003: contexto confiável separado do payload, validação no servidor, `Result` com os códigos existentes (nenhum código novo), propriedades desconhecidas recusadas, sem HTTP. “Humano ou agente” significa contexto sem `delegationId`.

| Comando | Ator | Política (idioma) | Estado exigido / efeito | Retorno | Erros específicos |
| --- | --- | --- | --- | --- | --- |
| `createContributor` | humano | `contributor.manage` (`*`; com bio, também no idioma) | Cria `active`, `version = 1` | `{ contributorId, version }` | `conflict` (slug ou `actorId` em uso); `invalid_input` (mídia, idioma, bio) |
| `updateContributor` | humano | `contributor.manage` (`*`) | Não apagado, versão esperada | `{ contributorId, version }` | `conflict` (versão, slug, `actorId`, apagado); `invalid_input` (mídia) |
| `localizeContributor` | humano | `contributor.manage` (idioma) | Não apagado; grava a bio | `{ contributorId, language }` | `conflict` (apagado) |
| `archiveContributor` | humano | `contributor.manage` (`*`) | `active → archived`; idempotente em `archived` | `{ contributorId, archived }` | `conflict` (apagado) |
| `eraseContributor` | humano | `contributor.manage` (`*`) | `confirm` na entrada; `→ erased` | `{ contributorId }` | `invalid_input` (sem `confirm`); `conflict` (apagado) |
| `listContributors` | humano ou agente | editorial: `contributor.read`; público: `publication.read` por publicação | Público só com crédito publicado legível; idioma obrigatório | `{ items, cursor }` | `invalid_input` (idioma) |
| `getContributor` | humano ou agente | editorial por `contributorId`: `contributor.read`; público por `slug`: `publication.read` | Idem; `language` obrigatório | editorial: `{ contributorId, name, slug, avatarMediaKey, bio, state, version, actorId }`; público: `{ contributorId, name, slug, avatarMediaKey, bio }` | `not_found` (inclui apagado) |
| `setCommentThread` | humano | `comment.moderate` (idioma, `postId`) | Status esperado; cria discussão se ausente | `{ postId, language, status }` | `conflict` (status) |
| `createComment` | humano | `comment.create` + `publication.read`; em `moderation: "policy"`, `comment.publish` decide o estado inicial; em `"pre"`, `comment.publish` não é pedida | Publicação, discussão aberta, pai visível de primeiro nível, teto de pendentes | `{ commentId, state, created, removal }` | `not_found` (sem publicação); `conflict` (fechada, pai, teto); `key_conflict` |
| `withdrawComment` | humano, autor | nenhuma (Q12 c) | `confirm` na entrada; não removido `→ withdrawn` | `{ commentId, removal }` | `invalid_input` (sem `confirm`); `access_denied` (não é o autor); `conflict` (removido) |
| `listComments` | humano ou agente | `comment.read` + `publication.read` (idioma, `postId`) | Visíveis e marcadores | `{ items, cursor }` | `not_found` (sem publicação) |
| `listMyComments` | humano | nenhuma (Q19, exceção) | Só os próprios não removidos | `{ items, cursor }` | — |
| `reportComment` | humano | `comment.report` | Comentário visível | `{ reportId, created }` | `conflict` (não visível) |
| `moderateComment` | humano | `comment.moderate` | Estado esperado, não removido | `{ commentId, decisionId, state }` | `conflict`; `invalid_input` (motivo) |
| `redactComment` | humano | `comment.moderate` | `confirm` e `reason` na entrada; não removido `→ redacted` | `{ commentId, decisionId }` | `invalid_input` (sem `confirm` ou motivo); `conflict` |
| `listModerationQueue` | humano ou agente | `comment.moderate` (idioma) | Filtros e cursor estáveis | `{ items, cursor }` | — |
| `getCommentHistory` | humano ou agente | `comment.moderate` | — | histórico (R5) | — |
| `eraseCommenter` | host (sem contexto) | — | Lote (`limit` 1..`eraseBatch`; omitido, `min(100, eraseBatch)`); idempotente | `{ comments, reports, remaining }` | `invalid_input` (`limit`) |

Os comandos de conteúdo existentes aceitam `credits` sem ação nova: atribuir crédito é editar a revisão. `getPublished`, `listPublished`, `compareRevisions` e `getTranslationJob` são estendidos conforme R2.

### Ordem de verificações por comando

Padrão documentado: contexto → entrada → exigência de humano ou de ausência de delegação → configuração de comunidade → política → busca e estado. Linhas concretas, cada uma fixada em teste nas duas entradas (M09). `confirm`, `reason` de `redactComment` e `limit` de `eraseCommenter` são entrada: ausentes ou inválidos resultam em `invalid_input` antes de humano/delegação, configuração, política e busca, inclusive para ID desconhecido. A exceção `listMyComments` não lê configuração de comunidade nem política.

| Comando | Ordem |
| --- | --- |
| `createContributor`, `listModerationQueue` | padrão: contexto → entrada → humano/delegação → configuração → política → busca/efeito |
| `eraseCommenter` | chamada do host (sem contexto) → entrada (`limit`) → configuração (`eraseBatch` efetivo) → efeito (sem política) |
| `listContributors`, `getContributor` editorial | contexto → entrada (inclui `language` habilitado) → delegação → configuração → política no idioma → leitura |
| `getContributor` público | contexto → entrada (`slug`, `language`) → delegação → configuração → resolver slug → política (`publication.read`) → `not_found` se negado, sem crédito ou apagado |
| `updateContributor`, `eraseContributor` | contexto → entrada (inclui `confirm`) → humano → configuração → **busca do contribuidor** → política → trava de contribuidores (exclusiva) → relê estado (apagado → `conflict`) → efeito |
| `localizeContributor`, `archiveContributor` | contexto → entrada (inclui `language`/`bio`) → humano → configuração → **busca do contribuidor** → política → trava de contribuidores (exclusiva) → relê estado (`erased` → `conflict`) → efeito |
| `setCommentThread`, `listComments` | padrão: contexto → entrada → humano/delegação → configuração → política com o `postId` informado → busca e estado |
| `createComment` | contexto → entrada → humano → configuração (`moderation`, `threadDefault`, `replies`, `commentsPerAuthorPending`) → política (`comment.create`, `publication.read`; em `moderation: "policy"` também `comment.publish`, com `policyVersion`; em `"pre"` nunca `comment.publish`) → busca da publicação e discussão → estado e teto |
| `withdrawComment` | contexto → entrada (`confirm`) → humano → configuração → **busca** → autoria (`access_denied`) → estado (sem política) |
| `reportComment`, `moderateComment`, `redactComment`, `getCommentHistory` | contexto → entrada (inclui `reason`) → humano (exceto leitura) → configuração → **busca** → política no idioma e post do comentário → estado |
| `listMyComments` | contexto → entrada → humano → leitura filtrada pelo autor, sem configuração de comunidade e sem política (exceção) |

### O que uma resposta revela

| Comando | ID desconhecido, ator autorizado | Existente, idioma negado ou não autorizado | Contexto delegado |
| --- | --- | --- | --- |
| `updateContributor`, `localizeContributor`, `archiveContributor`, `eraseContributor` | `not_found` | `access_denied` | `access_denied` |
| `getContributor` editorial, `setCommentThread`, `createComment`, `listComments` | `not_found` | `access_denied` (política antes da busca) | `access_denied` |
| `getContributor` público | `not_found` | `not_found` (negado = desconhecido) | `access_denied` |
| `withdrawComment` | `not_found` | `access_denied` (não autor; IDs não são segredo na organização, Q03 da 003) | `access_denied` |
| `reportComment`, `moderateComment`, `redactComment`, `getCommentHistory` | `not_found` | `access_denied`, sem post nem idioma na mensagem | `access_denied` |
| `listMyComments` | página vazia | — | `access_denied` |

### Opções e limites propostos (configuráveis)

Opções:

- `community`: `Partial<CommunityPreferences>` com padrões `threadDefault: "open"`, `moderation: "policy"`, `replies: "one"`, `rejectedParentReplies: "hidden"` e `creditRoles: ["author", "editor", "translator", "illustrator", "photographer", "reviewer"]` (slugs `a-z` e hífens). Limites ficam exclusivamente em `limits` (fonte única, parcialmente opcional, inclusive `commentsPerAuthorPending`, `creditsPerRevision` e `eraseBatch`). `communitySettings` da organização aceita `Partial<CommunitySettings>`; `creditRoles` é subconjunto não vazio do host e `limits` só reduz campo a campo dentro do teto (Q04, Q05, Q10, Q18, Q22).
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
| `eraseBatch` | 100 (1–500 no host; teto do `limit` de `eraseCommenter`; omitido usa `min(100, eraseBatch efetivo)`) |
| Páginas | `pageSize` |

## Eventos

Gravados na mesma transação, pelo contador de entrega existente. Só identificadores, idiomas, estados e códigos (invariante 11). O slug de contribuidor fica fora, porque é derivado de nome pessoal e o log não se apaga.

| Evento | Dados |
| --- | --- |
| `contributor.created` / `updated` / `localized` / `archived` / `erased` | `contributorId` (+ `language` em `localized`) |
| `comment.thread_changed` | `postId`, `language`, `status` |
| `comment.created` | `commentId`, `postId`, `language`, `parentId`, `state` |
| `comment.moderated` | `commentId`, `postId`, `language`, `decisionId`, `decision` (`approve`, `reject`, `redact`), `from`, `to`, `reason?` |
| `comment.removed` | `commentId`, `postId`, `language`, `removal` (`withdrawn`, `redacted`, `erased`; um por transição de não removido para removido, inclusive em lote de `eraseCommenter`) |

Pela Q20 (a + d), denúncias não emitem evento; a fila serve aos moderadores. `publication.published` não muda. Como os eventos não carregam slug, o manual exige que o host mantenha um **mapa privado `contributorId → slug antigo/novo`** e invalide as páginas dos dois slugs em `contributor.updated`/`contributor.erased`, além de `publication.*`; a discussão é invalidada em `comment.*`. O mapa é do host, privado, e não é exposto pelo Scriptum.

## Concorrência e travas

**Ordem combinada com a S3** (conferida no rebase):

política (compartilhada) → post → agente → agenda de agente → run → aprovação → orçamento → agendamento de publicação ou proposta → taxonomia → **contribuidores** → **discussão** → **pendentes do autor** → **comentário (inclusive pai)** → contador de eventos.

Nenhum comando trava depois do primeiro evento. Os comandos de taxonomia seguem sem travar post; os de contribuidor travam a linha/locks de contribuidores antes de qualquer escrita na revisão e depois da taxonomia.

- **Contribuidores:**
  - trava consultiva por organização (`scriptum.contributors:<org>`), **compartilhada** para quem atribui créditos e **exclusiva** para criar, mudar slug/vínculo, `localizeContributor`, arquivar e apagar (Q15, item 6 da issue #6);
  - `localizeContributor` adquire a trava exclusiva **antes de reler o estado** do contribuidor, ficando serializado com `eraseContributor`. Se a eliminação confirmar primeiro, `localizeContributor` relê `erased` e responde `conflict`; se a bio confirmar primeiro, `eraseContributor` espera a trava, apaga a bio no lote seguinte e não deixa bio residual. O mesmo vale para `updateContributor` e `archiveContributor` ante `eraseContributor`.
- **`createComment`:**
  1. Post em `FOR SHARE`: lê uma publicação estável e só disputa com `publish` e `unpublish`.
  2. Discussão: `INSERT … ON CONFLICT DO NOTHING` e depois `SELECT … FOR SHARE`, para que comentários não se serializem entre si; ausência cria a linha `open`.
  3. Pendentes do autor sob trava consultiva exclusiva por organização e autor (`scriptum.pending:<org>:<author>`); só serializa pedidos do mesmo autor e impede que pedidos simultâneos ultrapassem o teto.
  4. Pai em `FOR SHARE` (inclusive quando é marcador de removido).
  5. Insere o comentário.
- **`setCommentThread`:** política → post `FOR SHARE` → discussão `INSERT … ON CONFLICT DO NOTHING` e `FOR UPDATE` (ordem: post antes da discussão).
- **Comandos sobre um comentário:** `moderateComment`, `redactComment`, `withdrawComment` e `getCommentHistory` seguem política → comentário `FOR UPDATE` (os de escrita) ou leitura simples (`getCommentHistory`), sem travar o post.
- **`reportComment`:** política → comentário `FOR SHARE`, sem travar o post. **Corrida aceita:** uma denúncia concorrente com `unpublish` pode confirmar sobre um post recém-retirado. É inofensiva (sem efeito público) e fica documentada.
- **`eraseCommenter`:** comentários do ator em ordem de ID → denúncias → contador; cada transação de lote não mistura comandos.
- **Corridas com dono definido:**
  - duas decisões com o mesmo estado esperado;
  - decisão × retirada;
  - resposta × rejeição do pai;
  - criação × `unpublish`, × fechamento e **criação concorrente de discussão** (duas `createComment` na discussão ausente; `createComment` × `setCommentThread`);
  - `localizeContributor` × `eraseContributor` (e `update`/`archive` × `erase`);
  - atribuição × arquivamento;
  - dois `createComment` com o mesmo `requestId` (restrição única);
  - criação × revogação de `comment.publish`.

## Migração `0005_community.sql` e compatibilidade

Pré-requisito: `0004` aplicada. A migração é aditiva. Meta: escritores da versão anterior seguem online (P17).

| Objeto | Definição | Proteção |
| --- | --- | --- |
| `scriptum_contributors` | `organization_id`, `id`, `name?`, `slug?`, `actor_id?`, `avatar_media_key?` (FK composta para `scriptum_media`), `state` (`active`, `archived`, `erased`), `version`, `created_by`, `created_at` | Únicos parciais `(org, slug)` e `(org, actor_id)` com valor não nulo; `CHECK`: fora de `erased`, `name` e `slug` são obrigatórios (NOT NULL) e `actor_id`/`avatar_media_key` são opcionais; em `erased`, os quatro são nulos |
| `scriptum_contributor_bios` | PK `(org, contributor_id, language)` | Linhas apagadas em `eraseContributor`: são dados pessoais, não histórico |
| `scriptum_revision_credits` | `(org, revision_id, contributor_id, role, ordinal)`, PK `(org, revision_id, contributor_id, role)`; índice por contribuidor | Gatilho contra `UPDATE` e `DELETE`. Inserção tardia por SQL manual: mesma limitação do item 7 da issue #6 |
| `scriptum_comment_threads` | PK `(org, post_id, language)`, `status`, FK post | Na Q18 (d), a migração insere `closed` para cada par com publicação corrente |
| `scriptum_comments` | `id`, `post_id`, `language`, `parent_id?` (FK composta), `author_id?`, `author_erased_at?`, `request_id?`, `request_hash?`, `display_name?`, `body?`, `state`, `on_revision_id` (FK), `created_at`, `first_approved_at?`, `removal?`, `removed_at?` | Único `(org, author_id, request_id)` (nulos não colidem). `CHECK`: `author_id IS NULL` ⇔ `author_erased_at IS NOT NULL` ⇔ `request_id IS NULL`; `removal IS NOT NULL` ⇒ `body`, `display_name` e `request_hash` nulos. Gatilho permite só: `state`; `first_approved_at` de nulo para valor; remoção (de nulo para valor, nunca o inverso nem a troca); anulação de autor e pedido |
| `scriptum_comment_decisions` | `id`, `comment_id`, `origin` (`human`, `policy`), `actor_id?`, `decision` (`approve`, `reject`, `redact`), `from_state`, `to_state`, `reason?`, `note?`, `created_at` | `CHECK (origin = 'human') = (actor_id IS NOT NULL)`; `CHECK decision = 'redact' ⇒ reason IS NOT NULL`; gatilho recusa `DELETE` e todo `UPDATE` além de anular `note` |
| `scriptum_comment_reports` | PK `(org, id)` (`report_id`), `comment_id`, `reporter_id?`, `reason`, `created_at` | Único parcial `(org, comment_id, reporter_id) WHERE reporter_id IS NOT NULL`; `reporter_id` nulo é o marcador de eliminação; gatilho recusa `DELETE` e todo `UPDATE` além de anular `reporter_id` |
| Índices | Público: `(org, post_id, language, first_approved_at, id)` com `state = 'approved' AND removal IS NULL`. Fila: `(org, language, state, created_at, id)`. Meus: `(org, author_id, created_at, id)`. Pendentes por autor: parcial com `state = 'pending' AND removal IS NULL` | — |

- **Dados existentes:** nenhuma reescrita. Revisões antigas ficam sem créditos. Pela Q18 (d), as discussões das publicações existentes nascem fechadas, e as publicações novas, abertas. Publicações feitas por escritores antigos depois do commit da migração ganham discussão implícita aberta: o manual manda revisar a política (`comment.create`) antes de liberar.
- **API:** `Content.credits`, as visões, `PolicyAction` e os eventos crescem de forma aditiva. `switch` exaustivo precisa tratar os novos valores. Implementações próprias de `StoreTransaction` ganham primitivas, listadas nas notas. Clientes antigos não preservam `credits` em novos rascunhos. O host pode filtrar as 17 ferramentas MCP.
- **Rollout:**
  - **0.5.0 e 0.6.0 após a `0005`:** depois de aplicar `0005`, escritores das versões 0.5.0 (S3a) e 0.6.0 (S3b) seguem online; uma instância 0.5.0/0.6.0 que chama `migrate` na partida é recusada por não conhecer a migração, então a subida para 0.7.0 substitui essas instâncias sem chamar migrador antigo. Se partissem de 0.4.0/0.4.1, aplicam também `0004`.
  - **0.4.0 / 0.4.1 → 0.7.0:** o migrador 0.7.0 aplica `0004` e `0005` pendentes na mesma transação (travas mantidas até o fim, conforme o manual de operações). A sequência recomendada é `0.4.1` → S3a `0.5.0` → S3b `0.6.0` → S4 `0.7.0`; escritores 0.4.0 seguem online se a `0004` permitir, conforme o contrato de atualização da S3. `0.4.1` não tem migração.

## Aceite

Todos os testes rodam contra PostgreSQL real (16 e 18 na CI), com conexões independentes e barreiras determinísticas, sem temporizações. Os efeitos são verificados no banco. Os arquivos seguem o padrão `test/m*-*.test.ts`. M01–M14 e M16 formam o gate; M15 é informativo e não altera contrato.

| ID | Evidência |
| --- | --- |
| M01 | **Primeiro teste: autoria, isolamento e histórico.**<br>**Montagem:** organizações A e B com o mesmo slug, posts publicados em `en` e `pt-BR`, política por ator, ação e idioma.<br>**Autoria e visibilidade:** a primeira asserção é `expect(scriptum).toHaveProperty("createComment")`, para o vermelho ser de asserção. O leitor L comenta em `pt-BR` em A: o comentário nasce `pending`, com `author_id = L` no banco, e um payload com `authorId` resulta em `invalid_input` sem linha. O comentário fica fora de `listComments` em `pt-BR` e em `en`, e fora da organização B.<br>**Moderação determinística:** M_en (só `comment.moderate` em `en`) recebe `access_denied`. M_pt e M_pt2 decidem em paralelo com `expectedState: pending`; ambos leem o estado e param numa **barreira**. Libera-se **primeiro M_pt** e aguarda-se o commit; depois se libera M_pt2. M_pt vence (`origin = human`, `actor_id = M_pt`) e M_pt2 recebe `conflict`. O histórico tem exatamente uma decisão, e o comentário passa a aparecer só em `pt-BR` de A.<br>**Integridade:** `UPDATE` e `DELETE` diretos na decisão falham. O ID usado na organização B responde `not_found`. |
| M02 | Créditos: atribuição em `saveDraft`, imutável no banco e distinta de `author_id`. Contribuidor arquivado, apagado ou de outra organização é recusado sem efeito; par repetido e papel fora de `creditRoles` resultam em `invalid_input`. `getTranslationJob` devolve `source.credits`; tradução copia e aceite valida. `getPublished` resolve créditos com bio ou `null`; `listPublished` filtra por `contributor`; `compareRevisions` mostra `credits`. Aprovação não é herdada. Proposta de agente com créditos (S3) segue a mesma validação no aceite. |
| M03 | Perfis, formatos e idioma: `listContributors`/`getContributor` exigem `language` habilitado (`invalid_input` se ausente); bio no idioma ou `null` sem fallback; escopo editorial (`contributor.read`) inclui arquivados; escopo público (`publication.read` por publicação) só lista quem tem crédito publicado legível; ordem e cursor estáveis. Slug único por organização e livre depois de `erase`; mesmo slug em duas organizações. `updateContributor` com versão antiga → `conflict`. `erase` sem `confirm` → `invalid_input` antes de humano/política; com `confirm`, colunas pessoais, avatar e vínculo nulos, bios apagadas, créditos fora das leituras públicas, revisões intactas; `erased` responde `conflict` em update/localize/archive/erase e `not_found` nas leituras. **Corrida com barreira:** `localizeContributor` × `eraseContributor` nos dois ordenamentos — ou a bio confirma e a eliminação a apaga depois, ou a eliminação confirma e a bio recebe `conflict`; nenhuma bio residual no banco depois da eliminação. |
| M04 | Criação de comentário, idempotência e discussão: sem publicação, `not_found`; discussão fechada, pai rejeitado, pai de segundo nível ou teto de pendentes, `conflict`. `comment.publish` produz `approved` com decisão `origin = policy` e `actor_id` nulo. Dois `createComment` concorrentes com o mesmo `requestId` geram uma linha; payload diferente resulta em `key_conflict`. Retry depois de `withdrawn` devolve o existente com `removal` e sem nova linha; retry depois de `eraseCommenter` cria um comentário novo. **Criação concorrente de discussão com barreira:** duas `createComment` na discussão ausente produzem uma linha na discussão e dois comentários; `createComment` × `setCommentThread(closed)` tem vencedor definido (comentário vê fechada → `conflict`, ou é criado antes e permanece). Limites e caracteres de controle resultam em `invalid_input` sem efeito. `listMyComments` pagina só os próprios não removidos, inclusive pendentes/rejeitados, e funciona mesmo com política que nega tudo (exceção Q19). |
| M05 | Moderação sob concorrência, com barreiras: decisão × retirada nas duas ordens; resposta × rejeição do pai; `createComment` × `unpublish` e × fechamento. **Corrida de créditos com barreira:** escrita que atribui créditos (por exemplo `saveDraft` ou aceite) × `archiveContributor` — a atribuição toma a trava de contribuidores compartilhada e revalida contribuidor ativo; o arquivamento toma a exclusiva. Se o arquivamento confirma primeiro, a escrita revalida e recebe `invalid_input` sem gravar rascunho nem créditos; se a atribuição confirma primeiro, o arquivamento espera e o crédito permanece na revisão; nunca há crédito parcial. Revogação de `comment.moderate` entre a decisão e a escrita leva a nova decisão e negativa, sem efeito. Revogação de `comment.publish` confirmada entre a decisão e a escrita de `createComment` leva a nova tentativa e estado `pending`. `redactComment` sem `reason` ou com motivo fora da lista → `invalid_input`; com motivo enumerado e `confirm`, anula corpo, nome, hash e notas, grava a decisão `redact` no histórico com `reason`, mantém o estado do comentário e emite `comment.moderated` + `comment.removed`. `withdrawComment` anula corpo, nome, hash e notas das decisões e emite `comment.removed`. |
| M06 | Listagem pública: ordem `(first_approved_at, id)`; rejeitar retira o item e reaprovar o devolve na mesma posição; marcadores só para removidos com respostas visíveis; respostas de pai rejeitado ficam ocultas e voltam com a reaprovação (Q22); `unpublish` faz a listagem responder `not_found`, e republicar a devolve; cursor de outro post, idioma ou organização resulta em `invalid_input`. Fila de moderação: ordem `(created_at, comment_id)`, cursor estável vinculado ao idioma e aos filtros, contagem de denúncias fora da ordenação.<br>**Caso concorrente com barreira:** uma aprovação lê o relógio e pausa antes do commit; o leitor pagina além do instante; a aprovação confirma; o leitor termina. Itens visíveis durante toda a paginação aparecem exatamente uma vez; o aprovado pode faltar, e `listEvents` entrega `comment.moderated`. O mesmo caso vale para a fila de moderação. |
| M07 | Privacidade, retirada e eliminação: um comentário aprovado por `comment.publish`, um `withdrawn` pelo autor, um `redacted` com moderação e nota, um pendente do mesmo ator L; decisões humanas de moderação também com nota; dois denunciantes D1 e D2 no mesmo comentário. Depois de `withdrawComment`, as notas das decisões do comentário retirado estão nulas e o histórico mantém as decisões. Depois de `eraseCommenter(L)`, `eraseCommenter(D1)` e `eraseCommenter(D2)`, em lotes com `remaining` e limite validado (`invalid_input` fora de 1..`eraseBatch`):<br>**Ator apagado:** `author_id` e `request_id` nulos nos quatro comentários; `withdrawn` e `redacted` mantêm a remoção; os outros passam a `erased` com notas das decisões nulas e emitem `comment.removed` (`erased`).<br>**Denúncias:** duas linhas com `reporter_id` nulo e contagem preservada.<br>**Varredura de todas as tabelas `scriptum_`:** não acha o ID de L, D1 ou D2 (inclusive em `scriptum_comment_decisions.actor_id`, pois L não moderou), nem corpo, nome, nota ou `request_hash` de comentários removidos.<br>**Eventos e telemetria:** varridos pelos mesmos valores.<br>**Repetição:** sem efeito nem evento novo. |
| M08 | Denúncias: idempotentes por denunciante não apagado; nunca mudam o estado; sem evento (Q20 d); a fila filtra `reported` e não expõe denunciantes; denunciar comentário não visível resulta em `conflict`. |
| M09 | Ordem de verificações e tabela de revelação: cada linha das duas tabelas fixada nas duas entradas, incluindo os comandos de contribuidores (`listContributors`, `getContributor` editorial/público, update/localize/archive/erase), `confirm` inválido → `invalid_input` antes de humano/política/busca, `listMyComments` sem configuração de comunidade e sem política; a ordem inclui a leitura da configuração depois de humano/delegação e antes da política (e antes da busca nos comandos com exceção de busca); configuração de organização inválida lança `internal_error` antes de política/busca sem efeito; `createComment` testado nos dois modos de `moderation`: em `"policy"`, pede `comment.create`, `publication.read` e `comment.publish`; em `"pre"`, pede somente `comment.create` e `publication.read` e nunca consulta `comment.publish`. |
| M10 | Contexto delegado recebe `access_denied` na etapa de humano/delegação, antes de ler a configuração e sem efeito, em todos os comandos novos, inclusive leituras e comandos de contribuidores (configuração de organização inválida não é consultada nesse caso). Agente não delegado lê `listContributors`/`getContributor` editorial, `listComments`, `listModerationQueue` e `getCommentHistory` quando a política permite, e recebe `access_denied` em toda escrita. |
| M11 | Paridade UI × MCP com prova de mutação; `eraseCommenter` fora da matriz; ferramentas destrutivas com `confirm` e `destructiveHint`; MCP documental sem escrita. |
| M12 | Migração com oráculo: o esquema resultante tem paridade Drizzle e é idêntico ao de uma instalação em banco vazio (comparação do catálogo), e os dados semeados ficam inalterados (checksums por tabela). Rollouts 0.6 → 0.7, 0.5 → 0.7 e 0.4 → 0.7 (`0004` + `0005`, um ou dois arquivos pendentes) com escritor concorrente e sem esquema parcial. A migração roda com `lock_timeout` curto documentado (`SET lock_timeout` na sessão do deploy); uma escrita concorrente que falha por trava é repetida pelo host e conclui depois. Escritores 0.5.0 e 0.6.0 seguem escrevendo após a `0005`. Discussões fechadas criadas para as publicações existentes e abertas para novas (Q18 d). Todos os gatilhos e `CHECK` exercitados, inclusive `origin = policy` com `actor_id` nulo, `redact` com `reason`, remoção que anula `note` e contribuidor: `name`/`slug` obrigatórios fora de `erased`, `actor_id`/`avatar_media_key` opcionais e todos nulos em `erased`. |
| M13 | **Asserção de travas:** um vigia registra a ordem de aquisição em cada comando novo e nos existentes que atribuem créditos e falha em qualquer inversão da ordem combinada **política → post → agente → agenda de agente → run → aprovação → orçamento → agendamento de publicação ou proposta → taxonomia → contribuidores → discussão → pendentes do autor → comentário (inclusive pai) → contador**. Com barreiras, sem impasse: atribuição × `archiveContributor`; localize × erase; termos e créditos × `moveTerm`; criação concorrente de discussão; `unpublish` e `advancePolicyVersion` concluem durante uma rajada de `createComment` concorrentes na mesma organização, e nenhuma escrita autorizada antes do avanço confirma depois dele. |
| M14 | Entrega: CI (16 e 18), `check:dist`, leitura integral do manual via MCP, `check:consumer` com o quickstart atualizado (créditos e um comentário moderado). |
| M15 | **Medição informativa, fora do gate e sem troca automática de contrato:** rajada de 200 `createComment` concorrentes numa organização, medindo p95 e p99 de `durationMs` de `saveDraft` na mesma organização contra a linha de base sem rajada, na CI com PostgreSQL 18. O resultado vai para o PR; se passar do limiar da Q20, vira decisão explícita do mantenedor, sem alterar contrato automaticamente. |
| M16 | **Configuração de comunidade, no gate.** Padrões recomendados: `threadDefault: "open"`, `moderation: "policy"`, `replies: "one"`, `rejectedParentReplies: "hidden"`, `limits` e `creditRoles` do host. Host válido em `createScriptum.community` e em `createScriptum.limits` parcialmente opcionais (incluindo os campos internos `commentsPerAuthorPending`, `creditsPerRevision` e `eraseBatch`; campo de limite omitido usa o padrão embutido); host inválido (campo desconhecido, incluindo `limits` dentro de `community`, valor fora da lista, papel inválido/vazio, limite 0/não inteiro/fora de 1–500) lança no startup sem serviço. Sobrescrita por organização via `communitySettings`: `threadDefault: "closed"` fecha só discussões novas sem tocar linhas existentes e vale enquanto a discussão não está materializada (mudar o default antes de materializar vale no próximo comando; depois de materializar, a linha prevalece); `rejectedParentReplies: "visibleWithoutParent"` sobrescreve o host e é testado com pai rejeitado e com pai rejeitado depois removido, sem ID/marcador; `moderation: "pre"` mantém `pending` mesmo com `comment.publish` concedido, não pede `comment.publish` à política e não afeta aprovação por `moderateComment`; `replies: "none"` recusa `parentId` com `invalid_input`, mantém respostas antigas legíveis; limite reduzido recusa acima do novo valor; `creditRoles` subconjunto recusa papel fora dele e mantém créditos antigos; `rejectedParentReplies` no padrão `"hidden"` oculta resposta aprovada de pai rejeitado (inclusive removido depois), e em `"visibleWithoutParent"` exibe a resposta com `parentId: null`, sem corpo, nome, ID ou marcador do pai, inclusive quando o pai rejeitado é removido depois, sem alterar o estado, voltando à estrutura ao reaprovar o pai; a resposta continua armazenada como segundo nível e responder a ela (`parentId` = id dessa resposta) é recusado com `conflict`; `commentsPerAuthorPending` reduzido vale na criação por autor e não altera a paginação de `listMyComments` (`pageSize`); `eraseBatch` efetivo limita `limit` de `eraseCommenter` e, omitido, usa `min(100, eraseBatch efetivo)`; `limits` de organização parcialmente opcional: campo omitido herda o host, campo presente só reduz dentro de 1..valor efetivo do host; acima do teto, em campo desconhecido ou valor inválido é inválido; leitura de contribuidor usa `pageSize` e não falha por bio antiga acima de limite reduzido. Precedência: linha de discussão explícita (inclusive a semeada `closed` da migração) vence `threadDefault` da organização, que vence o host, que vence o padrão. Valores inválidos da organização lançam `internal_error` sem efeito; porta rejeitando → `unavailable` sem efeito; `null` usa host. Configuração não concede permissão: com `comment.create` negado ou ator delegado, nenhuma combinação de settings permite comentar, aprovar, gerir contribuidores ou ler; `creditRoles` não autoriza `contributor.manage` e o papel público `author` continua distinto do autor técnico; idioma/identidade/mídia/SEO não são configuráveis; `createScriptum.limits` é a fonte única de limites. Mudança de configuração não reescreve comentários, discussões, decisões, créditos nem históricos. Identidade: escrita de comunidade usa ator autenticado, com individualidade garantida pelo host e pela política (perfil pseudônimo individual aceito), não inferida de `Context.actor`; `Context` não muda; ator compartilhado como `public-site` não é usado para escrever e a política que o negue prevalece; `mine` compara o ator do contexto ao autor armazenado sob essa responsabilidade; `authorId` nunca aparece em respostas, eventos ou telemetria; nenhuma identidade vem do payload. Ordem: a configuração da organização é lida depois de humano/delegação e antes da política; configuração malformada lança sem efeito e não é consultada para contexto delegado; política negando continua negando com qualquer configuração. |

## Plano TDD e tarefas

1. **Aprovação:** responder Q01–Q24 e aguardar aprovação. Nenhuma dependência nova prevista; se surgir, fixar versão exata antes de instalar.
2. **Pré-condição:** S3 com merge e tag (`0.5.0` S3a `0004`, `0.6.0` S3b sem migração), `0.4.1` aplicada antes (item 1 da issue #6). Rebase contra a tag real da S3 (o snapshot histórico consultado não fixa contratos), [lista de rebase](#dependências-e-sequência) e conferência da limpeza de dados da S3 (preservando propostas editoriais com `result` em todos os estados); emenda aqui se algo divergir.
3. **Harness, antes do M01:** fixtures de duas organizações com posts publicados em `en` e `pt-BR`, política tabelada por ator, ação e idioma, ajudante de barreira e vigia de travas, validados em `test/harness.test.ts`. Depois, o esqueleto: tipos, ações, assinaturas e ferramentas, sem comportamento.
4. **M01**, com o vermelho pela asserção descrita (`TypeError`, import, conexão ou migração ausente não contam), depois verde e refatoração.
5. **M09 e M10 logo depois do M01**, para fixar ordem de erros e negação delegada antes de ampliar a superfície.
6. Depois M04, M05, M06, M08, M07 (comentários e privacidade), M02, M03 (contribuidores) e M13, um por vez, sempre com vermelho pelo motivo certo.
7. **Checkpoints de revisão por marcos, sem dividir versão:** (i) M01 + M09 + M10; (ii) comentários e privacidade (M04–M08); (iii) contribuidores, configuração e travas (M02, M03, M13, M16); (iv) entrega (M11, M12, M14). Cada marco recebe revisão independente; a S4 permanece única em `0.7.0` (Q16 a).
8. **Arquitetura:**
   - domínio em `src/core` (`community.ts` para estados e transições de comentário; créditos junto da validação de conteúdo);
   - portas sem mudança de política; nova porta opcional `CommunitySettingsPort` (settings do host/organização) e primitivas novas em `StoreTransaction`; SQL só no adapter;
   - política fora da transação, ordem de travas combinada, eventos por último.
9. **Paridade, configuração e migração:** M11, M12 e M16; H08 e P06 estendidos às tabelas novas. M15 roda e é registrado sem alterar contrato.
10. **Manual em inglês**, servido 100% pelo leitor (`pnpm test:docs`):
   - Terminologia: *contributor* e *credit* para autoria pública; *author* só para o autor técnico; *commenter* para quem comenta.
   - Novo `docs/community.md`: contribuidores, créditos, slug e avatar no host, formatos e idioma de leitura (`listContributors`/`getContributor`), comentários, moderação, **configuração de comunidade** com campos, padrões, precedência host → organização → recurso, validação e o aviso de que configuração não concede permissão, privacidade, retirada com notas anuladas, eliminação e retry depois dela; `eraseContributor` apaga bios e o host apaga o avatar do storage; mapa privado do host `contributorId → slug antigo/novo` para invalidar caches; limpeza de dados da S3 remetida à S3, sem implementação na S4.
   - Atualizar `INDEX`, `reference` (comandos, retornos, ações, limites, eventos, ordem de erros, tabela de revelação, ferramentas MCP), `publishing`, `editorial`, `agents` (`source.credits`), `operations` (travas, contenção, `eraseCommenter` em lotes, upgrade para `0005`, `lock_timeout` curto e nova tentativa de escrita que falhou por trava, rollout 0.4.1/0.5.0/0.6.0/0.7.0 com escritores 0.5/0.6 após a `0005`), `releases` (aviso das 17 ferramentas, políticas permissivas, discussões fechadas no upgrade), `quickstart`, `mcp` e a skill.
11. **Entrega:** Changeset (`0.7.0`, Q16), `dist/` em todo commit que muda `src/`, data no `CHANGELOG`, tag após revisão independente e CI.
12. **Contexto interno:** decisões por ID em `aicontext/arquitetura.md` e no índice, na mesma entrega.

## Riscos

| Risco | Efeito | Mitigação |
| --- | --- | --- |
| A S3 muda contratos compartilhados | Retrabalho no rebase | Lista de rebase; emenda antes de codificar |
| S3 não entrega a limpeza de dados das execuções encerradas | Dados sensíveis de runs sem limpeza | Rebase gate; a S4 não implementa nem apaga tabelas da S3; propostas editoriais (inclusive `result`, em todos os estados), publicações, histórico e ledger são preservados |
| A S3 atrasa ou usa mais de uma migração | O número `0005` muda | Q16; a numeração só é fixada após a S3 |
| Volume de comentários contra o contador de eventos | Escritas editoriais mais lentas sob tráfego público | Q20 (a + d), M13 (sem impasse) e M15 (medição informativa); mudança de contrato só por decisão explícita |
| Abuso e spam | Fila inundada | Moderação prévia, teto de pendentes, `requestId`, limites; limitação de taxa e captcha no host |
| Dados pessoais em comentários, notas, hashes e nomes | Obrigação de apagar sem perder auditoria | Invariante 10, R7, M07 com varredura; notas anuladas em toda remoção; bios apagadas em `eraseContributor`; limpeza da S3 |
| Política permissiva concede `comment.publish` ou o host monta todas as ferramentas | Publicação sem moderação ou ferramentas expostas no upgrade | Notas de release, quickstart explícito, aviso em `mcp.md` |
| Ator compartilhado (por exemplo `public-site`) usado para comentar | Autoria, idempotência, teto e eliminação misturam pessoas | Q21; manual exige ator por pessoa |
| Conflito em `aicontext/INDEX.md` e na regra de travas com a S3 | Merge manual | Resolver no rebase |
| Inserção tardia em `scriptum_revision_credits` por SQL | Créditos mudam numa revisão existente | Mesma decisão do item 7 da issue #6 |
| Configuração usada como atalho de permissão ou sobrescrita de dados | Organização publica sem moderação ou reescreve histórico | Invariante 13, R9, M16: settings só padronizam/restingem, política sempre decide, estado explícito prevalece, sem reescrita |

## Questões abertas

A coluna **Emenda** indica quando a escolha altera spec ou decisão aprovada.

| ID | Dúvida | Opções | Impacto | Emenda | Recomendação |
| --- | --- | --- | --- | --- | --- |
| Q01 | Alcance de “comentários” | (a) só públicos, sobre publicações; (b) também notas editoriais internas; (c) só notas | (b) dobra modelo e testes; (c) não atende moderação pública | Não | (a) |
| Q02 | Formato do corpo | (a) texto puro normalizado; (b) subconjunto do registro de blocos; (c) Markdown | (b) mais superfície de XSS; (c) parser e sanitização no host | Não | (a) |
| Q03 | Nome exibido de quem comenta | (a) `displayName` informado pelo host a partir da sessão, apagável; (b) nenhum nome no Scriptum, o host resolve pelo `authorId`; (c) perfil de comentarista persistido | (b) exige expor ou mapear `authorId` em cada leitura (ver Q24); (c) mais dados pessoais | Não | (a) |
| Q04 | Moderação prévia | (a) `pending` por padrão, e `comment.publish` publica direto, decidido na tentativa com a versão travada; (b) opção global `pre`/`post`; (c) sempre prévia. **Configuração:** `moderation` configurável `"policy"` (padrão recomendado = (a)) ou `"pre"` (sempre prévia); modo que dispensa política excluído | (a) reaproveita a porta e é granular por pessoa e idioma; `"pre"` só restringe | Não | (a) como padrão; `"pre"` por host ou organização |
| Q05 | Profundidade das respostas | (a) um nível; (b) árvore até N; (c) sem respostas. **Configuração:** `replies` configurável `"one"` (padrão recomendado = (a)) ou `"none"` (= (c)); árvore continua fora | (b) ordenação e marcadores complexos | Não | (a) como padrão; `"none"` por host ou organização |
| Q06 | Edição pelo autor | (a) não, retirar e comentar de novo; (b) edição versionada que volta a `pending` | (b) histórico de versões e nova moderação | Não | (a) |
| Q07 | Eliminação de dados pessoais | (a) remoção com marcador, `eraseCommenter` anulando autor, pedido e denunciante, decisões preservadas (`policy` sem ator); (b) `DELETE` físico; (c) sem chamada em lote | (b) quebra histórico, FKs e eventos; (c) sem caminho eficiente | Não | (a) |
| Q08 | Onde vivem os créditos | (a) na revisão, imutáveis, como termos; (b) no post, por idioma, fora da revisão | (b) crédito publicado diverge do revisado | Não | (a) |
| Q09 | Localização do contribuidor | (a) nome e slug sem idioma, bio por idioma; (b) tudo localizado | (b) crédito some quando falta tradução | Não | (a) |
| Q10 | Papéis de crédito | (a) enum fixo; (b) livres; (c) `creditRoles` configurável com padrão. **Configuração:** host define a lista (padrão recomendado) e organização escolhe subconjunto não vazio | (a) rígido; (b) sem validação | Não | (c) no host, com subconjunto por organização |
| Q11 | Vínculo contribuidor × ator | (a) sem vínculo; (b) `actorId` opcional e único, só no escopo editorial; (c) (b) mais selo em comentários | (c) acopla os contextos | Não | (b) |
| Q12 | Quem pode retirar o próprio comentário (inclusive banido) | (a) autor + `comment.create` no idioma: banido não retira; (b) porta **aditiva**: campo opcional `resourceOwnerId` em `AuthorizationRequest`, decisão do host; (c) só a autoria, sem ação de política: retirar só reduz exposição e não concede nada | (a) prende conteúdo de banido até um moderador agir; (b) campo novo e opcional, sem quebra, mas cada host precisa tratá-lo; (c) regra fixa e simples | (b) amplia a porta de forma aditiva, sem emenda de decisão | (c) |
| Q13 | Denúncias | (a) incluir, sem transição automática; (b) limiar que devolve a `pending`; (c) adiar | (b) decisão automática contraria D05 | (b) sim: D05 | (a) |
| Q14 | Agentes | (a) não delegados só leem; delegados negados; moderação assistida depois, como novo tipo de proposta da S3; (b) agentes delegados propõem moderação já na S4 | (b) cria leitura e escrita delegadas fora da run | (b) sim: **invariante 12 da S3** (emenda da invariante 11 da 003) e regras 1 e 5 da 002 | (a) |
| Q15 | Trava de créditos | (a) trava própria, compartilhada para atribuir e exclusiva para gerir; (b) reaproveitar a de taxonomia | (b) mais contenção nas escritas com termos | Não | (a) |
| Q16 | Versão e entrega | (a) **decidido:** S4 única em `0.7.0` com `0005_community.sql`, depois de `0.4.1` (sem migração), S3a `0.5.0` (`0004`) e S3b `0.6.0` (sem migração); revisão por marcos, sem dividir versão; (b) dividir em S4a contribuidores (`0005`, `0.7.0`) e S4b comentários (`0006`, `0.8.0`) | (b) mais coordenação de migrações e versões; critério de tamanho removido por decisão técnica | Não | (a) |
| Q17 | Destino da issue #6 | (a) `0.4.1` **sem migração** antes da S3, cobrindo **exclusivamente o item 1** (telemetria por item, `internal_error` separado e rotação em `runDuePublications`); os itens 2–8 permanecem acompanhados na própria issue #6, não prometidos nesse patch e sem bloquear a S4 (as regras de ordem de erros, revelação e trava aplicáveis aos comandos novos são adotadas e testadas na S4); (b) incluir também itens 2–8 na `0.4.1`; (c) mover itens 2–8 para a S3 ou S4 | (a) cumpre a decisão de coordenação e mantém a patch mínima e sem migração | Não | (a) |
| Q18 | Discussões no upgrade e por padrão | (a) aberta implícita para todas; (b) fechada por padrão, abrir por post; (c) opção global; (d) aberta implícita para publicações novas, e a migração cria `closed` para as existentes. **Configuração:** `threadDefault` configurável `"open"` (padrão recomendado) ou `"closed"` para publicações novas; linha explícita e migração prevalecem | (a) conteúdo antigo passa a aceitar comentários sem decisão; (b) atrito; (c) duplica a política; (d) migração com dados, comportamento novo só para o novo | Não | (d) com `threadDefault: "open"` padrão e `"closed"` por host/organização |
| Q19 | Leitura dos próprios comentários | (a) `listMyComments` paginado, sem ação de política; (b) exigir `comment.read` | (b) leitor sem a ação não vê o que enviou | Não | (a), coerente com a Q12 (c) |
| Q20 | Eventos de comunidade × contador por organização | (a) eventos no contador existente; (b) sem evento em `comment.created` pendente; (c) fluxo de entrega separado; (d) sem evento em denúncias | (b) perde notificação de pendentes (a fila cobre); (c) novo cursor e tabela; (d) denúncias só pela fila | (c) sim: invariante 9 e Q18 da 003 | (a) + (d); M15 apenas informa — se p95 de `saveDraft` passar de 2× a linha de base ou p99 passar de 250 ms, a adoção de (b) é decisão explícita do mantenedor, nunca troca automática de contrato |
| Q21 | Identidade de quem comenta | (a) ator individual do host por pessoa para toda escrita, obrigatório; garantia do host e da política, não inferida de `Context.actor`; `Context` inalterado; perfil pseudônimo individual aceito; identidade compartilhada nunca usada para escrever; convidados fora do escopo; (b) convidados com ID pseudônimo por sessão gerado pelo host; (c) convidados com verificação de e-mail no Scriptum | (b) idempotência, teto e eliminação por sessão, não por pessoa; (c) dados pessoais e fluxo novo | Não | (a) |
| Q22 | Respostas quando o pai é rejeitado | (a) continuam visíveis, com o pai como marcador; (b) ocultas enquanto o pai não estiver visível ou removido, sem mudar o estado delas, voltando com a reaprovação; (c) rejeitar em cascata. **Configuração:** `rejectedParentReplies` configurável: `"hidden"` (padrão recomendado = (b)) ou `"visibleWithoutParent"` (exibe a resposta aprovada sem corpo, nome, ID ou marcador do pai — nunca (a)); em ambos o estado não muda | (a) expõe contexto de conteúdo rejeitado; (c) transição automática contra a invariante 7 | (c) sim: D05 | (b) como padrão; `"visibleWithoutParent"` por host ou organização |
| Q23 | `commentsPerAuthorPending` | (a) teto configurável por autor na criação (pendentes não removidos por autor e organização; acima, `conflict`), com `listMyComments` paginado de forma independente (`pageSize`); (b) só limite de página de `listMyComments`; (c) teto por discussão. **Configuração:** valor ajustável por organização dentro do teto do host | (a) freio antispam simples, com trava por autor; (b) nenhum freio; (c) não limita espalhar por posts | Não | (a), com override de organização para baixo e paginação independente |
| Q24 | Visão de leitores públicos (contexto compartilhado do site) | (a) só `displayName` e `mine`, nunca `authorId`; `mine` compara o ator do contexto ao autor armazenado, com a garantia de individualidade a cargo do host e da política (não inferida de `Context.actor`); (b) pseudônimo estável por organização (HMAC do `authorId`) para agrupar autores; (c) expor `authorId` | (b) exige segredo e é correlacionável; (c) expõe IDs do host | Não | (a) |
