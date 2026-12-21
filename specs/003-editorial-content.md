# 003 — Conteúdo editorial (S2)

**Situação: proposta para aprovação.** Nada desta spec está implementado. Base: `main` em `d872948` (tag [v0.2.0](../CHANGELOG.md), [spec 002](002-editorial-core.md) entregue). Sem código, dependência, migração ou release antes da aprovação das dúvidas marcadas **Q**. Aplicam-se a [constituição](../constitution.md), a [arquitetura](../aicontext/arquitetura.md), o [fluxo de desenvolvimento](../aicontext/desenvolvimento.md) e as decisões D-003 (via spec 002) e D-009 (merge commit, tag e Release após revisão sem bloqueantes e CI verde).

## Objetivo

Transformar o núcleo da 0.2 em um gestor de conteúdo publicável: documento Tiptap validado por blocos registrados pelo host, mídia por chave, taxonomia, comparação e restauração de revisões, sinalização de traduções, agendamento, SEO por idioma e leitura pública por idioma sem rebuild e sem expor rascunhos. UI e MCP aplicam os mesmos casos de uso. Antes, fechar as pendências não bloqueantes da revisão da v0.2.0 (Parte 0).

**Fora do escopo:** agentes configuráveis e execução (S3), comentários e moderação (S4), editor visual React completo (só a prova de esquema da Q20), servidor HTTP do host, exclusão de posts, revisões ou mídia, busca textual, fluxo `review → draft` (um novo `saveDraft` já substitui a revisão em revisão).

## Parte 0 — endurecimento da 0.2

Cada item é **correção** (comportamento já exigido pela spec 002 ou pelo manual; entra com teste de regressão que falha antes) ou **contrato** (muda API, tipos ou política observável; vira dúvida). Em ambos os casos, o teste de regressão vem primeiro.

| # | Pendência | Classe | Ação proposta e regressão |
| --- | --- | --- | --- |
| H01 | `acceptProposal`/`rejectProposal` recebem só `proposalId`; a spec 002 cita “bases esperadas” | Contrato → **Q01** | — |
| H02 | Leitura com `delegationId` consulta a política só para o ator | Contrato → **Q02** | A regra 5 da spec 002 diz que executores só leem a tarefa; o código permite outras leituras se a política autorizar o ator. |
| H03 | `getPublished` por slug não envia `postId` à política | Correção (resposta depende da Q03) | Resolver o slug, autorizar com `postId` e reconferir o vínculo slug → post na transação. Regressão: política que nega `publication.read` para um post específico não é contornada pelo slug. |
| H04 | Oráculo `access_denied`/`not_found` na mesma organização | Contrato → **Q03** | `getProposal`, `acceptProposal`, `rejectProposal`, `getTranslationJob`, `completeTranslation` e `regenerateTranslation` resolvem o ID antes de autorizar. |
| H05 | `Checkpoint` e a opção `checkpoint` na API pública | Contrato → **Q04** | Todos os pontos atuais podem virar um decorador de `Store` nos testes. |
| H06a | `telemetry.record` que lança depois do commit propaga exceção | Correção | Isolar a porta: falha da telemetria não altera o `Result` já confirmado. Regressão: `record` lança; o comando retorna `ok` e o efeito está no banco. |
| H06b | Erro inesperado sai sem telemetria | Contrato → **Q05** | Exige novo valor de `outcome`. |
| H07 | `readFileSync` do `package.json` no import quebra bundlers | Correção | Constante de versão gerada no build/versionamento; teste compara com o manifesto e verifica que `dist/` não lê arquivos no import. |
| H08 | Paridade Drizzle × banco só compara tabela, coluna e nulidade | Correção | Comparar também tipo, default, PK, únicas, FKs, índices e checks. Prova: o teste falha contra um esquema mutado. |
| H09 | Migrador não detecta migração removida; transação única pouco documentada | Correção | Recusar quando `scriptum_migrations` tem arquivo ausente do diretório (tag anterior contra banco mais novo, já proibido pelo [manual](../docs/operations.md)). Documentar efeitos da transação única: sem `CREATE INDEX CONCURRENTLY`, travas durante todo o lote. |
| H10 | `scriptum_publication_history` sem FK para o post | Correção | Migração `0002` adiciona `(organization_id, post_id) → scriptum_posts`. Regressão: inserção órfã falha. |
| H11 | `check:dist` não detecta arquivo obsoleto em `dist/` | Correção | Limpar `dist/` antes do build. Prova: arquivo obsoleto rastreado faz o script falhar. |
| H12 | A07 sem prova de mutação | Correção (teste) | Uma entrada mutada (regra extra ou argumento descartado) deve fazer a comparação falhar. |
| H13 | `get_published` por `postId` ausente no MCP de teste | Correção (teste) | Cobrir as duas formas de busca nas duas entradas. |
| H14 | Laço sem limite próprio no A06 | Correção (teste) | Prazo explícito e mensagem de falha, sem depender do timeout do Vitest. |
| H15 | `CHANGELOG` 0.2.0 sem data | Correção (docs) | `## 0.2.0 — 2026-12-20` (data da tag) e passo no fluxo de release para datar a entrada gerada pelo Changesets. |

