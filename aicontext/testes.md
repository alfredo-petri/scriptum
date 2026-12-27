# Testes e CI

Consulte quando for planejar, classificar, executar ou revisar testes e o fluxo de CI.

## Orientação

A CI é a validação que decide, inclusive para revisão. Localmente, rode só o que a mudança tocou (`pnpm test:changed`, ou o comando do projeto); a suíte completa roda no GitHub. Não use `retry` para mascarar teste instável nem aumente timeouts para esconder lentidão.

Projetos nomeados do Vitest são definidos por dependência real, não pelo nome do arquivo: `node` (Node puro, sem banco), `dom` (DOM/editor com Happy DOM e PostgreSQL real), `postgres` (regras e adapter contra PostgreSQL real), `executor` (executor com AI SDK simulado e PostgreSQL real) e `docs` (contrato documental, sem banco). O mapa explícito de projeto e shard fica em `test/projects.ts`; a guarda `test/test-projects.test.ts` reprova arquivo sem projeto, arquivo em dois projetos, projeto vazio, shard vazio, shard duplicado e teste de projeto sem banco que importe banco. `node` e `docs` rodam uma vez, sem `globalSetup` de banco; `postgres`, `dom` e `executor` rodam nas duas versões do PostgreSQL (16 e 18), em jobs separados.

Inventário medido na CI de 2026-12-23 (run 51467822811; soma das durações por arquivo do Vitest, não tempo de parede):

| Projeto | Arquivos | Testes | Soma PG16 | Soma PG18 | Dependência real | Shards |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| `postgres` | 73 | 618 | 322,8 s | 222,0 s | PostgreSQL real | 2 × PostgreSQL 16/18 |
| `executor` | 5 | 179 | 80,6 s | 57,8 s | PostgreSQL real + AI SDK (`ai/test`) | 1 × PostgreSQL 16/18 |
| `dom` | 1 | 2 | 0,9 s | 0,6 s | PostgreSQL real + Happy DOM/Tiptap | 1 × PostgreSQL 16/18 |
| `node` | 2 | 7 | 22,4 s | 13,2 s | Node puro (build/`dist` e exports) | 1 (sem PostgreSQL) |
| `docs` | 2 | 8 | 0,6 s | — | Morpheus, sem banco | 1 (sem PostgreSQL) |
| **Total** | **83** | **814** | | | | |

`postgres` tem 2 shards equilibrados por duração: shard 1 (37 arquivos, 290 testes, 160,9 s PG16/111,5 s PG18) e shard 2 (36 arquivos, 328 testes, 161,9 s PG16/110,5 s PG18). Não há projeto separado de "domínio": os testes de regras usam `createWorld` contra PostgreSQL real, então pertencem a `postgres`. `executor` reúne `g10-*` e `m02-credits` (único outro teste que usa `support/executor.ts`). Só `postgres` ganha shards: `m12-migration.test.ts` sozinho leva 48,9 s (PG16) e 33,4 s (PG18), então 3 ou 4 shards não encurtam o caminho crítico e consomem jobs concorrentes; o plano gratuito tem 20 jobs concorrentes por conta, compartilhados entre Portfolio, Morpheus e Scriptum. `executor`, `dom`, `node` e `docs` não dividem em shards porque já terminam em segundos e dividir só somaria jobs.

A CI tem 12 jobs ao todo: `node` (type-check, `check:dist` e projeto `node`, sem serviço PostgreSQL), `postgres` (2 shards × 2 versões = 4), `dom` (2), `executor` (2), `consumer`, `docs` e o portão final `ci`. Antes eram 5 jobs (4 em `ci.yml` + 1 em `docs.yml`), com a suíte Core inteira em cada versão do PostgreSQL (3,5 min em PG16 e 2,5 min em PG18), consumidor limpo 0,7 min, executor 0,7 min e docs 0,3 min. Cada job de teste ganha banco próprio no shard, timeout, cache do pnpm, matriz com `fail-fast: false` e artefato JSON; a execução antiga do mesmo PR é cancelada. O portão `ci` depende de todos, roda com `always()` e reprova falha, cancelamento, pulo não previsto, artefato de shard ausente ou queda na contagem de testes.

## Comandos locais

Os testes de banco usam PostgreSQL real (Docker rootless por padrão, ou `SCRIPTUM_TEST_ADMIN_URL`); `node` e `docs` não precisam de banco.

```sh
pnpm test:node       # Node puro, sem banco: dist, exports e guarda de projetos
pnpm test:dom        # DOM/editor (Happy DOM) + PostgreSQL real
pnpm test:postgres   # regras e adapter contra PostgreSQL real
pnpm test:executor   # AI SDK simulado + PostgreSQL real
pnpm test:docs       # contrato documental via Morpheus
pnpm test:changed    # só o que mudou em relação a origin/main (SCRIPTUM_TEST_CHANGED_BASE muda a base)
```

Para repetir um arquivo, acrescente o caminho ao comando do projeto (`pnpm test:postgres test/a01-translation-convergence.test.ts`, `pnpm test:docs test/docs/naming.test.ts` ou `pnpm exec vitest run --project executor test/g10-executor.test.ts`). `pnpm test` continua rodando todos os projetos não documentais; `pnpm test:executor`, `pnpm test:docs`, `pnpm check:consumer` e `pnpm check:dist` seguem válidos.

## Como verificar

- `pnpm test:node` passa sem banco; `pnpm type-check` passa.
- No PR, os jobs `postgres` (PG16/18), `dom` (PG16/18), `executor` (PG16/18), `node`, `consumer` e `docs` ficam verdes e o job `ci` agrega o resumo por projeto/shard (testes, falhas, duração, nome do teste que falhou e comando local para repetir o arquivo) e conclui verde.
- A soma de testes executados em todos os shards é pelo menos o total registrado em `test/projects.ts` (814 na migração); nenhum arquivo de `test/**/*.test.ts` fica fora de exatamente um projeto e de exatamente um shard.

## Referências

- Mapa de projetos e shards: [test/projects.ts](../test/projects.ts)
- Guarda: [test/test-projects.test.ts](../test/test-projects.test.ts)
- Fluxo de desenvolvimento: [desenvolvimento.md](desenvolvimento.md)
- Workflows: [.github/workflows/ci.yml](../.github/workflows/ci.yml) e [.github/workflows/docs.yml](../.github/workflows/docs.yml)
