# Testes e CI

Consulte quando for planejar, classificar, executar ou revisar testes e o fluxo de CI.

## Orientação

A CI é a validação decisiva, inclusive para revisão. Localmente, rode testes específicos do que foi tocado (`pnpm test:changed --plan` mostra o plano sem rodar a suíte; `pnpm test:changed` executa só a seleção segura) e os tipos e lint pertinentes; a suíte completa roda só no GitHub. Manifesto (`package.json`) isolado não executa nada; manifesto combinado com um teste dirigido executa apenas esse caso dirigido. Lock, configuração ampla, mudanças que afetam muitos testes e combinações que cobririam a suíte não disparam o Vitest local: o comando pede seleção dirigida (`pnpm test:<projeto> <arquivo>`) e deixa o restante à CI. `migrations/*.sql` isolado seleciona os casos de migração específicos. `README.md`, `CHANGELOG.md`, `docs/`, `specs/` e `aicontext/` acionam o recorte Vitest `docs` (`test/docs/*`), não o contrato Morpheus completo que a CI (`pnpm test:docs`) verifica. Não use `retry` para mascarar teste instável nem aumente timeouts para esconder lentidão.

Projetos nomeados do Vitest são definidos por dependência real, não pelo nome do arquivo: `node` (Node puro, sem banco), `dom` (DOM/editor com Happy DOM e PostgreSQL real), `postgres` (regras e adapter contra PostgreSQL real), `executor` (executor com AI SDK simulado e PostgreSQL real) e `docs` (contrato documental, sem banco). O mapa explícito de projeto e shard fica em `test/projects.ts`; a guarda `test/test-projects.test.ts` reprova arquivo sem projeto em qualquer pasta (`.test.ts`, `.test.tsx`, `.spec.ts` etc.), arquivo em dois projetos, projeto vazio, shard vazio, shard duplicado, teste de projeto sem banco que importe banco direta ou transitivamente e matriz de CI que divirja do mapa. `node` e `docs` rodam uma vez, sem `globalSetup` de banco; `postgres`, `dom` e `executor` rodam nas duas versões do PostgreSQL (16 e 18).

Inventário medido na CI de 2026-12-23, antes da guarda (run 51467822811; soma das durações por arquivo do Vitest, não tempo de parede):

| Projeto | Arquivos | Testes | Soma PG16 | Soma PG18 | Dependência real | Shards |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| `postgres` | 73 | 618 | 322,8 s | 222,0 s | PostgreSQL real | 2 × PostgreSQL 16/18 |
| `executor` | 5 | 179 | 80,6 s | 57,8 s | PostgreSQL real + AI SDK (`ai/test`) | 1 × PostgreSQL 16/18 |
| `dom` | 1 | 2 | 0,9 s | 0,6 s | PostgreSQL real + Happy DOM/Tiptap | 1 × PostgreSQL 16/18 |
| `node` | 2 | 7 | 22,4 s | 13,2 s | Node puro (build/`dist` e exports) | 1 (sem PostgreSQL) |
| `docs` | 2 | 8 | 0,6 s | — | Morpheus, sem banco | 1 (sem PostgreSQL) |
| **Total** | **83** | **814** | | | | |

`postgres` tem 2 shards equilibrados por duração: shard 1 (37 arquivos, 290 testes, 160,9 s PG16/111,5 s PG18) e shard 2 (36 arquivos, 328 testes, 161,9 s PG16/110,5 s PG18). Não há projeto separado de "domínio": os testes de regras usam `createWorld` contra PostgreSQL real, então pertencem a `postgres`. `executor` reúne `g10-*` e `m02-credits` (único outro teste que usa `support/executor.ts`). Só `postgres` ganha shards: `m12-migration.test.ts` sozinho leva 48,9 s (PG16) e 33,4 s (PG18), então 3 ou 4 shards não encurtam o caminho crítico e consomem jobs concorrentes; o plano gratuito tem 20 jobs concorrentes por conta, compartilhados entre Portfolio, Morpheus e Scriptum. `executor`, `dom`, `node` e `docs` não dividem em shards porque já terminam em segundos e dividir só somaria jobs.