## Linguagem e contexto (DDD)

Contexto **Editorial**, com o núcleo da 0.2 como base. Agregados e consistência:

- **Post** (raiz) → variantes por idioma → revisões imutáveis → publicação. Toda escrita sobre um post serializa na linha do post (0.2).
- **Documento**: árvore Tiptap/ProseMirror JSON (`{ "type": "doc", "content": [...] }`) cujos nós e marcas pertencem a um **registro de blocos** fornecido pelo host. Formato versionado (`tiptap@1`); documentos 0.2 ficam no formato `host` (Q08).
- **Bloco registrado**: tipo, esquema de atributos (Standard Schema), filhos permitidos, marcas permitidas e capacidades declaradas (`media`, `code`, `diagram`, `demo`). Scriptum valida; o host renderiza. Scriptum nunca executa nem carrega código de documento.
- **MediaAsset**: chave opaca do storage do host, registrada na organização com tipo, tamanho e dimensões. Documentos guardam a chave, nunca URL; texto alternativo é atributo do bloco, no idioma da revisão.
- **Termo** (categoria ou tag): identidade por organização, localizações por idioma com nome e slug (Q13).
- **Agendamento**: intenção humana de publicar uma revisão aprovada num instante, executada depois sob reautorização.
- **SEO**: campos tipados por revisão e idioma; alternativas de idioma derivadas só de publicações.
- **Evento de publicação**: registro durável para invalidação de cache e sitemap no host, lido por cursor seguro.

## Invariantes

1. Organização em toda chave, leitura, efeito e evento; ID alheio se comporta como desconhecido.
2. Conteúdo de revisão imutável, incluindo documento, SEO, mídia referenciada e termos atribuídos (Q13); alterar cria rascunho sem herdar aprovação.
3. Documento só contém nós, marcas e atributos registrados; nó desconhecido, atributo extra, URL de mídia, `html` cru, script ou demo não aprovada → `invalid_input` sem efeito.
4. Toda chave de mídia referenciada existe na organização no momento da gravação; o vínculo revisão → mídia é durável.
5. Leituras públicas (`getPublished`, `listPublished`, alternativas, termos publicados) só veem revisões apontadas por publicações; nunca rascunho, revisão em review/aprovada ou fallback de idioma.
6. Restaurar e aceitar criam nova revisão; histórico de revisões, transições, publicações, propostas e eventos nunca é reescrito.
7. Publicação, agendada ou imediata, exige revisão aprovada e corrente, publicação anterior esperada e decisão humana válida na versão de política travada (D05). Agendamento não dispensa reautorização na execução.
8. Uma publicação nunca substitui outra silenciosamente; slug publicado único por organização e idioma; slug de termo único por organização, tipo e idioma.
9. Cada efeito publicável grava evento na mesma transação; o cursor de eventos nunca pula evento confirmado.
10. Sinal `outdated` (D02) é consultável, não bloqueia e não publica nada.

## Requisitos

### R1. Documento e blocos

- Nova opção `content: defineBlocks({...})` em `createScriptum`. Registro mínimo de referência no manual (não imposto): `paragraph`, `heading` (1–6), `bulletList`/`orderedList`/`listItem`, `blockquote`, `hardBreak`, `horizontalRule`, `codeBlock` (`language` de lista do host, texto puro), `table`/`tableRow`/`tableHeader`/`tableCell`, `diagram` (`syntax` de lista do host, `source` texto), `image`/`media` (`mediaKey`, `alt` ou `decorative: true`, `caption?`), `demo` (`demoId`, `version`, `props` validadas pelo esquema da demo aprovada); marcas `bold`, `italic`, `code`, `link` (`href` validado: `https`, caminho relativo ou `mailto`; nunca `javascript:`).
- Validação estrutural sem dependência de runtime do Tiptap (Q09): tipo registrado, atributos pelo esquema, filhos e marcas permitidos, profundidade e contagens limitadas.
- Renderização é do host; Scriptum oferece o percurso tipado com renderer obrigatório por tipo registrado (Q10).
- Texto alternativo: obrigatório em mídia não decorativa (WCAG 2.2 AA), por idioma porque vive no documento da revisão; traduções o traduzem.

