# 001 — Fundação do Scriptum

**Escopo aprovado:** documentação, contrato de integração, leitor MCP local e primeira skill. O CMS e o executor de agentes dependem das próximas specs.

## Objetivo e contratos

Permitir que terceiros consultem [o manual](../docs/INDEX.md) em um checkout isolado. Contratos: [operações editoriais](../docs/editorial.md), [agentes](../docs/agents.md) e [MCP](../docs/mcp.md). O leitor só depende dos documentos desta versão e do cliente stdio.

## Plano e tarefas

1. Cadastrar os guias e formalizar os limites entre edição, automação e publicação.
2. Testar descoberta, leitura integral, pesquisa e rejeição de IDs desconhecidos.
3. Integrar o leitor reutilizável sem incorporar código de outro produto, validar e publicar a primeira tag.

## Aceite

- [x] Cada arquivo de `docs/` é encontrável e devolvido sem perdas por ferramenta e recurso.
- [x] O cliente encontra o fluxo de tradução e a skill sem acesso a `aicontext/` ou ao banco.
- [x] Versão, catálogo e links são verificados em CI. A documentação separa o que roda do que está projetado.

## Próxima fatia

Com Vitest e PostgreSQL real, especificar primeiro duas solicitações simultâneas equivalentes via UI e MCP, mudança do original durante a tradução e revogação de acesso antes da publicação. Esperar uma única proposta persistida, marcada como desatualizada, sem sobrescrever o publicado. Testar reentrega do worker e regeneração intencional separadamente.