A CI tem 9 jobs ao todo: `node` (type-check, `check:dist`, projeto `node`, checkout e suíte do Morpheus, projeto `docs`, sem serviço PostgreSQL), `postgres` (2 shards × 2 versões = 4; um job coleta os inventários da base do PR e do candidato como próxima base com serviço PostgreSQL), `executor` (merge de `dom` e `executor`, 2 versões do PostgreSQL), `consumer` e o portão final `ci`. Antes eram 5 jobs (4 em `ci.yml` + 1 de documentação), com a suíte Core inteira em cada versão do PostgreSQL (3,5 min em PG16 e 2,5 min em PG18), consumidor limpo 0,7 min, executor 0,7 min e docs 0,3 min. Cada job de teste ganha banco próprio no shard, timeout, cache do pnpm, matriz com `fail-fast: false` e artefato JSON. Concorrência: só `pull_request` cancela execução superada, agrupado pelo número do PR; `main`, `dispatch` e `schedule` usam grupo por execução (`github.run_id`), então três pushes da `main` não descartam o pendente. O portão `ci` depende de todos e reprova qualquer item de `needs` que não esteja `success`, job do workflow ausente de `needs`, cancelamento, pulo não previsto, artefato de shard ausente, divergência de matriz e diferença de identidade, multiplicidade, ambiente ou shard em relação à base sem remoção declarada. O resumo mostra duração por shard e avisa desequilíbrio relevante (max/min ≥ 1,25 e diferença ≥ 10 s).

## Comandos locais

Os testes de banco usam PostgreSQL real (Docker rootless por padrão, ou `SCRIPTUM_TEST_ADMIN_URL`); `node` e `docs` não precisam de banco.

```sh
pnpm test:node       # Node puro, sem banco: dist, exports e guarda de projetos
pnpm test:dom        # DOM/editor (Happy DOM) + PostgreSQL real
pnpm test:postgres   # regras e adapter contra PostgreSQL real
pnpm test:executor   # projeto executor do mapa (g10-* e m02), sem lista duplicada no package.json
pnpm test:docs       # contrato documental via Morpheus
pnpm test:changed --plan   # mostra o plano de seleção pelo diff contra a base, sem rodar a suíte
pnpm test:changed          # executa só a seleção segura do que mudou em relação a origin/main (SCRIPTUM_TEST_CHANGED_BASE muda a base)
```

Para repetir um arquivo, acrescente o caminho ao comando do projeto (`pnpm test:postgres test/a01-translation-convergence.test.ts` ou `pnpm exec vitest run --project executor test/g10-executor.test.ts`). Para repetir um arquivo documental use `pnpm exec vitest run -c vitest.docs.config.ts test/docs/naming.test.ts`; `pnpm test:docs` executa primeiro toda a suíte do Morpheus, não sendo o recorte de um arquivo. `pnpm test` continua rodando todos os projetos não documentais; `pnpm test:executor` lê `projects.executor` do mapa (a CI 7.1.16 nos dois PostgreSQL, o `ai-latest.yml` e os relatórios usam o mesmo comando), `pnpm test:docs`, `pnpm check:consumer` e `pnpm check:dist` seguem válidos.

## Como verificar