### R2. Mídia

- Porta `MediaStoragePort.stat({ organizationId, key })` → `{ mimeType, bytes, width?, height? } | null`, implementada pelo host. Scriptum não faz upload, não gera nem guarda URL.
- `registerMedia(ctx, { key })` consulta a porta fora da transação e grava o asset (idempotente por organização e chave). Tipos MIME aceitos por capacidade de bloco, configuráveis.
- `saveDraft`, `createPost`, `restoreRevision`, `acceptProposal` e `completeTranslation` exigem chaves registradas; o resultado lista as chaves usadas. `getMediaUsage` informa revisões e publicações que usam a chave.
- Leitores recebem chaves; o host resolve URL ao renderizar.

### R3. Taxonomia (S2b)

- `createTerm`, `localizeTerm` (nome, slug, descrição por idioma), `archiveTerm`; categorias com pai opcional, sem ciclos, profundidade padrão 3; tags planas.
- Atribuição de termos na revisão (`terms: { categories, tags }` nos campos de conteúdo), validada contra termos ativos da organização (Q13).
- Leitura pública lista só termos com localização no idioma e usados por publicações nesse idioma.

### R4. Workflow, comparação e restauração

- Estados mantidos: `draft → review → approved → published`, um comando explícito por passo.
- `compareRevisions(ctx, { postId, language, fromRevisionId, toRevisionId })`: diferença por campo e por bloco de topo (Q14), apenas entre revisões do mesmo post e idioma.
- `restoreRevision(ctx, { postId, language, revisionId, expectedRevisionId })`: novo rascunho com o conteúdo da revisão escolhida, pai = corrente, `restoredFromRevisionId` registrado, origem de tradução herdada da revisão restaurada, conteúdo revalidado contra o registro atual (inválido → `invalid_input` com `issues`). Torna obsoletas propostas pendentes dependentes, como qualquer edição.

### R5. Traduções

- `listVariants(ctx, { postId })`: por idioma, revisão corrente, estado, publicação, origem e `outdated`.
- Resolução do sinal sem nova tradução (Q15).
- Resultados de tradução obedecem ao mesmo registro e às mesmas chaves de mídia.

### R6. Agendamento (S2b)

- `schedulePublication(ctx, { postId, language, revisionId, expectedPublishedRevisionId, publishAt })` e `cancelSchedule(ctx, { scheduleId })`: humano com `publication.schedule`; no máximo um agendamento ativo por post e idioma; `publishAt` ISO 8601 com fuso, no futuro segundo a porta `Clock`.
- Execução (Q16): `runDuePublications({ limit })`, chamada confiável do host (como `advancePolicyVersion`), trava agendamentos vencidos com `SKIP LOCKED`, reautoriza quem agendou com `publication.publish` e publica pela mesma regra de `publish`. Se a revisão deixou de ser corrente/aprovada, a publicação esperada mudou ou a política nega, o agendamento termina `failed` com código, evento e sem efeito na publicação. Idempotente sob reentrega e instâncias concorrentes.

### R7. SEO por idioma

- Campo `seo` tipado na revisão: `title?`, `description?`, `canonicalPath?`, `noindex` (padrão `false`), `imageMediaKey?`. Opcional na entrada, com defaults explícitos (Q21).
- `getPublished` devolve `seo` e `alternates` (idiomas com publicação do mesmo post e o slug de cada um, filtrados por `publication.read`), base para `hreflang` sem fallback.

### R8. Leitura pública por idioma, sem rebuild

