# Desenvolvimento

Leia o contexto, verifique `git status` e preserve alterações locais. Use Node 26 LTS e pnpm exclusivamente. Versão: [manifesto](../package.json). TypeScript estrito, nomes de código e Conventional Commits em inglês, sem `any` ou coerções não justificadas.

## Fluxo

1. Delimite o domínio e defina o vocabulário. Spec numerada → contratos → plano → tarefas → aprovação. Registre dúvidas antes de alterar uma interface.
2. TDD: falha pelo motivo certo → menor implementação → refatoração. Vitest para invariantes e contratos; para UI futura, Testing Library com Happy DOM e fluxos reais com Playwright. Não testar CSS trivial ou cópias de texto.
3. Prepare o [leitor documental](../docs/mcp.md) e rode `pnpm test`. O checkout auxiliar contém o lockfile do SDK e a suíte Vitest compartilhada. A CI fixa a tag do leitor. Ao implementar persistência, teste concorrência e isolamento contra PostgreSQL real, sem simular essas garantias em memória.
4. Documentar uso, exemplo, configuração e impacto na mesma entrega. Registrar componentes e capacidades conforme forem criados. Testar paridade UI/serviços/MCP e ler cada arquivo público pela interface real.
5. Toda implementação exige incremento SemVer e nota em inglês. O bootstrap inicia em `0.1.0`; a automação futura usa Changesets. Em mudanças incompatíveis, incluir migração. Distribuir pelo GitHub em tag `vX.Y.Z` após CI; nunca mover tags publicadas. Não publicar no registro público de pacotes.