- `pnpm test:node` passa sem banco; `pnpm type-check` passa.
- No PR, os jobs `postgres` (PG16/18), `executor` (PG16/18, com `dom`), `node` (com `docs`), `consumer` ficam verdes e o job `ci` agrega o resumo por projeto/shard (testes executados, falhas, pulados/todo, duração, teste que falhou ou foi rejeitado e comando local para repetir o arquivo), compara com o inventário da base do PR, verifica o inventário do candidato como próxima base contra os casos executados e conclui verde.
- O inventário da base é coletado no checkout da base com a mesma descoberta completa da guarda (`test/**`, qualquer pasta, `.test.ts`, `.test.tsx`, `.spec.ts` etc., respeitando `test/docs` à parte), independente do que ainda existe na cabeça. A coleta usa a API pública do Vitest em processo isolado (`createVitest` + `collect`), preservando configuração, projetos, setup, caminhos e docs, sem executar a suíte; inclui `.skip`, `.todo` e filhos de `describe.skip`, fecha o Vitest em `finally` e reprova `unhandledErrors`, erros de módulo/suíte, import quebrado, processo e arquivo/config ausente. A comparação exige a mesma identidade e multiplicidade por caso, arquivo e shard em cada ambiente obrigatório (PostgreSQL 16 e PostgreSQL 18 separadamente nos projetos de banco; uma vez em `node` e `docs`, sem exigir PG deles), reprova arquivo inteiro ausente ou duplicado, `pending` ou status ilegítimo e falha; skips/todos só passam declarados com motivo em `expectedSkips` e aparecem separados no resumo, sem contar como sucesso. Remoção declarada só passa se o caso e todas as suas ocorrências sumirem de todos os ambientes; um skip autorizado permanece no inventário completo da base seguinte, então apagá-lo sem `expectedRemovals` reprova. O inventário do candidato é uma coleta Vitest no commit candidato (sem executar a suíte de novo) e precisa bater com os casos descobertos por shard e ambiente (executados e skips/todos justificados), sem contagem fixa, preservada a comparação principal contra a base do PR. Relatórios normalizam caminhos absolutos ou relativos pela raiz efetiva do checkout, sem adivinhar sufixo `/test/` (dois caminhos com mesmo sufixo, fora de `test/`, subpastas e `docs` permanecem distintos; ausente, colisão e duplicado genuíno reprovam).
- Não há contagem fixa à mão: todo arquivo de teste descoberto no repositório pertence a exatamente um projeto e um shard; acrescentar teste não exige edição de base; remover teste exige declaração explícita com motivo em `expectedRemovals` (ou reprova); skip/todo não previsto sem motivo reprova e os previstos ficam em `expectedSkips` com motivo e aparecem no resumo. A matriz da CI é conferida contra o mapa de shards.
- A identidade de um teste é estruturada e sem ambiguidade: caminho relativo + segmentos de grupos (`describe`) em ordem externa → interna + título literal. A coleta obtém os grupos via `test.parent` até o módulo (excluído) e `test.name`; o relatório JSON usa `[...assertion.ancestorTitles, assertion.title]`. Não se reconstrói identidade de `fullName`, não se concatena por delimitador nem se normaliza o texto; dados sem título literal ou `ancestorTitles` reprovam em vez de usar fallback. Mapas, multiplicidade, exceções e resumo usam a chave estruturada; a exibição legível (`[grupo] > título`) não governa a comparação. Exceções em `expectedSkips`/`expectedRemovals` declaram `project`, `file`, `groups`, `title` e `reason` exatos; uma declaração não autoriza outra identidade nem esconde remoção parcial. As regressões desses cenários, do ciclo ativo → skip declarado → base seguinte com skip → exclusão declarada/reativação, de `ctx.skip()`, status ilegítimos, falha real de coleta (import quebrado/arquivo/config ausente), normalização de caminhos, inventário do candidato e do plano de `test:changed` rodam no projeto `node` em todo PR (`test/ci-regressions.test.ts`) com fixtures temporárias reutilizadas, sem precisar de banco e sem casos permanentemente pulados no projeto.

## Referências

- Mapa de projetos e shards: [test/projects.ts](../test/projects.ts)
- Guarda e regressões: [test/test-projects.test.ts](../test/test-projects.test.ts) e [test/ci-regressions.test.ts](../test/ci-regressions.test.ts)
- Inventário Vitest: [scripts/test-inventory.ts](../scripts/test-inventory.ts) e [scripts/vitest-inventory-worker.ts](../scripts/vitest-inventory-worker.ts)
- Fluxo de desenvolvimento: [desenvolvimento.md](desenvolvimento.md)
- Workflow: [.github/workflows/ci.yml](../.github/workflows/ci.yml)