- `listPublished(ctx, { language, category?, tag?, cursor?, limit })`: paginação estável por `(published_at, post_id)`, só publicações, limite máximo configurável.
- `listEvents({ organizationId?, after, limit })` (Q18): cursor que só entrega eventos de transações já visíveis a todos (`xid8` da transação comparado a `pg_snapshot_xmin`), sem pular eventos confirmados fora de ordem de sequência.
- Catálogo versionado de eventos para invalidação e sitemap: `publication.published` (post, idioma, revisão, anterior, slug, slug anterior), `publication.unpublished` (se Q17), `schedule.created|cancelled|executed|failed`, `term.localized|archived`, `media.registered`. Só identificadores, idiomas, slugs públicos e estados.

### R9. Paridade UI × MCP

- Toda operação nova entra nas duas entradas de aplicação e na matriz de paridade (A07 estendido), com prova de mutação (H12). Forma de entrega do MCP de autoria: Q19.
- O MCP documental segue somente leitura e serve 100% do manual da mesma versão.

## Contratos de aplicação

Mesmas regras da spec 002: contexto confiável separado do payload, validação no servidor, `Result` com os códigos existentes, sem HTTP. Novas ações de política propostas: `media.register`, `media.read`, `taxonomy.manage`, `taxonomy.read`, `publication.schedule`, `publication.unpublish` (Q17). Comparação usa `revision.read`; restauração usa `revision.edit`.

| Operação | Fatia | Ator | Política (idioma) | Estado exigido / efeito |
| --- | --- | --- | --- | --- |
| `registerMedia` | S2a | humano | `media.register` (sem idioma: `*`) | Grava asset; repetir devolve o existente. |
| `getMediaUsage` | S2a | qualquer | `media.read` | Revisões e publicações que referenciam a chave. |
| `compareRevisions` | S2a | qualquer | `revision.read` | Duas revisões do mesmo post e idioma. |
| `restoreRevision` | S2a | humano | `revision.edit` | Base corrente esperada; novo rascunho. |
| `listVariants` | S2a | qualquer | `revision.read` por idioma devolvido | Omite idiomas negados. |
| `getPublished` (estendido) | S2a | qualquer | `publication.read` (+ `postId`, H03) | `seo`, `alternates`, `mediaKeys`. |
| `listPublished` | S2a | qualquer | `publication.read` | Só publicações. |
| `listEvents` | S2a | host (sem contexto) | — | Cursor seguro. |
| `createTerm` / `localizeTerm` / `archiveTerm` | S2b | humano | `taxonomy.manage` | Slug único por organização, tipo e idioma; arquivar não apaga. |
| `listTerms` | S2b | qualquer | `taxonomy.read` / `publication.read` no modo público | — |
| `schedulePublication` / `cancelSchedule` | S2b | humano | `publication.schedule` | Revisão aprovada e corrente; um ativo por post e idioma. |
| `runDuePublications` | S2b | host (sem contexto) | reautoriza quem agendou: `publication.publish` | Mesmo efeito de `publish`, ou `failed` sem efeito. |
| `unpublish` | S2b, se Q17 | humano | `publication.unpublish` | Publicação esperada; remove o ponteiro, histórico preservado, slug liberado. |
| `acknowledgeSource` | S2b, se Q15 | humano | `revision.edit` | Ver Q15. |

### Portas

```ts
interface BlockRegistry       // defineBlocks({ nodes, marks, demos, limits }) → validação estrutural (R1)
interface MediaStoragePort { stat(input: { organizationId: string; key: string }): Promise<MediaInfo | null> }
interface ClockPort { now(): Date }   // padrão: relógio do sistema; testes injetam
```

Nenhuma porta recebe conteúdo privado além do necessário: `stat` recebe só organização e chave. A execução agendada não usa fila própria; o host decide quando chamar `runDuePublications` (cron, pg-boss ou outro).

### Limites propostos (configuráveis)

Nós por documento 5.000; profundidade 16; tabela 200 linhas × 20 colunas; `codeBlock` e `diagram.source` 64 KiB; `alt` 1.000; `seo.title` 300; `seo.description` 1.000; `canonicalPath` 2.000; mídias por revisão 200; termos por revisão 8 categorias e 32 tags; `listPublished`/`listEvents` até 100 por página; horizonte de agendamento 1 ano. Os limites de bytes da 0.2 continuam valendo.

## Compatibilidade e migração a partir da 0.2.0

