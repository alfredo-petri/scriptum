# Desenvolvimento

Leia o contexto, verifique `git status` e preserve alterações locais. Use Node 26 LTS e pnpm exclusivamente. Versão: [manifesto](../package.json). TypeScript estrito, nomes de código e Conventional Commits em inglês, sem `any` ou coerções não justificadas.

## Fluxo

1. Delimite o domínio e defina o vocabulário. Spec numerada → contratos → plano → tarefas → aprovação. Registre dúvidas antes de alterar uma interface.
2. TDD: falha pelo motivo certo → menor implementação → refatoração. Vitest para invariantes e contratos; para UI futura, Testing Library com Happy DOM e fluxos reais com Playwright. Não testar CSS trivial ou cópias de texto.
3. Biblioteca: `pnpm type-check`, `pnpm build` e `pnpm test` (Vitest contra PostgreSQL real; concorrência e isolamento nunca simulados em memória). Sem `SCRIPTUM_TEST_ADMIN_URL`, a suíte sobe `postgres:18-alpine` via `docker --context rootless` (sobrescreva com `SCRIPTUM_DOCKER_CONTEXT` e `SCRIPTUM_TEST_POSTGRES_IMAGE`) em porta efêmera de loopback, cria um banco exclusivo por arquivo e remove o contêiner ao final. Manual: prepare o [leitor documental](../docs/mcp.md) e rode `pnpm test:docs`, apontando `MORPHIC_DIR` para um checkout isolado da tag do leitor (padrão `../morphic`). A CI roda os dois em jobs separados, PostgreSQL 16 e 18 no da biblioteca.
4. Documentar uso, exemplo, configuração e impacto na mesma entrega. Registrar componentes e capacidades conforme forem criados. Testar paridade UI/serviços/MCP e ler cada arquivo público pela interface real.
5. Toda implementação exige incremento SemVer e nota em inglês, via Changesets (`pnpm exec changeset` para a nota; `pnpm exec changeset version` aplica versão e histórico, inclusive no pacote privado). Após mudar `src/`, rode `pnpm build` e versione `dist/`; a CI roda `pnpm check:dist`. `pnpm check:consumer` instala a tag candidata num projeto limpo e executa o exemplo do quickstart contra banco vazio. Em mudanças incompatíveis, incluir migração. Distribuir pelo GitHub em tag `vX.Y.Z` após CI; nunca mover tags publicadas. Não publicar no registro público de pacotes.
