# 003 — Conteúdo editorial (S2)

**Situação: aprovada (Alfredo, 2026-12-20)** com a recomendação de cada dúvida Q01–Q23 e a divisão S2-0 → `0.2.1`, S2a → `0.3.0`, S2b → `0.4.0`; ver [decisões aprovadas](#decisões-aprovadas). Base: `main` em `d872948` (tag [v0.2.0](../CHANGELOG.md), [spec 002](002-editorial-core.md) entregue). Cada parte tem PR próprio; S2a e S2b só começam depois do merge da `0.2.1`. **S2b implementada para `0.4.0`** (C08–C13, P09–P19, `0003_taxonomy_schedules.sql`; testes `c08`–`c11`, matriz `c06`, `p09` e `p18`). **S2a implementada para `0.3.0`** (C01–C07, C13, H05, H06b, H10 e P01–P08; migração `0002_editorial_content.sql`; regressões em `test/c0*.test.ts`, `test/h06b-*.test.ts`, `test/p01-*.test.ts`). **S2-0 implementada para `0.2.1`** (H01–H04, H06a, H07–H09, H11–H16), com regressões em `test/h*.test.ts`, `test/a07-entry-parity.test.ts` e `test/a06-isolation-revocation.test.ts`. Aplicam-se a [constituição](../constitution.md), a [arquitetura](../aicontext/arquitetura.md), o [fluxo de desenvolvimento](../aicontext/desenvolvimento.md) e as decisões da spec 002. Merge commit, tag e Release seguem após revisão independente sem bloqueantes e CI verde.

## Objetivo

Transformar o núcleo da 0.2 em um gestor de conteúdo publicável: documento Tiptap validado por blocos registrados pelo host, mídia por chave, taxonomia, comparação e restauração de revisões, sinalização de traduções, agendamento, SEO por idioma e leitura pública por idioma sem rebuild e sem expor rascunhos. UI e MCP aplicam os mesmos casos de uso. Antes, fechar as pendências não bloqueantes da revisão da v0.2.0 (Parte 0).

**Fora do escopo:** agentes configuráveis e execução (S3), comentários e moderação (S4), editor visual React completo (só a prova de esquema da Q20), servidor HTTP do host, exclusão de posts, revisões ou mídia, busca textual, fluxo `review → draft` (um novo `saveDraft` já substitui a revisão em revisão).

## Parte 0 — endurecimento da 0.2

Cada item é **correção** (comportamento já exigido pela spec 002 ou pelo manual; entra com teste de regressão que falha antes) ou **contrato** (muda API, tipos ou política observável; vira dúvida). Em ambos os casos, o teste de regressão vem primeiro.

| # | Pendência | Classe | Ação proposta e regressão |
| --- | --- | --- | --- |
| H01 | `acceptProposal`/`rejectProposal` recebem só `proposalId`; a spec 002 cita “bases esperadas” | Contrato → **Q01** (emenda à spec 002) | — |
| H02 | Leitura com `delegationId` consulta a política só para o ator | Correção | As regras 1 e 5 da [spec 002](002-editorial-core.md#concorrência-autorização-e-publicação-d02-d03-d05) (D-003) exigem a interseção na execução delegada e limitam executores a ler a tarefa e concluir a tradução; o manual 0.2.0 não promete leituras delegadas. Negar `access_denied` a toda leitura com `delegationId` fora de `getTranslationJob`. Regressão: agente delegado cuja própria política concede `revision.read`, `proposal.read` e `publication.read` é negado em `getVariant`, `getProposal` e `getPublished` (por ID e por slug), sem efeito; `getTranslationJob` segue funcionando. Nota de release: muda o comportamento de quem dependia do desvio. |
| H03 | `getPublished` por slug não envia `postId` à política | Correção (resposta depende da Q03) | Resolver o slug, autorizar com `postId` e reconferir o vínculo slug → post na transação. Regressão: política que nega `publication.read` para um post específico não é contornada pelo slug. |
| H04 | Oráculo `access_denied`/`not_found` na mesma organização | Contrato → **Q03** | `getProposal`, `acceptProposal`, `rejectProposal`, `getTranslationJob`, `completeTranslation` e `regenerateTranslation` resolvem o ID antes de autorizar. |
| H05 | `Checkpoint` e a opção `checkpoint` na API pública | Contrato → **Q04** | Todos os pontos atuais podem virar um decorador de `Store` nos testes. |
| H06a | `telemetry.record` que lança depois do commit propaga exceção | Correção | Isolar a porta: falha da telemetria não altera o `Result` já confirmado. Regressão: `record` lança; o comando retorna `ok` e o efeito está no banco. |
| H06b | Erro inesperado sai sem telemetria | Correção; valor do `outcome` em **Q05** | A [spec 002](002-editorial-core.md#limites-e-medição) já exige telemetria em cada comando. Emitir o evento e relançar o erro. Regressão: `Store` que lança erro de programação gera um evento de telemetria e a exceção chega ao chamador. Versão: se a Q05 aprovar (a), o novo valor amplia o tipo público `TelemetryEvent.outcome` e não cabe numa `0.2.1` só de correções; nesse caso a H06b sai na `0.3.0` (só a H06a fica na patch). |
| H07 | `readFileSync` do `package.json` no import quebra bundlers | Correção | Constante de versão gerada no build/versionamento; teste compara com o manifesto e verifica que `dist/` não lê arquivos no import. |
| H08 | Paridade Drizzle × banco só compara tabela, coluna e nulidade | Correção | Comparar também tipo, default, PK, únicas, FKs, índices e checks. Prova: o teste falha contra um esquema mutado. |
| H09 | Migrador não detecta migração removida; transação única pouco documentada | Correção | Recusar sem efeito quando `scriptum_migrations` tem arquivo ausente do diretório (tag anterior contra banco mais novo, já proibido pelo [manual](../docs/operations.md)). Documentar efeitos da transação única: sem `CREATE INDEX CONCURRENTLY`, travas durante todo o lote. |
| H10 | `scriptum_publication_history` sem FK para o post | Correção | Migração adiciona `(organization_id, post_id) → scriptum_posts`, com verificação prévia que falha com mensagem clara se houver linha órfã (impossível pela API, possível por SQL manual). Regressão: inserção órfã falha. Versão e arquivo da migração conforme a Q07. |
| H11 | `check:dist` não detecta arquivo obsoleto em `dist/` | Correção | Limpar `dist/` antes do build. Prova: arquivo obsoleto rastreado faz o script falhar. |
| H12 | A07 sem prova de mutação | Correção (teste) | Uma entrada mutada (regra extra ou argumento descartado) deve fazer a comparação falhar. |
| H13 | `get_published` por `postId` ausente no MCP de teste | Correção (teste) | Cobrir as duas formas de busca nas duas entradas. |
| H14 | Laço sem limite próprio no A06 | Correção (teste) | Prazo explícito e mensagem de falha, sem depender do timeout do Vitest. |
| H15 | `CHANGELOG` 0.2.0 sem data | Correção (docs) | `## 0.2.0 — 2026-12-20` (data da tag) e passo no fluxo de release para datar a entrada gerada pelo Changesets. |
| H16 | [`reference.md`](../docs/reference.md#events) orienta ler `scriptum_events` “in sequence order” | Correção (docs) | A sequência é atribuída na inserção, não no commit: uma transação com sequência menor pode confirmar depois de outra com sequência maior, e quem avança por sequência pula o evento (cenário do C05). Na `0.2.1`, trocar a orientação por um aviso e um procedimento provisório (reler uma janela anterior ao último cursor e deduplicar por `sequence`); na `0.3.0`, apontar para `listEvents` (R8). O texto deixa explícito que o procedimento é só mitigação: uma transação aberta por mais tempo que a janela ainda confirma um evento que nenhuma releitura alcança, e só o cursor da 0.3.0 protege contra isso. |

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
9. Cada efeito publicável grava evento na mesma transação. Um consumidor que avança só com o cursor devolvido por `listEvents` recebe cada evento confirmado exatamente uma vez, inclusive quando transações confirmam fora da ordem de sequência e depois de restaurar o banco pelo procedimento documentado.
10. Sinal `outdated` (D02) é consultável, não bloqueia e não publica nada.
11. Leituras com `delegationId` só existem em `getTranslationJob` (regras 1 e 5 da spec 002, H02); toda outra leitura, antiga ou nova, nega `access_denied` a contexto delegado.

## Requisitos

### R1. Documento e blocos

- Nova opção `content: defineBlocks({...})` em `createScriptum`. Registro mínimo de referência no manual (não imposto): `paragraph`, `heading` (1–6), `bulletList`/`orderedList`/`listItem`, `blockquote`, `hardBreak`, `horizontalRule`, `codeBlock` (`language` de lista do host, texto puro), `table`/`tableRow`/`tableHeader`/`tableCell`, `diagram` (`syntax` de lista do host, `source` texto), `image`/`media` (`mediaKey`, `alt` ou `decorative: true`, `caption?`), `demo` (`demoId`, `version`, `props` validadas pelo esquema da demo aprovada); marcas `bold`, `italic`, `code`, `link` (`href` validado: `https://` absoluto, `mailto:`, âncora `#…` ou caminho iniciado por uma única `/`; recusar `javascript:`, `data:`, outros esquemas, barra invertida e referência relativa ao protocolo `//host`).
- Validação estrutural sem dependência de runtime do Tiptap (Q09): tipo registrado, atributos pelo esquema, filhos e marcas permitidos, profundidade e contagens limitadas.
- Renderização é do host; Scriptum oferece o percurso tipado com renderer obrigatório por tipo registrado (Q10).
- Texto alternativo: obrigatório em mídia não decorativa (WCAG 2.2 AA), por idioma porque vive no documento da revisão; traduções o traduzem.

### R2. Mídia

- Porta `MediaStoragePort.stat({ organizationId, key })` → `{ mimeType, bytes, width?, height? } | null`, implementada pelo host. Scriptum não faz upload, não gera nem guarda URL.
- `registerMedia(ctx, { key })` consulta a porta fora da transação e grava o asset (idempotente por organização e chave). Tipos MIME aceitos por capacidade de bloco, configuráveis. Chave opaca no formato `[A-Za-z0-9/_.-]{1,512}`.
- Mídia pertence à organização, não a um idioma: a política recebe o idioma sentinela `language: "*"` em `media.register` e `media.read`. `*` não é tag BCP 47 nem idioma habilitado, então não colide; políticas que comparam o idioma com uma lista negam por padrão (nota de migração).
- `saveDraft`, `createPost`, `restoreRevision`, `acceptProposal` e `completeTranslation` exigem chaves registradas; o resultado lista as chaves usadas. `getMediaUsage` informa revisões e publicações que usam a chave, só nos idiomas em que o ator tem `revision.read` (revisões) ou `publication.read` (publicações); idiomas negados são omitidos, sem contagem.
- Chaves são escolhidas pelo host e aparecem em eventos (`media.registered`, mídia de publicações) para invalidar cache; o manual exige que não contenham dados pessoais (derivar de UUID, nunca do nome do arquivo enviado). Telemetria nunca leva chaves.
- Leitores recebem chaves; o host resolve URL ao renderizar.

### R3. Taxonomia (S2b)

- `createTerm`, `localizeTerm` (nome, slug, descrição por idioma), `archiveTerm`; categorias com pai opcional, sem ciclos, profundidade máxima 3; tags planas.
- Atribuição de termos na revisão (`terms: { categories, tags }` nos campos de conteúdo), validada contra termos ativos da organização (Q13).
- Leitura pública lista só termos com localização no idioma e usados por publicações nesse idioma.

### R4. Workflow, comparação e restauração

- Estados mantidos: `draft → review → approved → published`, um comando explícito por passo.
- `compareRevisions(ctx, { postId, language, fromRevisionId, toRevisionId })`: diferença por campo e por bloco de topo (Q14), apenas entre revisões do mesmo post e idioma.
- `restoreRevision(ctx, { postId, language, revisionId, expectedRevisionId })`: novo rascunho com o conteúdo da revisão escolhida, pai = corrente, `restoredFromRevisionId` registrado, origem de tradução herdada da revisão restaurada, conteúdo revalidado contra o registro atual (inválido → `invalid_input` com `issues`). Torna obsoletas propostas pendentes dependentes, como qualquer edição.

### R5. Traduções

- S2a: `listVariants(ctx, { postId })`: por idioma legível, revisão corrente, estado, publicação, origem e `outdated` (o sinal da 0.2, agora em lista).
- S2b: resolução do sinal sem nova tradução (Q15).
- Resultados de tradução obedecem ao mesmo registro e às mesmas chaves de mídia.

### R6. Agendamento (S2b)

- `schedulePublication(ctx, { postId, language, revisionId, expectedPublishedRevisionId, publishAt })` e `cancelSchedule(ctx, { scheduleId })`: humano com `publication.schedule`; no máximo um agendamento ativo por post e idioma; `publishAt` ISO 8601 com fuso, no futuro segundo a porta `Clock`. `cancelSchedule` resolve o ID dentro da organização e responde a ID desconhecido e a agendamento de idioma negado pela regra aprovada na Q03 (H04), sem expor post ou idioma.
- Executa em nome do humano que agendou, reautorizado na execução. Ator `system` e publicação sem reautorização estão excluídos por D05.
- Execução (Q16): `runDuePublications({ limit })`, chamada confiável do host (como `advancePolicyVersion`), com **uma transação por agendamento**: a falha ou o conflito de um não desfaz nem atrasa os demais, e nenhuma trava sobrevive entre agendamentos. Para cada agendamento vencido, fora de transação: ler a versão de política e pedir `publication.publish` para quem agendou. Depois, numa transação, na ordem de travas do serviço — **política** compartilhada → **post** exclusivo → **agendamento** `FOR UPDATE SKIP LOCKED`: versão divergente refaz a decisão (até três vezes, como em D05); linha pulada significa que outra instância cuida dela; agendamento que já não está `scheduled` ou ainda não venceu é ignorado; o resto segue a regra de `publish`. `schedulePublication` e `cancelSchedule` usam a mesma ordem com `FOR UPDATE` sem `SKIP LOCKED`, sem impasse. Se a revisão deixou de ser corrente ou aprovada, a publicação esperada mudou ou a política nega, o agendamento termina `failed` com código e evento, sem efeito na publicação. Idempotente sob reentrega e instâncias concorrentes.

### R7. SEO por idioma

- Campo `seo` tipado na revisão: `title?`, `description?`, `canonicalPath?`, `noindex` (padrão `false`), `imageMediaKey?`. Opcional na entrada, com defaults explícitos (Q21).
- `getPublished` devolve `seo` e `alternates` (idiomas com publicação do mesmo post e o slug de cada um, filtrados por `publication.read`), base para `hreflang` sem fallback.

### R8. Leitura pública por idioma, sem rebuild

- `listPublished(ctx, { language, cursor?, limit })` na S2a; filtros `category?` e `tag?` na S2b, junto com a taxonomia. Só publicações; limite máximo configurável.
- Paginação estável: ordem por chave que não muda enquanto a publicação existe, `(first_published_at, post_id)` decrescente, com cursor opaco (keyset). Republicar troca revisão e `published_at`, não a posição. Garantia: item publicado durante toda a paginação aparece exatamente uma vez; item publicado ou retirado no meio pode aparecer ou faltar, e o evento correspondente informa a mudança. A resposta traz `publishedAt` e `firstPublishedAt`.
- `listEvents` — contrato do cursor (implementação na Q18):
  - **Cursor opaco** (string versionada), emitido só pela biblioteca; o consumidor guarda e devolve sem interpretar. Cursor malformado, de outra organização ou de versão desconhecida → `invalid_input`.
  - **Ordem de entrega**, não de `sequence`: um evento só ganha posição quando nenhuma transação que possa precedê-lo continua aberta; nenhum evento ganha posição anterior a outra já entregue.
  - **Exatamente uma vez:** quem avança só com o cursor devolvido não pula nem repete evento confirmado; reler do mesmo cursor devolve a mesma página.
  - **Restauração:** depois de `pg_dump`/`pg_restore` (inclusive em outro cluster) e do procedimento em `operations.md`, cursores salvos continuam válidos ou são recusados com erro explícito e reinício documentado; nunca entrega silenciosa com lacuna.
  - **Semântica do PostgreSQL** ([documentação oficial, 9.27.8](https://www.postgresql.org/docs/18/functions-info.html#FUNCTIONS-PG-SNAPSHOT)): `pg_current_xact_id()` atribui o ID na primeira escrita da transação (aqui, no `lockPolicyVersion`, bem antes do `INSERT` do evento); `pg_snapshot_xmin` é o menor ID ainda ativo; `xid8` não dá a volta “durante a vida de uma instalação”, mas pertence à instalação: o dump grava os números antigos e o cluster restaurado tem contador próprio. Ordenar por `sequence` pula eventos (C05); guardar cursor por `xid8` absoluto não resiste à restauração.
- Catálogo versionado de eventos para invalidação e sitemap: `publication.published` (post, idioma, revisão, anterior, slug, slug anterior), `publication.unpublished` (se Q17), `schedule.created|cancelled|executed|failed`, `term.localized|moved|archived`, `media.registered`. Só identificadores, idiomas, slugs públicos, chaves de mídia (R2) e estados.

### R9. Paridade UI × MCP

- Toda operação com contexto entra nas duas entradas de aplicação e na matriz de paridade (A07 estendido), com prova de mutação (H12). Forma de entrega do MCP de autoria: Q19.
- Fora da matriz, por serem chamadas confiáveis do host sem contexto, não casos de uso de UI ou MCP: `listEvents`, `runDuePublications`, `advancePolicyVersion` e `migrate`. Cada uma tem teste próprio (C05, C09, A06, A08).
- O MCP documental segue somente leitura e serve 100% do manual da mesma versão.

## Contratos de aplicação

Mesmas regras da spec 002: contexto confiável separado do payload, validação no servidor, `Result` com os códigos existentes, sem HTTP. Novas ações de política propostas: `media.register`, `media.read`, `taxonomy.manage`, `taxonomy.read`, `publication.schedule`, `publication.unpublish` (Q17). Comparação usa `revision.read`; restauração usa `revision.edit`.

**Contextos delegados (invariante 11):** “humano ou agente” abaixo significa contexto sem `delegationId`; contexto delegado recebe `access_denied` em toda leitura além de `getTranslationJob`.

**Nota de migração para políticas permissivas:** um host cuja política permite por padrão (como o `authorize: () => true` do quickstart) passa a conceder automaticamente `publication.unpublish`, `publication.schedule`, `media.register` e `taxonomy.manage`. O manual e as notas de release mandam revisar a política antes de atualizar; o quickstart passa a mostrar uma lista explícita de ações.

| Operação | Fatia | Ator | Política (idioma) | Estado exigido / efeito |
| --- | --- | --- | --- | --- |
| `registerMedia` | S2a | humano | `media.register` (idioma sentinela `*`) | Grava asset; repetir devolve o existente. |
| `getMediaUsage` | S2a | humano ou agente | `media.read` (`*`) + leitura por idioma | Revisões e publicações que referenciam a chave, só em idiomas legíveis. |
| `compareRevisions` | S2a | humano ou agente | `revision.read` | Duas revisões do mesmo post e idioma. |
| `restoreRevision` | S2a | humano | `revision.edit` | Base corrente esperada; novo rascunho. |
| `listVariants` | S2a | humano ou agente | `revision.read` por idioma devolvido | Omite idiomas negados. |
| `getPublished` (estendido) | S2a | humano ou agente | `publication.read` (+ `postId`, H03) | `seo`, `alternates`, `mediaKeys`. |
| `listPublished` | S2a (filtros de termo na S2b) | humano ou agente | `publication.read` | Só publicações; paginação estável. |
| `listEvents` | S2a | host (sem contexto) | — | Contrato do cursor (R8). |
| `createTerm` / `localizeTerm` / `archiveTerm` | S2b | humano | `taxonomy.manage`; `createTerm` com `parentId` também no idioma `*` (emenda aprovada) e `archiveTerm` no idioma `*` | Slug único por organização, tipo e idioma; arquivar não apaga. Criação emite `term.localized` com `parentId` (`null` na raiz). Pai arquivado é recusado na criação (emenda aprovada); filhas existentes permanecem. |
| `moveTerm(ctx, { termId, parentId })` (emenda aprovada) | S2b | somente humano | `taxonomy.manage` no idioma `*` | Move categoria e subárvore, `null` para raiz. Recusa ciclos, pai arquivado (emenda aprovada) e profundidade acima de três mesmo com configuração maior. Emite `term.moved` com `termId` e `parentId`. |
| `listTerms` | S2b | humano ou agente | `taxonomy.read` / `publication.read` no modo público | — |
| `schedulePublication` / `cancelSchedule` | S2b | humano | `publication.schedule` | Revisão aprovada e corrente; um ativo por post e idioma; oráculo do cancelamento pela Q03. |
| `runDuePublications` | S2b | host (sem contexto) | reautoriza quem agendou: `publication.publish` | Mesmo efeito de `publish`, ou `failed` sem efeito. |
| `unpublish` | S2b, se Q17 | humano | `publication.unpublish` | Publicação esperada; remove o ponteiro, histórico preservado, slug liberado. A revisão retirada continua no estado `published` (emenda aprovada); republicar exige novo rascunho, revisão e aprovação. |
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

- **Migrações:** a `0.2.1` saiu sem migração (Q07), então a S2a usa o próximo número livre: `0002_editorial_content.sql` (S2a, inclui a FK da H10 com verificação prévia de órfãos): em `scriptum_revisions`, `document_format text NOT NULL DEFAULT 'host'`, `seo jsonb NOT NULL DEFAULT '{}'`, `restored_from_revision_id uuid` com FK composta; gatilho de imutabilidade recriado cobrindo as novas colunas; `scriptum_media`, `scriptum_revision_media`; colunas de entrega em `scriptum_events` conforme a Q18, com preenchimento explícito dos eventos 0.2 (todos confirmados quando a migração roda): na opção (a), posições por organização na ordem de `sequence` e linha contadora inicializada; na opção (b), `tx_id = '0'::xid8` gravado antes de definir o default `pg_current_xact_id()`, para não herdar o ID da transação da migração; `first_published_at` em publicações, preenchido pelo histórico; índice `(organization_id, language, first_published_at, post_id)`; `scriptum_revision_media` protegida contra `UPDATE` e `DELETE`. `0003_taxonomy_schedules.sql` (S2b): termos, localizações, `scriptum_revision_terms`, agendamentos (índice único parcial para o ativo por post e idioma) e, se Q17, ação na história de publicações.
- **Dados existentes:** revisões imutáveis não são reescritas; ficam `document_format = 'host'`, `seo = {}` e sem mídia vinculada. Ler, comparar, aprovar e publicar continuam possíveis; restaurar uma revisão `host` sob o registro novo exige conteúdo válido (Q08).
- **API:** acréscimos em `Content` (`seo`, `terms`), visões e `PolicyAction` são aditivos para entrada, mas políticas com `switch` exaustivo precisam tratar as novas ações (nota de migração). Remoções dependem de Q04/Q05.
- **Migração em versão patch:** se a Q07 mantiver H10 na `0.2.1`, essa patch exige rodar `migrate` (só adiciona uma FK, sem reescrever dados). A nota de release e `releases.md` dizem isso de forma explícita, e quem não migrar segue funcionando sem a nova garantia.
- **Teste de atualização:** aplicar `0001`, semear com dados equivalentes a uma instalação 0.2.0, migrar até a última e ler/publicar pela API nova.

## Aceite

Todos contra PostgreSQL real (16 e 18 na CI), conexões independentes e barreiras determinísticas, sem temporizações; efeitos verificados no banco.

**Parte 0:** H02, H03, H06a, H06b e H07–H16 com teste de regressão (ou verificação documental, em H15–H16) que falha antes da correção; H01, H04, H05 e o valor de `outcome` da H06b conforme a opção aprovada.

| ID | Fatia | Evidência |
| --- | --- | --- |
| C01 | S2a | **Primeiro teste.** Ordem de montagem para que o vermelho seja de asserção: (1) o mundo de teste passa o registro em `content` e um `blocks` permissivo, que a 0.2 aceita e ignora; (2) monta `E1` publicado e `E2` só com comandos da 0.2; (3) a **primeira** asserção é a recusa do nó não registrado (espera `invalid_input`; a 0.2 devolve `ok`); (4) só depois chama `listPublished` e `listEvents` e lê `seo`. Post `en` publicado em `E1` com bloco de mídia (alt), código, tabela e SEO; rascunho `E2` posterior. Nó não registrado (`script`, `html`, demo não aprovada, `link` `javascript:`, `src` com URL) → `invalid_input` sem linha nova. `getPublished` e `listPublished` devolvem `E1` com `seo`, `mediaKeys` e `alternates` só de idiomas publicados; nenhum campo de `E2`. `listEvents` entrega `publication.published` uma vez. |
| C02 | S2a | Mídia: chave não registrada, de outra organização, MIME incompatível ou `stat` nulo recusados sem efeito; `registerMedia` concorrente cria um asset; `getMediaUsage` reflete revisões e publicações; nenhuma URL persiste (varredura das tabelas). Porta indisponível → `unavailable`. |
| C03 | S2a | `listVariants` lista só idiomas legíveis, com estado, publicação e `outdated`. Comparar e restaurar: diferença determinística por campo e bloco; restaurar cria nova revisão com pai corrente e `restoredFromRevisionId`, sem herdar aprovação, tornando obsoleta a proposta pendente; restauração concorrente com edição na mesma base: só uma vence; revisão de outro post/idioma/organização → `not_found`. |
| C04 | S2a | Formato e migração: revisão 0.2 (`host`) legível, publicável e comparável após `0002_editorial_content.sql`; documento Tiptap válido com todos os blocos de referência passa; limites de profundidade, nós, tabela e tamanhos recusam sem efeito; imutabilidade cobre `seo`, formato e mídia. |
| C05 | S2a | Cursor de eventos, com barreiras e conexões independentes: (1) **caso da revisão S2-B-R1:** a transação A obtém o `xid` primeiro (trava a política); B insere o evento primeiro (`sequence` menor) e fica aberta; A insere o evento (`sequence` maior) e confirma; o leitor lê; B confirma; o leitor lê de novo; (2) o caso espelhado, com `xid` e `sequence` menores confirmando depois; (3) escritas concorrentes com leitores em paralelo. Em todos, a união das páginas é exatamente o conjunto confirmado, sem lacuna nem repetição, e reler do mesmo cursor devolve a mesma página. (4) Restauração: `pg_dump` com cursores salvos, executado dentro do contêiner do servidor (mesma versão do `pg_dump` e do servidor, sem depender de cliente no host), `pg_restore` em outro servidor descartável da mesma versão, procedimento documentado e novas escritas: os cursores salvos seguem sem lacuna ou são recusados com o erro documentado. Eventos sem conteúdo privado; telemetria sem chaves de mídia. |
| C06 | S2a | Paridade: matriz A07 estendida às operações S2a com contexto nas duas entradas, mesmos resultados e efeitos, com prova de mutação; contexto delegado negado em todas as leituras novas (invariante 11); exclusões de R9 testadas fora da matriz; MCP documental continua sem escrita. Links: `//host`, `/\host`, `javascript:` e `data:` recusados; `https://`, `/caminho`, `#ancora` e `mailto:` aceitos. |
| C07 | S2a | Prova de esquema (Q20): JSON produzido pelo editor Tiptap com as extensões de referência valida no registro; JSON com extensão não registrada falha. |
| C08 | S2b | Taxonomia e filtros `category`/`tag` de `listPublished`: mesmo slug em duas organizações e em idiomas diferentes; colisão na mesma organização, tipo e idioma → `conflict`; ciclo de categorias recusado; termo arquivado não pode ser atribuído, mas publicações antigas seguem legíveis; listagem pública só com termos usados por publicações no idioma. |
| C09 | S2b | Agendamento: duas instâncias executam `runDuePublications` em paralelo → uma publicação e um evento, na ordem de travas política → post → agendamento, sem impasse com `cancelSchedule` concorrente; revogação entre a decisão e a transação → nova decisão e `failed`; `cancelSchedule` de ID desconhecido e de idioma negado segue a Q03; revogação após agendar → `failed` por autorização, publicação anterior intacta; nova revisão corrente após agendar → `failed` por conflito; cancelamento concorrente com execução: só uma transição vence; relógio injetado, sem espera real. |
| C10 | S2b | Traduções: resolução do sinal conforme Q15, refletida em `listVariants`; resultado de tradução com mídia desconhecida recusado. |
| C11 | S2b | `unpublish` (se Q17): remove só o idioma escolhido, libera slug, preserva histórico, emite evento; leitores passam a `not_found`. |
| C12 | S2b | Paridade estendida às operações S2b, com prova de mutação. |
| C13 | ambas | Migrações a partir de 0.2.0, CI, `check:dist`, leitura integral do manual via MCP e `check:consumer` executando o quickstart atualizado contra banco vazio. |

## Plano técnico, TDD e tarefas

1. **Aprovação:** responder as dúvidas abertas (Q01, Q03–Q05, Q07–Q23; Q02 e Q06 viraram requisito); fixar versões exatas de qualquer dependência aprovada antes da instalação.
2. **Parte 0** (H01–H16): para cada correção, teste vermelho pelo motivo certo → correção → refatoração. Itens de autorização primeiro: H02 (leituras delegadas fora da tarefa) e H03 (contorno da política pelo slug), nessa ordem; H04 segue a opção aprovada na Q03.
3. **S2a — primeiro teste: C01.** O vermelho válido é a asserção (nó não registrado aceito ou `seo` ausente na leitura pública), com o harness já passando o registro e um `blocks` permissivo; `TypeError`, import ou conexão não contam. Depois C02–C07, um por vez.
4. **S2b:** C08–C12 na mesma disciplina.
5. **Regra de travas:** todo comando adquire as travas na ordem política (compartilhada) → post → agendamento ou proposta → taxonomia da organização (quando o comando altera ou atribui termos) → linha de entrega de eventos (Q18). Comandos de taxonomia não travam post: política → taxonomia → eventos, e **nenhum comando adquire trava depois de inserir o primeiro evento**: eventos são as últimas escritas da transação, antes do commit. Isso mantém curto o trecho serializado da Q18 (a) e evita impasse. Comandos da 0.2 que hoje inserem evento antes de outra escrita que trava linhas (`saveDraft` e `acceptProposal`, antes de `staleDependentProposals`) são reordenados, com teste.
6. **Arquitetura:** domínio em `src/core` (registro de blocos e validação estrutural em módulo próprio), portas novas em `types.ts`, primitivas transacionais em `StoreTransaction`, SQL só no adapter. Chamadas a portas externas (`stat`, política) fora da transação; travas na ordem política → post → agendamento.
7. **CI:** jobs existentes mantidos (PostgreSQL 16 e 18, documental separado, consumidor); `check:dist` com limpeza (H11); teste de atualização a partir de 0.2.0; restauração do C05 contra um segundo servidor descartável.
8. **Changesets e versão (Q22):** nota em inglês por PR; `pnpm exec changeset version`; data na entrada do `CHANGELOG` (H15); `dist/` versionado; tag `vX.Y.Z` após revisão e CI (D-009), sem registro público.
9. **Manual em inglês:** novos `docs/content.md` (documento, blocos, renderers, mídia, SEO), `docs/publishing.md` (leitura pública, eventos, cache, sitemap, agendamento) e, na S2b, taxonomia; atualizar `INDEX`, `editorial`, `reference` (comandos, portas, ações, limites; a seção [Events](../docs/reference.md#events) deixa de orientar leitura por `sequence`, H16), `operations` (migrações, efeito de backup e restauração no cursor de eventos e procedimento correspondente, agendador), `quickstart` (registro e porta de mídia), `releases` (migração 0.2 → 0.3, políticas permissivas, cursor após restauração), `mcp` e a skill. 100% servido pelo leitor MCP na mesma versão (`pnpm test:docs`); consumo por tag com `pnpm check:consumer`.
10. **Contexto interno:** registrar decisões por ID em `aicontext/arquitetura.md` e no índice na mesma entrega.

## Pendências da revisão da 0.2.1 (entram na 0.3.0)

Observações não bloqueantes da revisão consolidada do [PR #2](https://github.com/alfredo-petri/scriptum/pull/2#issuecomment-7902862095). Cada uma entra na S2a com teste ou ajuste de documentação.

| ID | Observação | Ação na S2a |
| --- | --- | --- |
| P01 | O texto do oráculo é mais amplo que o comportamento: `getVariant` e `getPublished` por `postId` consultam a política antes de procurar o post (`access_denied` mesmo para ID desconhecido); contexto delegado recebe `access_denied` mesmo com ID desconhecido. | Reescrever a regra no `reference.md` comando a comando, com teste que fixa cada resposta. |
| P02 | Entrada inválida de contexto delegado responde `invalid_input` antes de `access_denied`. | Documentar a ordem de erros (contexto → entrada → delegação → política → estado) e fixá-la em teste. |
| P03 | `telemetry.record` assíncrono que rejeita gera rejeição não tratada. | Junto com a H06b: tratar promessa rejeitada como falha ignorada, com teste. |
| P04 | Busca por slug negada passou a registrar `not_found` na telemetria. | Já avisado nas notas da Release `v0.2.1`; repetir em `releases.md` da 0.3.0. |
| P05 | Leitura por slug usa duas transações e novas tentativas limitadas. | Documentar custo no `operations.md`; sem mudança de código. |
| P06 | A paridade H08 não compara expressões de CHECK fora de listas `IN`, trata predicados de índice parcial como booleanos e reduz colunas de expressão. | Comparar expressões normalizadas (Drizzle renderizado × `pg_get_constraintdef`/`pg_get_indexdef`), com prova de mutação. |
| P07 | Commits intermediários da 0.2.1 deixaram `dist/` defasado. | Regra no fluxo: todo commit que muda `src/` inclui o `dist/` reconstruído; a S2a segue isso. |
| P08 | Não houve arquivo `.changeset` no histórico da 0.2.1. | Regra no fluxo: o Changeset entra em commit próprio antes de `pnpm release:version`. |

## Pendências da revisão da 0.3.0 (entram na S2b, 0.4.0)

Observações não bloqueantes das revisões consolidadas do [PR #3](https://github.com/alfredo-petri/scriptum/pull/3#issuecomment-7904028758) e do [PR #4](https://github.com/alfredo-petri/scriptum/pull/4#issuecomment-7904195477). Cada correção de comportamento entra com teste de regressão vermelho primeiro.

| ID | Observação | Ação na S2b |
| --- | --- | --- |
| P09 | `restoreRevision` e `acceptProposal` validam o conteúdo antes da política; quem não pode editar recebe `issues` com caminhos e tipos de nó. | Antes da decisão da política, devolver `invalid_input` sem `issues` detalhados; os detalhes só depois de autorizar. Teste com ator recusado. |
| P10 | Comparação de MIME sensível a maiúsculas (`image/PNG` × `image/png`). | Correção: normalizar para minúsculas no registro e na comparação, com regressão. |
| P11 | MIME da imagem de SEO fixo em `image/*`, enquanto a R2 pede tipos configuráveis por capacidade. | Opção `seoImageTypes` (padrão `image/*`), documentada e testada. |
| P12 | `seo.canonicalPath` aceita caracteres de controle. | Correção: recusar caracteres de controle, como `isSafeHref`, com regressão. |
| P13 | O teste de migração não verifica os IDs dos eventos anteriores à 0.3.0. | Teste: IDs não nulos e únicos após `0002`. |
| P14 | `compareRevisions` calcula a diferença dentro da transação que trava a política. | Carregar as revisões sob a trava e comparar depois do commit; teste que não há trava durante o cálculo. |
| P15 | Na reentrega de `completeTranslation`, `mediaKeys` é recalculado com o registro atual. | Correção: gravar as chaves com a proposta e devolver as gravadas; regressão com registro alterado entre as entregas. |
| P16 | Serialização por organização das escritas de eventos (Q18 opção a). | Documentar no `operations.md` como monitorar (telemetria por comando, espera de trava no contador). |
| P17 | Atualização a partir da 0.2.x exige parar as escritas. | Manter o aviso; a migração da S2b declara se exige parada (meta: não exigir). |
| P18 | Harness: a contagem fixa antes de `end()` pode fechar cedo se houver remoção por ociosidade em curso. | Contar os clientes identificados (eventos `connect`/`remove`). |
| P19 | Harness: cliente que falha ao conectar não emite `remove`; o teardown só cai no `hookTimeout`. | Timeout próprio em `close()` com mensagem clara. |
| P20 | `runDuePublications` converte qualquer erro de um item em `unavailable` e não emite telemetria; um defeito permanente se repete a cada execução sem aparecer. Pendência da próxima fatia, sem mudar o contrato na `0.4.0`. | Telemetria por item com resultado e duração, distinguindo `internal_error` de falha transitória; teste com item que falha sempre. |

## Proposta de divisão

| Parte | Conteúdo | Aceite | PR e versão (Q07, Q22) |
| --- | --- | --- | --- |
| S2-0 | Parte 0 | H01–H16 | PR próprio, `0.2.1` só com correções (H10 conforme Q07); contratos aprovados vão para `0.3.0` |
| S2a | Documento e blocos, mídia, comparar/restaurar, `listVariants`, SEO, leitura pública por idioma, cursor de eventos, paridade e prova de esquema | C01–C07, C13 | PR próprio, `0.3.0` |
| S2b | Taxonomia e filtros de `listPublished`, agendamento, resolução do sinal `outdated` (Q15), `unpublish` | C08–C12, C13 | PR próprio, `0.4.0` |

## Decisões aprovadas

Aprovadas em 2026-12-20 pelo mantenedor, cada uma com a recomendação registrada na [tabela de dúvidas](#dúvidas), que fica como histórico das opções.

| ID | Decisão | Motivo |
| --- | --- | --- |
| Q01 | **Emenda à spec 002:** aceite e rejeição recebem só `proposalId`; o texto da 002 foi corrigido. | A proposta congela as bases e o aceite as reconfere sob trava; bases esperadas seriam redundantes. |
| Q03 | IDs: existência não é segredo dentro da organização (só documentação); slug negado → `not_found`. | IDs são UUIDs; o slug é adivinhável e serve a leitura pública. |
| Q04 | Depreciar `Checkpoint` na `0.3.0` e remover depois; testes usam decorador de `Store`. | Evita quebra numa patch e tira o gancho da API pública. |
| Q05 | Novo `outcome: "internal_error"`, na `0.3.0`. | Amplia um tipo público; não cabe na patch. |
| Q07 | `0.2.1` só com correções, sem migração e sem novo `outcome`; H05, H06b e H10 vão para a `0.3.0`. | Patch segura de instalar, sem `migrate`. |
| Q08–Q15 | Registro `content` com `blocks` legado; validação estrutural própria; percurso de renderers; demos em lista estática; catálogo de mídia; termo com ID estável e atribuição na revisão; comparação por campo e bloco de topo; `acknowledgeSource` com reaprovação. | Aditivo, sem dependência de runtime nova e coerente com imutabilidade e D02. |
| Q16–Q18 | `runDuePublications` puxado pelo host; `unpublish` na S2b; cursor por posição de entrega por organização (opção a). | Sem fila na biblioteca; retirada de conteúdo suportada; cursor sem `xid`, resistente a restauração. |
| Q19 | **Amplia D01 da spec 002:** exportar definições das ferramentas MCP de autoria em `@alfredo-petri/scriptum/mcp`, sem SDK nem transporte. | Paridade real com o MCP sem acoplar transporte nem autenticação. |
| Q20–Q23 | Prova do editor com `@tiptap/core` em Happy DOM (devDependencies, versões fixadas antes da instalação); `seo` tipado; versões `0.2.1`/`0.3.0`/`0.4.0`; limites, ações e sentinela `*` como propostos. | Prova o esquema sem entregar UI; contrato explícito. |

### Dependências de desenvolvimento da prova do editor (Q20)

Fixadas antes da instalação, só em `devDependencies`; nenhuma entra no runtime nem em `dist/`.

| Pacote | Versão | Papel |
| --- | --- | --- |
| `@tiptap/core`, `@tiptap/pm` | 3.35.3 | Editor sem UI que produz o JSON validado no C07. |
| `@tiptap/starter-kit`, `@tiptap/extension-table` | 3.35.3 | Extensões que correspondem ao registro de referência. |
| `happy-dom` | 21.0.4 | DOM para o editor rodar no Vitest, sem navegador. |

**Política de links no C07:** a extensão `Link` do Tiptap grava `target`, `rel` e `class` nos atributos por padrão. O contrato aprovado (R1) aceita só `href` na marca `link`, então a prova configura a extensão para gravar apenas `href` (`addAttributes`), e o registro continua recusando os outros atributos. `target` e `rel` são decisão de apresentação: o renderer do host os acrescenta. O contrato não muda.

**Escopo da `0.2.1` (S2-0):** H01 (texto da 002), H02, H03, H04 (documentação), H06a, H07, H08, H09, H11–H16. Ficam para a `0.3.0`: H05, H06b e H10.

## Dúvidas

**Convertidas em requisito (fontes já resolvem):** Q02 → H02 e invariante 11 (regras 1 e 5 da spec 002, D-003); liberar leituras delegadas seria emenda a essas regras, não proposta aqui. Q06 → H09 (recusar, pelo [manual de operações](../docs/operations.md#backup-restore-and-rollback)). Q05 parcial → H06b (emitir telemetria já é exigido); só o valor de `outcome` segue aberto. Q16: a opção de ator `system` saiu, excluída por D05.

Histórico das opções avaliadas; as escolhas estão em [decisões aprovadas](#decisões-aprovadas). A coluna **Emenda** indica quando a escolha altera uma spec ou decisão aprovada e por isso exige aprovação explícita como emenda.

| ID | Dúvida | Opções | Impacto | Emenda | Recomendação |
| --- | --- | --- | --- | --- | --- |
| Q01 | H01: bases esperadas no aceite/rejeição | (a) corrigir o texto da spec 002: a proposta já congela as bases e o aceite as reconfere sob trava; (b) campos opcionais `expected…`; (c) obrigatórios | (a) só documentação; (b) aditivo e redundante; (c) quebra | **Sim, em qualquer opção:** tabela de contratos da [spec 002](002-editorial-core.md#contratos-de-aplicação) (D-003) — (a) muda o texto, (b)/(c) a API | (a) |
| Q03 | H04/H03 e `cancelSchedule`: oráculo na organização | (a) documentar: existência de IDs não é segredo dentro da organização; (b) `not_found` sempre que a leitura do recurso for negada; (c) (a) para IDs e `not_found` para slug negado | (a) nenhum código; (b) muda resultados e piora diagnóstico; (c) protege a busca pública por slug | Não | (c) |
| Q04 | H05: `Checkpoint` público | (a) manter e marcar `@internal`; (b) depreciar em 0.3.0 e remover depois, com decorador de `Store` nos testes; (c) remover já, com nota de migração | (b)/(c) quebram quem importa o tipo | Não | (b) |
| Q05 | H06b: valor de `outcome` para erro inesperado | (a) novo `"internal_error"` em `TelemetryEvent.outcome`; (b) reutilizar `unavailable` com marcador `unexpected: true` | (a) amplia tipo de saída (`switch` exaustivo do host precisa tratar); (b) mistura erro de programação com falha transitória | Não | (a) |
| Q07 | Veículo da Parte 0 | (a) PR e tag `0.2.1` com H10 (patch com migração `0002`); (b) `0.2.1` sem H10, FK na `0003`; (c) dentro da S2a | (a) exige `migrate` numa patch; (b) patch sem esquema; (c) atrasa as correções | Não | (b) |
| Q08 | Formato do documento | (a) `content` (registro) novo e `blocks` legado coexistindo, coluna de formato; (b) registro obrigatório com transformação de documentos | (a) aditivo; (b) quebra e exige migração do host | (b) sim: D03 (porta Standard Schema) | (a), depreciando `blocks` depois |
| Q09 | Profundidade da validação | (a) estrutural própria (tipos, atributos, filhos, marcas); (b) esquema ProseMirror completo via `@tiptap/pm` | (b) dependência de runtime pesada | Não | (a) |
| Q10 | Renderers | (a) percurso tipado genérico com renderer obrigatório por tipo; (b) só contrato e validação | (a) mais API para manter | Não | (a) |
| Q11 | Demos aprovadas | (a) lista estática do host, versionada no código; (b) catálogo persistido com fluxo de aprovação | (b) amplia escopo e se aproxima de S3/S4 | Não | (a) |
| Q12 | Mídia | (a) catálogo `scriptum_media` + `stat` no registro; (b) validar via porta a cada gravação, sem tabela | (b) sem integridade nem uso por chave | Não | (a) |
| Q13 | Taxonomia | Termo com ID estável e localizações vs termos independentes por idioma; atribuição na revisão vs no post | Na revisão: mudança passa por revisão e o publicado bate com o conteúdo | Não | ID estável com localizações; atribuição na revisão |
| Q14 | Comparação | (a) campos + blocos de topo por LCS sobre JSON canônico; (b) exigir `attrs.id` para movimentos; (c) devolver as duas versões | (b) obriga extensão de IDs no editor | Não | (a) |
| Q15 | Resolver `outdated` sem retraduzir | (a) `acknowledgeSource` cria rascunho com nova origem (reaprovação); (b) marcação fora da revisão; (c) não oferecer | (a) respeita imutabilidade e D02; (b) contraria a imutabilidade | (b) sim: D02 | (a) |
| Q16 | Disparo do agendamento | (a) `runDuePublications` puxado pelo host; (b) porta de fila empurrada pelo Scriptum | (b) acopla a biblioteca a uma fila | Não (ator `system` excluído por D05) | (a) |
| Q17 | `unpublish` na S2 | (a) incluir; (b) adiar | Sem ele, retirada de conteúdo e sitemap dependem do host | Não | (a), na S2b |
| Q18 | Cursor de eventos (R8) | (a) posição de entrega por organização, atribuída na transação do evento por uma linha contadora da organização travada no primeiro evento até o commit (depois da trava do post): posições contíguas na ordem de commit, sem `xid`, preservadas pelo dump como dados; `organizationId` obrigatório; (b) `tx_id xid8` + etapa que carimba posições só para eventos com `tx_id < pg_snapshot_xmin`; restauração exige procedimento que zera `tx_id` dos pendentes antes de reabrir escritas; permite cursor global; (c) leitura por `sequence` com janela de releitura e deduplicação no host | (a) serializa o trecho final das escritas da mesma organização; (b) sem serialização, com etapa de carimbo e procedimento obrigatório após restaurar; (c) não cumpre a invariante 9 | (c) sim: invariante 9 desta spec | (a) |
| Q19 | MCP de autoria | (a) manter só entradas de teste; (b) exportar descritores de ferramentas (`@alfredo-petri/scriptum/mcp`: nome, JSON Schema via Zod, handler) sem SDK nem transporte | (b) nova superfície pública | **(b) sim: D01** (spec 002, D-003), que limita as entradas a adaptadores de teste | (b) |
| Q20 | Prova do editor | (a) só fixtures; (b) teste com `@tiptap/core` e extensões em Happy DOM (devDependencies); (c) pacote React mínimo | (b) novas devDependencies | Não | (b) |
| Q21 | SEO | (a) campo `seo` tipado no conteúdo, traduzido junto; (b) manter em `metadata` livre | (a) amplia `Content` | Não | (a) |
| Q22 | Versões | (a) `0.2.1`, `0.3.0` (S2a), `0.4.0` (S2b); (b) S2 inteira em `0.3.0` | (b) PR muito grande | Não | (a) |
| Q23 | Limites e ações de política propostos (inclusive o sentinela `*`) | Aprovar os padrões e nomes acima ou ajustar | Mudar depois quebra políticas e dados | Não | Aprovar como estão |

## Adendo P20 — decisão SemVer: requisitos bloqueantes da `0.4.1` e desenho futuro da `0.5.0`

**Decisão de separação SemVer (2026-12-21):** o contrato corretivo da `0.4.1` foi aprovado tecnicamente pela dupla governança e autorizado para implementação; a `0.4.1` não adiciona API, tipos, campos, métodos, migração nem tabela e corrige somente a telemetria e a contenção de falhas do item 1 da [issue #6](https://github.com/alfredo-petri/scriptum/issues/6) com os campos e tipos existentes. O **item 1 permanece aberto** até a rotação ser entregue. Rotação durável, relatório detalhado e API aditiva ficam no **primeiro marco da minor S3a `0.5.0`**, sem migração própria, antes dos agentes; a Parte B deste adendo é apenas documental e está **sujeita à revalidação antes de implementar na S3a**. A spec 005 já está alinhada a esta separação e a spec 004 foi alinhada pela emenda explícita da S3a registrada abaixo. A Parte A é o contrato implementado na `0.4.1`.

### `0.4.1` — requisitos bloqueantes do patch (todos devem estar satisfeitos para liberar)

1. **Escopo, contrato e exports intocados.** `runDuePublications(input: { limit: number }): Promise<Result<DueReport>>`, `DueOutcome` (`executed | failed | skipped | unavailable`), `DueReport` (`Record<DueOutcome, number>`), `Scriptum`, `Store`, `StoreTransaction`, `TelemetryEvent`, `PolicyPort` e `TelemetryPort` não mudam: nenhum método, tipo exportado, campo, valor de união, `ErrorCode`, ação de política, evento de domínio, opção, dependência, índice, tabela ou migração novos. A chamada não ganha overload. `src/index.ts`, exportações `.`/`./postgres`/`./mcp` e o `dist` correspondente continuam com o mesmo conjunto de símbolos e assinaturas. Rotação, relatório detalhado, cursor, `rotation` e `listDuePage` **não existem** na `0.4.1`; o item 1 segue aberto.
2. **Legado e contagem.** A validação de `limit` (1..`limits.pageSize`), a seleção legada (`listDue`, ordem `publish_at, id`), a ordem de travas (`política` → `post` → `agendamento` com `FOR UPDATE SKIP LOCKED`), os eventos, o cancelamento concorrente e a reentrega não mudam. O `DueReport` mantém exatamente as quatro chaves e seus significados: `executed`, `failed` (terminal `access_denied`/`conflict`), `skipped` e `unavailable`. Um defeito inesperado em item continua contido e é somado em `unavailable` no `DueReport` legado, preservando a contagem antiga; ele é observado como `internal_error` na telemetria, nunca como falha transitória.
3. **Classificação reutiliza `isTransient` integral.** A classificação de transitoriedade usa o mesmo predicado já existente no serviço, percorrendo a cadeia de `cause`, com os padrões atuais `08*`, `40*`, `53*` e `57P*` — explicitamente `40001` (serialization failure) e `40P01` (deadlock detected) são transitórios — e os códigos de conexão `ECONNREFUSED`, `ECONNRESET` e `ETIMEDOUT`, além de `Failure` com código `unavailable`. Não se cria classificador reduzido por item que deixe `40001`/`40P01` virarem `internal_error`. Indisponibilidade da política e esgotamento das tentativas de política seguem `unavailable` retentável. Erro de programação ou `Failure` não transitório é inesperado: no item fica contido (`internal_error` na telemetria, `unavailable` no legado); na listagem é relançado.
4. **Item contido versus listagem relançada; `invalid_input` versus `unavailable`.** Exceção inesperada em um item não interrompe o lote: a transação do item reverte, os itens seguintes rodam, o `DueReport` a conta em `unavailable` e a telemetria a registra como `internal_error`. Exceção inesperada ao listar (por exemplo `TypeError` de store) registra a invocação como `internal_error` e é **relançada** ao chamador (H06b), sem processar itens. Entrada inválida retorna `Result` `invalid_input` (não retentável), sem listar, consultar política ou processar item, e a invocação é registrada como `invalid_input`. Falha transitória ao listar (incluindo `40001`/`40P01`, códigos de conexão e `Failure` `unavailable`) retorna `Result` `unavailable` com `retryable: true`, sem processar item, e a invocação é registrada como `unavailable`. `invalid_input`, `unavailable` e `internal_error` nunca se misturam.
5. **Telemetria — semântica, contagem e privacidade.** Só os campos existentes de `TelemetryEvent` (`command`, `outcome`, `durationMs`, `policyAttempts`, `packageVersion`), sem `usage`. Cada invocação emite **um** evento `command: "runDuePublications"` e cada item examinado emite **um** evento `command: "runDuePublications.item"` depois da tentativa (confirmada ou revertida) e antes do próximo item; não há evento para item não examinado. `durationMs` é a duração do item ou da invocação; `policyAttempts` é 1..3 tentativas de política do item (0 se falhar antes de perguntar) e 0 na invocação; `packageVersion` é a versão do pacote. `outcome` usa somente valores existentes: no item, `"ok"` para `executed` ou `skipped`, `"access_denied"`/`"conflict"` para o `failed` terminal correspondente, `"unavailable"` para falha transitória e `"internal_error"` para exceção inesperada; na invocação, `"ok"` quando o lote termina (mesmo com itens falhos), `"invalid_input"`, `"unavailable"` ou `"internal_error"` conforme o resultado/erro. Contagem documentada: `executed`/`skipped` do relatório correspondem a `"ok"` nos eventos de item; `failed` corresponde a `"access_denied"` + `"conflict"`; `unavailable` do relatório legado é a soma dos eventos de item `"unavailable"` + `"internal_error"`; a invocação é um evento à parte, não entra na contagem de itens. Telemetria é melhor esforço: evento cujo `record` lança ou rejeita é ignorado isoladamente, então a contagem observada pode ser menor, sem alterar relatório, banco ou eventos seguintes. Nenhum evento leva IDs de organização, post, agendamento ou ator, idioma, slug, título, conteúdo, chave de mídia, mensagem de erro ou cursor; os únicos textos são nomes de comando e resultados enumerados acima.
6. **Aceite de compatibilidade (bloqueante).** Consumidor legado: o quickstart e `scripts/consumer-check.ts` continuam compilando e executando `runDuePublications({ limit })` sem alteração, com o mesmo `Result` e exatamente os quatro contadores. Mocks e dublês existentes de `Scriptum`, `Store`, `StoreTransaction`, `PolicyPort` e `TelemetryPort` compilam e rodam sem edição (nenhum membro obrigatório novo); consumidores de telemetria com `switch` exaustivo sobre `TelemetryEvent["outcome"]` continuam válidos. Exports públicos inalterados (verificação de símbolos/assinaturas e `check:dist`). MCP: `createAuthoringTools`, seus descritores e a matriz de paridade não mudam; `runDuePublications` continua chamada do host, sem ferramenta MCP nova nem alteração de esquema de ferramenta (ausência verificada em teste).
7. **TDD e validação da `0.4.1` (PostgreSQL real 16 e 18, relógio injetado, sem espera real).** Preservar C09 e fixar: quatro chaves/contagens; `40001`, `40P01`, `08*`, `53*`, `57P*`, códigos de conexão e `Failure` `unavailable` classificados `unavailable` (nunca `internal_error`); `TypeError` em item contido, contado em `unavailable` no relatório e `internal_error` na telemetria, com item seguinte executado; `TypeError` ao listar emite `internal_error` e relança; inválido retorna `invalid_input` sem listar/política; transitório ao listar retorna `unavailable` retentável; política indisponível não vira `internal_error`; telemetria que lança/rejeita em um item não altera lote, banco ou eventos seguintes; duração/tentativas/versão e a relação de contagem acima conferem; varredura serializada dos eventos não acha dados sensíveis; exports, mocks, consumidor legado e ausência no MCP conferem. Rodar `pnpm type-check`, `pnpm build`, `pnpm test`, `pnpm check:dist`, `pnpm check:consumer`, atualizar manual/notas de telemetria e manter o item 1 aberto; sem `migrate` e sem parada de escritores.

### `0.5.0` — requisitos bloqueantes do primeiro marco da S3a (antes dos agentes)

**Emenda explícita da S3a (spec 004) — superfície total e compatibilidade da `0.5.0`:** o marco de rotação descrito nesta seção é o **primeiro** marco da `0.5.0`, mas a **superfície total da `0.5.0`** inclui a S3a da spec 004 (catálogo de agentes/skills, orçamento, runs, aprovações de run, retenção, worker delegado e `registerMemoryWrite`), depois da rotação e antes dos agentes; `/ai` e agendas ficam na S3b `0.6.0`; na S3a `0.5.0` entra `reapRuns` somente com itens `run` (lease vencido, reserva/etapa órfã e aprovação pendente expirada), enquanto itens `schedule`, `createAgentSchedule`, `runDueAgentSchedules` e `scheduleMinIntervalMinutes` ficam na S3b `0.6.0`. Compatibilidade com dublês legados: os novos campos de `Limits` são opcionais no próprio tipo exportado `Limits` (não apenas na entrada), com padrão; `TelemetryEvent` ganha apenas campos opcionais `due?` e `agent?` (dublês de `TelemetryPort` e leitores de `TelemetryEvent` compilam sem edição); `ProposalView` é mudança de tipo da `0.5.0` (minor `0.x`): preserva os campos existentes (salvo `usage`, que passa de `TranslationUsage` para `TranslationUsage | null`, mudança de tipo também para leitores, que precisam checar nulo sem promessa de compilação sem edição) e torna-se união discriminada com `kind` obrigatório (`"translation"` para traduções legadas) e campos operacionais novos obrigatórios no tipo (`agentId`, `agentVersionId`, `runId`; `null` quando aplicável); runtime sempre preenche `kind`; consumidores que apenas leem continuam compilando para campos comuns (leitura especializada estreita por `kind` conforme Q05), e quem constrói/retorna `ProposalView` precisa informar `kind` e os campos novos (sem promessa de compilação sem edição); `PolicyAction` é união aditiva documentada como risco para `switch` exaustivo; `Scriptum` 0.4 mantém a forma e as capacidades novas ficam em interseções aditivas (`DueRunner`, `AgentsRunner`). **Mudanças MCP da `0.5.0`:** `AuthoringToolsOptions` permanece exatamente `{ languages: string[]; limits?: Partial<Limits> }` (sem `agents`/`schedules`); os opt-ins ficam em tipos novos (`AgentAuthoringToolsOptions = AuthoringToolsOptions & { agents: true; schedules?: false }` em 0.5.0; `AgentSchedulerAuthoringToolsOptions = AuthoringToolsOptions & { agents: true; schedules: true }` em 0.6.0), e o overload 0.4 usa `options: AuthoringToolsOptions & { agents?: never; schedules?: never }`. `createAuthoringTools(scriptum, { languages, limits? })` preserva o conjunto 0.4; `createAuthoringTools(scriptum, { languages, limits?, agents: true })` exige o opt-in explícito `{ agents: true }` e expõe os descritores de S3a (catálogo de agentes/skills, orçamento, runs humanas, `decide_approval`, `purge_run` e comandos delegados do worker, inclusive `register_memory_write`) com schemas usando `languages`/`limits` do host, marca `AgentsRunner` ausente com opt-in lança `AgentsCapabilityError` (`agents_capability_missing`) sem conjunto parcial, e o campo aditivo `authoring: true` nos descritores públicos; ferramentas de agenda ficam para a `0.6.0`; `runDuePublicationsDetailed`/`DueRunner` continuam chamada do host sem ferramenta MCP. Testes de compilação de dublê legado (`Scriptum`, `Store`, `PolicyPort`, `TelemetryPort` e `Limits` sem campos novos) são obrigatórios na `0.5.0`; para `ProposalView`, teste de tipos cobre leitura com estreitamento por `kind` e construção atualizada com `kind`/campos novos (dublê construtor antigo sem `kind` não compila sem edição).

Todos os itens abaixo são bloqueantes para fechar o item 1 e para iniciar os agentes no mesmo marco; a entrega é minor e **sem migração própria** (a migração da S3a é a dos agentes e vem depois).

1. **API aditiva e escopo de versão.** `createScriptum` retorna `Scriptum & DueRunner` (interseção aditiva; `Scriptum` e a chamada antiga continuam válidos para consumidor legado e dublês). `DueRunner` exporta `runDuePublicationsDetailed(input: DueDetailedInput)`. `DueDetailedInput` tem `limit` (1..`limits.pageSize`) e **`rotation` obrigatório** contendo **`cursor` obrigatório** (`null` somente para iniciar o ciclo; string opaca devolvida pela chamada anterior depois). Sem `rotation` ou sem `cursor` dentro dela → `invalid_input` antes do store. Não há overload em `runDuePublications`, nem alteração de `DueReport`/`DueOutcome`; `DueDetailedReport` é tipo separado com `internal_error` distinto de `unavailable`, `examined`, `items` e `rotation`. Sem novo índice, tabela ou migração própria.
2. **Formas e aceite de compatibilidade/mocks/exports/MCP.** Tipos propostos: `DueItemResult = DueOutcome | "internal_error"`; `DueItemReport { result; durationMs; policyAttempts; failureCode?: "access_denied" | "conflict" }` (código só em `failed`); `DueDetailedReport extends DueReport { internal_error; examined; items; rotation: { cursor: string | null; cycleComplete: boolean } }`. `examined === items.length <= limit`; a soma dos cinco contadores (`executed`, `failed`, `skipped`, `unavailable`, `internal_error`) é `examined`; `DueReport` legado preserva quatro contadores. `TelemetryEvent` (tipo exportado existente) ganha, de forma aditiva, os campos opcionais `due?: { result: DueItemResult; failureCode?: "access_denied" | "conflict" }` e `agent?: { provider: string; modelId: string }`, mantendo `command`, `outcome`, `durationMs`, `policyAttempts`, `packageVersion` e o `usage?` existente e sem novo valor de `outcome`. `due?` aparece apenas em `runDuePublications.item` (presente só em item; `failureCode` só em `failed` terminal). `agent?` aparece apenas em eventos de comandos e etapas de agentes da S3 (`provider`/`modelId` são identificadores de configuração do modelo congelado/resolvido, exatamente essas duas chaves; nunca em comandos editoriais 0.2–0.4 nem em `runDuePublications`, e ausente na negação de autorização de `callRunTool`). Ambos são metadados de configuração, sem conteúdo, credenciais, URL, prompt, resposta, argumentos, saída, IDs de ator/organização/run/agente/versão/ferramenta/toolCall, `inputError`, estado, motivo ou dados pessoais; valem a mesma semântica, isolamento e proibição de dados sensíveis da `0.4.1`. O teste de chaves exatas está no item 7 desta seção `0.5.0`. Consumidor legado de `runDuePublications` e dublês tipados `Scriptum` continuam compilando sem edição; os novos nomes exportados são apenas os da capacidade aditiva `DueRunner` e seus tipos, documentados como adição minor. `createAuthoringTools` e o MCP não ganham ferramenta nem mudam esquemas: execução detalhada/rotação é chamada confiável do host, ausente do MCP (teste de ausência e paridade inalterada).
3. **Ordem total alinhada ao índice, sem alegar cobertura total.** Ordem `(publish_at, id, organization_id)` crescente, alinhada ao prefixo `(publish_at, id)` do índice parcial existente `scriptum_schedules_due (publish_at, id) WHERE state = 'scheduled'`. `organization_id` só desempata `publish_at` e `id` iguais entre organizações (a PK é `(organization_id, id)`; `id` não é global). Não se afirma que o índice cobre a ordem inteira nem que dispensa ordenação adicional: ele cobre o prefixo e a consulta keyset ordena a tupla completa. Sem índice ou migração nova.
4. **Fronteira fixa por ciclo registrada no cursor, sem avançar o corte por página.** Ao receber `cursor: null`, a chamada fixa `cutoff` a partir de `ClockPort.now()` em UTC canônico de microssegundos (milissegundos completados com zeros até seis casas) e o registra no cursor devolvido junto da última posição examinada `(publish_at, id, organization_id)`. Todas as páginas do ciclo usam exatamente o mesmo `cutoff` (`state = 'scheduled' AND publish_at <= cutoff` e tupla > última examinada), sem reler `now()` para o corte nem avançá-lo; páginas seguintes decodificam `cutoff` do cursor e o preservam inalterado no próximo cursor. `limit` limita itens examinados; o adapter busca `limit + 1` para informar `hasMore` sem examinar a linha extra. O cursor avança depois da última examinada independentemente de o item terminar `executed`, `failed`, `skipped`, `unavailable` ou `internal_error`; item falho nunca prende o início do lote. Lote vazio, parcial ou cheio sem linha seguinte devolve `rotation.cursor: null` e `cycleComplete: true`; a chamada seguinte com `cursor: null` inicia novo ciclo com novo `cutoff`, revendo o item falho que segue `scheduled`.
5. **Garantias e limites explícitos do ciclo (sem snapshot entre chamadas).** O corte fixo garante que agendamentos inseridos normalmente durante o ciclo com `publish_at > cutoff` não entram nele, não o estendem e serão vistos no ciclo seguinte; com inserções contínuas após o corte, o ciclo termina em `cursor: null`/`cycleComplete: true` e o próximo ciclo inclui os novos e revê o item falho. Não há snapshot entre chamadas: cada página lê o estado confirmado no momento da própria consulta, e o item relê estado/vencimento sob suas travas; cancelamento ou mudança de estado anterior ao item vira `skipped`. Limites: inserção retroativa (inclusive SQL manual) com `publish_at <= cutoff` e tupla **atrás** do cursor não é vista no ciclo atual e só aparece no seguinte; inserida à frente do cursor pode aparecer no mesmo ciclo; inserção retroativa contínua à frente pode estender um ciclo (não se promete término sob backfill arbitrário); linha com `publish_at > cutoff` só entra no próximo ciclo; não se promete que toda linha inserida durante o ciclo seja examinada nele nem igualdade de resultado entre duas instâncias concorrentes. A garantia é a janela limitada por `cutoff`, avanço estrito da tupla dentro do ciclo sem reexame da mesma posição e encerramento quando o adapter informa `hasMore === false`.
6. **Validação do cursor e da chave vinda do adapter, datas reais UTC em microssegundos, fim de lote consistente e contratos explícitos.** O token de cursor é opaco e **versionado** pela biblioteca (versão e tipo de cursor de agendamentos, mais `cutoff` e a última posição `(publish_at, id, organization_id)`). Antes de chamar o store, decodificar e validar o cursor: versão/tipo/formato, `cutoff` e `publish_at` da última posição como instantes **UTC de calendário real** (ano/mês/dia gregorianos existentes, incluindo bissexto; hora 00–23; minuto/segundo 00–59), no texto canônico `YYYY-MM-DDTHH:MM:SS.ffffffZ`, com **round-trip exato dos seis dígitos fracionários** pelo parser/formatter próprio (nunca via `Date`); `publish_at` da posição `<= cutoff`; `organizationId` de 1 a 200 caracteres e `id` UUID válido. Violação → `invalid_input` (`rotation.cursor`) sem chamar store, listar, consultar política ou produzir efeito. Depois da resposta do adapter, validar antes de processar qualquer item ou devolver cursor cada `dueKey` (mesmo texto e round-trip, calendário real, `<= cutoff`), `organizationId`/`id` válidos, ordem estritamente crescente da tupla `(dueKey, id, organization_id)` após a posição anterior, no máximo `limit` linhas, `hasMore` booleano e fim de lote consistente: `hasMore === true` exige exatamente `limit` linhas e próximo cursor não nulo com o mesmo `cutoff` e a última chave validada; `hasMore === false` exige próxima posição `null` e `cycleComplete: true` (nunca linha vazia com `hasMore: true`, `rows.length < limit` com `hasMore: true`, ou cursor não nulo no fim). Chave/página inconsistente do adapter é falha de contrato do store: erro explícito antes de qualquer item/cursor, registrado como `internal_error` (não é `invalid_input` do chamador nem `unavailable` retentável) e relançado ao chamador como falha inesperada de listagem (H06b); não há avanço parcial de cursor. O adapter PostgreSQL é o único presumido; só ele implementa `listDuePage`; stores customizados continuam válidos para o legado e recebem `invalid_input` explícito na rotação sem `listDuePage`, sem fallback para `listDue`.

```ts
/** Instante UTC canônico com seis casas fracionárias: YYYY-MM-DDTHH:MM:SS.ffffffZ. */
export type DueUtcInstant = string

export interface DueCursorPosition {
  publishAt: DueUtcInstant
  id: string
  organizationId: string // 1..200 caracteres
}

export interface DuePageRow extends ScheduleRecord {
  /** Mesmo instante exato de publish_at vindo do banco, em UTC canônico de microssegundos. */
  dueKey: DueUtcInstant
}

export interface DuePage {
  rows: DuePageRow[]
  hasMore: boolean
}

export interface StoreTransaction {
  // ... membros existentes da 0.4.0 inalterados ...
  /**
   * Primitiva opcional e aditiva da 0.5.0. Recebe o cutoff UTC canônico já validado, a última posição
   * estritamente anterior (ou null) e o máximo de linhas; devolve até limit linhas em ordem
   * (publish_at, id, organization_id), com state = 'scheduled', publish_at <= cutoff e tupla > after,
   * e hasMore verdadeiro se existir ao menos uma linha elegível seguinte (consulta limit + 1).
   */
  listDuePage?(cutoff: DueUtcInstant, after: DueCursorPosition | null, limit: number): Promise<DuePage>
}
```

Exports aditivos previstos somente na `0.5.0` (minor): em `.` os tipos `DueRunner`, `DueDetailedInput`, `DueDetailedReport`, `DueItemReport`, `DueItemResult`, `DueCursorPosition`, `DuePageRow`, `DuePage` e `DueUtcInstant`, com `createScriptum` retornando `Scriptum & DueRunner`; `DuePage`/`DuePageRow`/`DueCursorPosition`/`DueUtcInstant` são exportados também pelo subcaminho `/postgres` por reexportação de tipos de `StoreTransaction`, e `StoreTransaction.listDuePage?` é opcional. Os exports existentes de `.`/`./postgres`/`./mcp` permanecem; nenhum nome é adicionado na `0.4.1`. Teste de compilação de store customizado: um objeto `Store` com somente `{ transaction }` e um `StoreTransaction` sem `listDuePage` (mas com `listDue`) continua atribuível e funciona no legado; um store com `listDuePage(cutoff: DueUtcInstant, after: DueCursorPosition | null, limit: number): Promise<DuePage>` compila. Em runtime, rotação em store sem `listDuePage` retorna `invalid_input` antes de listar e **não** chama `listDue` como fallback (espião com zero chamadas).
7. **TDD e operação bloqueantes do marco `0.5.0` (PostgreSQL real 16 e 18).** Provar em conexões independentes, relógio injetado e barreiras: ordem `(publish_at, id, organization_id)` com mesmo `id` em duas organizações e mesmo instante; microssegundos distintos dentro do mesmo milissegundo; `cutoff` fixo entre páginas com relógio avançando e inserções contínuas com `publish_at > cutoff` sem impedir o término do ciclo, com `cursor: null`/`cycleComplete: true`, e próximo ciclo incluindo as inserções e revendo item falho (que falha sempre aparece como `internal_error` na telemetria e é tentado de novo no ciclo seguinte); inserção retroativa atrás do cursor adiada para o ciclo seguinte e à frente aparecendo no mesmo ciclo; item falho não prende o lote e o cursor avança em todos os resultados; cursor inválido/ausente em `rotation`, data inexistente/fora do calendário/round-trip divergente/precisão fracionária diferente/organização ou UUID inválido rejeitados antes do store (espião prova zero chamadas); adapter devolvendo `dueKey` inválido, fora de ordem, `> cutoff`, página acima de `limit`, `hasMore` inconsistente ou fim de lote contraditório é rejeitado antes de qualquer efeito; cursor final nulo só com `hasMore: false`; retomada por outra instância/restart com cursor persistido pelo host; duas instâncias com o mesmo cursor e `SKIP LOCKED`/estado sem duplicar publicação/evento; cancelamento concorrente com uma transição vencedora; `lockViolations` vazio; store customizado sem `listDuePage` retorna `invalid_input`. Teste de chaves exatas de `TelemetryEvent` (0.5.0): evento de comando/etapa de agente tem somente as chaves base aplicáveis + `agent` (e `usage` existente quando houver uso na etapa), com `Object.keys(agent)` exatos `{ provider, modelId }` iguais ao modelo congelado/resolvido; `agent` só aparece em eventos de comandos e etapas de agentes da S3 (nunca em comandos editoriais 0.2–0.4, `runDuePublications` ou negação de autorização de `callRunTool`); `due` só aparece em `runDuePublications.item`, com `Object.keys(due)` exatos `{ result }` ou `{ result, failureCode }` (este só em `failed` terminal); nenhum evento tem chave extra e a varredura não acha credenciais/conteúdo/IDs proibidos. Repetir aceites de consumidor legado/mocks/exports/MCP. Atualizar manual, Changeset, `dist` no commit de código, `pnpm type-check`, `pnpm build`, `pnpm test`, `pnpm check:dist`, `pnpm check:consumer` e `pnpm test:docs` (manual integral via MCP). Operação: host persiste duramente o cursor (incluindo o `cutoff` nele) entre chamadas/reinícios, com dono único ou lease/compare-and-swap; perda do cursor causa reexame idempotente, nunca publicação duplicada nem agendamento pulado; listagem falha mantém cursor anterior; alertas separados para `internal_error` e `unavailable`; sem backoff nem tentativas persistidas (item defeituoso é revisto uma vez por ciclo e exige correção operacional); upgrade para `0.5.0` não exige migração para esta rotação.