- **Migrações:** `0002_hardening.sql` (H10, Parte 0); `0003_editorial_content.sql` (S2a): em `scriptum_revisions`, `document_format text NOT NULL DEFAULT 'host'`, `seo jsonb NOT NULL DEFAULT '{}'`, `restored_from_revision_id uuid` com FK composta; gatilho de imutabilidade recriado cobrindo as novas colunas; `scriptum_media`, `scriptum_revision_media`; `scriptum_events.tx_id xid8 NOT NULL DEFAULT pg_current_xact_id()`; índice `(organization_id, language, published_at, post_id)` em publicações. `0004_taxonomy_schedules.sql` (S2b): termos, localizações, `scriptum_revision_terms`, agendamentos (índice único parcial para o ativo por post e idioma) e, se Q17, ação na história de publicações.
- **Dados existentes:** revisões imutáveis não são reescritas; ficam `document_format = 'host'`, `seo = {}` e sem mídia vinculada. Ler, comparar, aprovar e publicar continuam possíveis; restaurar uma revisão `host` sob o registro novo exige conteúdo válido (Q08).
- **API:** acréscimos em `Content` (`seo`, `terms`), visões e `PolicyAction` são aditivos para entrada, mas políticas com `switch` exaustivo precisam tratar as novas ações (nota de migração). Remoções dependem de Q04/Q05.
- **Teste de atualização:** aplicar `0001`, semear com dados equivalentes a uma instalação 0.2.0, migrar até a última e ler/publicar pela API nova.

## Aceite

Todos contra PostgreSQL real (16 e 18 na CI), conexões independentes e barreiras determinísticas, sem temporizações; efeitos verificados no banco.

**Parte 0:** H03–H14 com teste de regressão que falha antes da correção; H01, H02, H04, H05 e H06b conforme a opção aprovada.

| ID | Fatia | Evidência |
| --- | --- | --- |
| C01 | S2a | **Primeiro teste.** Post `en` publicado em `E1` com bloco de mídia (alt), código, tabela e SEO; rascunho `E2` posterior. Nó não registrado (`script`, `html`, demo não aprovada, `link` `javascript:`, `src` com URL) → `invalid_input` sem linha nova. `getPublished` e `listPublished` devolvem `E1` com `seo`, `mediaKeys` e `alternates` só de idiomas publicados; nenhum campo de `E2`. `listEvents` entrega `publication.published` uma vez. |
| C02 | S2a | Mídia: chave não registrada, de outra organização, MIME incompatível ou `stat` nulo recusados sem efeito; `registerMedia` concorrente cria um asset; `getMediaUsage` reflete revisões e publicações; nenhuma URL persiste (varredura das tabelas). Porta indisponível → `unavailable`. |
| C03 | S2a | Comparar e restaurar: diferença determinística por campo e bloco; restaurar cria nova revisão com pai corrente e `restoredFromRevisionId`, sem herdar aprovação, tornando obsoleta a proposta pendente; restauração concorrente com edição na mesma base: só uma vence; revisão de outro post/idioma/organização → `not_found`. |
| C04 | S2a | Formato e migração: revisão 0.2 (`host`) legível, publicável e comparável após `0003`; documento Tiptap válido com todos os blocos de referência passa; limites de profundidade, nós, tabela e tamanhos recusam sem efeito; imutabilidade cobre `seo`, formato e mídia. |
| C05 | S2a | Cursor de eventos: duas transações com sequência invertida em relação ao commit (barreiras) — o leitor nunca pula a menor; reler do mesmo cursor não duplica; eventos não carregam conteúdo privado. |
| C06 | S2a | Paridade: matriz A07 estendida às operações S2a nas duas entradas, mesmos resultados e efeitos, com prova de mutação; MCP documental continua sem escrita. |
| C07 | S2a | Prova de esquema (Q20): JSON produzido pelo editor Tiptap com as extensões de referência valida no registro; JSON com extensão não registrada falha. |
| C08 | S2b | Taxonomia: mesmo slug em duas organizações e em idiomas diferentes; colisão na mesma organização, tipo e idioma → `conflict`; ciclo de categorias recusado; termo arquivado não pode ser atribuído, mas publicações antigas seguem legíveis; listagem pública só com termos usados por publicações no idioma. |
| C09 | S2b | Agendamento: duas instâncias executam `runDuePublications` em paralelo → uma publicação e um evento; revogação após agendar → `failed` por autorização, publicação anterior intacta; nova revisão corrente após agendar → `failed` por conflito; cancelamento concorrente com execução: só uma transição vence; relógio injetado, sem espera real. |
| C10 | S2b | Traduções: `listVariants` com `outdated`; resolução do sinal conforme Q15; resultado de tradução com mídia desconhecida recusado. |
| C11 | S2b | `unpublish` (se Q17): remove só o idioma escolhido, libera slug, preserva histórico, emite evento; leitores passam a `not_found`. |
| C12 | S2b | Paridade estendida às operações S2b, com prova de mutação. |
| C13 | ambas | Migrações a partir de 0.2.0, CI, `check:dist`, leitura integral do manual via MCP e `check:consumer` executando o quickstart atualizado contra banco vazio. |

## Plano técnico, TDD e tarefas

1. **Aprovação:** responder Q01–Q23; fixar versões exatas de qualquer dependência aprovada antes da instalação.
2. **Parte 0** (H01–H15): para cada correção, teste vermelho pelo motivo certo → correção → refatoração. Primeiro vermelho: H03 (contorno da política pelo slug), por ser o único item de autorização.
3. **S2a — primeiro teste: C01.** O vermelho válido é a asserção (nó não registrado aceito ou `seo` ausente na leitura pública), com o harness já passando o registro e um `blocks` permissivo; `TypeError`, import ou conexão não contam. Depois C02–C07, um por vez.
4. **S2b:** C08–C12 na mesma disciplina.
5. **Arquitetura:** domínio em `src/core` (registro de blocos e validação estrutural em módulo próprio), portas novas em `types.ts`, primitivas transacionais em `StoreTransaction`, SQL só no adapter. Chamadas a portas externas (`stat`, política) fora da transação; travas na ordem política → post → agendamento.
6. **CI:** jobs existentes mantidos (PostgreSQL 16 e 18, documental separado, consumidor); `check:dist` com limpeza (H11); teste de atualização a partir de 0.2.0.
7. **Changesets e versão (Q22):** nota em inglês por PR; `pnpm exec changeset version`; data na entrada do `CHANGELOG` (H15); `dist/` versionado; tag `vX.Y.Z` após revisão e CI (D-009), sem registro público.
8. **Manual em inglês:** novos `docs/content.md` (documento, blocos, renderers, mídia, SEO), `docs/publishing.md` (leitura pública, eventos, cache, sitemap, agendamento) e, na S2b, taxonomia; atualizar `INDEX`, `editorial`, `reference` (comandos, portas, ações, limites, eventos), `operations` (migrações, cursor, agendador), `quickstart` (registro e porta de mídia), `releases` (migração 0.2 → 0.3), `mcp` e a skill. 100% servido pelo leitor MCP na mesma versão (`pnpm test:docs`); consumo por tag com `pnpm check:consumer`.
9. **Contexto interno:** registrar decisões por ID em `aicontext/arquitetura.md` e no índice na mesma entrega.

## Proposta de divisão

| Parte | Conteúdo | Aceite | PR e versão (Q07, Q22) |
| --- | --- | --- | --- |
| S2-0 | Parte 0 | H01–H15 | PR próprio, `0.2.1` se só houver correções; contratos aprovados vão para `0.3.0` |
| S2a | Documento e blocos, mídia, comparar/restaurar, SEO, leitura pública, eventos, paridade e prova de esquema | C01–C07, C13 | PR próprio, `0.3.0` |
| S2b | Taxonomia, agendamento, sinalização de traduções, `unpublish` | C08–C12, C13 | PR próprio, `0.4.0` |

## Dúvidas

Cada dúvida lista opções, impacto e recomendação. Nenhuma está decidida.

| ID | Dúvida | Opções | Impacto | Recomendação |
| --- | --- | --- | --- | --- |
| Q01 | H01: bases esperadas no aceite/rejeição | (a) corrigir a spec 002: a proposta já congela as bases e o aceite as reconfere sob trava; (b) campos opcionais `expected…`; (c) obrigatórios | (a) só documentação; (b) aditivo e redundante; (c) quebra | (a) |
| Q02 | H02: leituras delegadas | (a) negar leituras com `delegationId` fora de `getTranslationJob` (regra 5 da 002); (b) interseção com `delegatorId` novo no `Context`; (c) documentar que só o ator é consultado | (a) muda comportamento de agentes que leem hoje; (b) amplia contrato e antecipa S3; (c) mantém divergência da 002 | (a) agora; interseção geral na S3 |
| Q03 | H04/H03: oráculo na organização | (a) documentar: existência de IDs não é segredo dentro da organização; (b) `not_found` sempre que a leitura do recurso for negada; (c) (a) para IDs e `not_found` para slug negado | (a) nenhum código; (b) muda resultados e piora diagnóstico; (c) protege a busca pública por slug | (c) |
| Q04 | H05: `Checkpoint` público | (a) manter e marcar `@internal`; (b) depreciar em 0.3.0 e remover depois, com decorador de `Store` nos testes; (c) remover já, com nota de migração | (b)/(c) quebram quem importa o tipo | (b) |
| Q05 | H06b: telemetria de erro inesperado | (a) novo `outcome: "internal_error"` e relançar; (b) só registrar em log do host | (a) amplia tipo de saída | (a) |
| Q06 | H09: migração removida | (a) recusar (correção); (b) só avisar | (a) deploy de tag antiga passa a falhar no `migrate` | (a) |
| Q07 | Veículo da Parte 0 | (a) PR e tag `0.2.1`; (b) dentro da S2a | (a) entrega correções antes e reduz o PR grande | (a) |
| Q08 | Formato do documento | (a) `content` (registro) novo e `blocks` legado coexistindo, coluna de formato; (b) registro obrigatório com transformação de documentos | (a) aditivo; (b) quebra e exige migração do host | (a), depreciando `blocks` depois |
| Q09 | Profundidade da validação | (a) estrutural própria (tipos, atributos, filhos, marcas); (b) esquema ProseMirror completo via `@tiptap/pm` | (b) dependência de runtime pesada | (a) |
| Q10 | Renderers | (a) percurso tipado genérico com renderer obrigatório por tipo; (b) só contrato e validação | (a) mais API para manter | (a) |
| Q11 | Demos aprovadas | (a) lista estática do host, versionada no código; (b) catálogo persistido com fluxo de aprovação | (b) amplia escopo e se aproxima de S3/S4 | (a) |
| Q12 | Mídia | (a) catálogo `scriptum_media` + `stat` no registro; (b) validar via porta a cada gravação, sem tabela | (b) sem integridade nem uso por chave | (a) |
| Q13 | Taxonomia | Termo com ID estável e localizações vs termos independentes por idioma; atribuição na revisão vs no post | Na revisão: mudança passa por revisão e o publicado bate com o conteúdo | ID estável com localizações; atribuição na revisão |
| Q14 | Comparação | (a) campos + blocos de topo por LCS sobre JSON canônico; (b) exigir `attrs.id` para movimentos; (c) devolver as duas versões | (b) obriga extensão de IDs no editor | (a) |
| Q15 | Resolver `outdated` sem retraduzir | (a) `acknowledgeSource` cria rascunho com nova origem (reaprovação); (b) marcação fora da revisão; (c) não oferecer | (a) respeita imutabilidade e D02 | (a) |
| Q16 | Agendamento | (a) `runDuePublications` puxado pelo host, reautorizando quem agendou; (b) porta de fila empurrada; (c) ator `system` novo | (c) amplia `Actor.kind` e a política | (a) |
| Q17 | `unpublish` na S2 | (a) incluir; (b) adiar | Sem ele, retirada de conteúdo e sitemap dependem do host | (a), na S2b |
| Q18 | Consumo de eventos | (a) `listEvents` com cursor seguro (`xid8`); (b) porta chamada após commit; (c) `LISTEN/NOTIFY` | (b)/(c) perdem eventos | (a), notificação opcional depois |
| Q19 | MCP de autoria | (a) manter só entradas de teste (D01); (b) exportar descritores de ferramentas (`@alfredo-petri/scriptum/mcp`: nome, JSON Schema via Zod, handler) sem SDK nem transporte | (b) nova superfície pública, revoga parte de D01 | (b) |
| Q20 | Prova do editor | (a) só fixtures; (b) teste com `@tiptap/core` e extensões em Happy DOM (devDependencies); (c) pacote React mínimo | (b) novas devDependencies | (b) |
| Q21 | SEO | (a) campo `seo` tipado no conteúdo, traduzido junto; (b) manter em `metadata` livre | (a) amplia `Content` | (a) |
| Q22 | Versões | (a) `0.2.1`, `0.3.0` (S2a), `0.4.0` (S2b); (b) S2 inteira em `0.3.0` | (b) PR muito grande | (a) |
| Q23 | Limites e ações de política propostos | Aprovar os padrões e nomes acima ou ajustar | Mudar depois quebra políticas e dados | Aprovar como estão |
