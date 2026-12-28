# Índice de contexto

## Catálogo

| Quando consultar | Documento | Conteúdo |
| --- | --- | --- |
| **Geral** | [Constituição](../constitution.md) | Princípios e precedência |
| **Geral** | [Desenvolvimento](desenvolvimento.md) | Processo, qualidade e release |
| **Geral** | [Testes e CI](testes.md) | Projetos, shards, comandos locais e portão da CI |
| Projetar publicações, traduções, agentes ou adapters | [Arquitetura](arquitetura.md) | Domínios e decisões |
| Alterar a fundação ou o leitor | [Spec 001](../specs/001-foundation.md) | Aceite e sequência |
| Alterar o núcleo editorial | [Spec 002](../specs/002-editorial-core.md) | Aprovada (D-003), emendada pela 003 (Q01, Q19): identidade, revisões, propostas, idempotência e aceite |
| Planejar conteúdo, mídia, taxonomia, agendamento ou leitura pública | [Spec 003](../specs/003-editorial-content.md) | Aprovada: endurecimento `0.2.1` (S2-0), S2a `0.3.0`, S2b `0.4.0`, manutenção P20 `0.4.1` e leitor Morpheus `0.4.2` e rotação durável de agendamentos (P20/G17) na `0.5.0` |
| Planejar agentes, skills, execuções, orçamento, aprovação ou agendas de agentes | [Spec 004](../specs/004-agents.md) | Aprovada: S3a implementada na `0.5.0` (catálogo, orçamento, runs, worker, aprovações, retenção; migração `0004`) e S3b na `0.6.0` (agendas e executor sobre o AI SDK, sem migração; emendas E3/E6/E7 e registro da rodada 1); emenda E8 implementada para a `0.8.0` (resultado externo depois de `revoked`, prova por tentativa, migração `0006`) |
| Planejar contribuidores, créditos, comentários ou moderação | [Spec 005](../specs/005-community.md) | Aprovada: S4 implementada na `0.7.0` (contribuidores, créditos, comentários, moderação, eliminação; migração `0005`; Q07 decidida em D-055, emendas E1–E11 e registro) |
| Orientar consumidores | [Manual](../docs/INDEX.md) | Uso e contrato público |
| Conferir compatibilidade | [Histórico](../CHANGELOG.md) | Versões entregues |
| Entender o produto | [README](../README.md) | Escopo atual e início rápido |

Precedência: constituição, instruções gerais, guias e specs aprovadas, README. Diferencie vigente, implementado e planejado. Se houver divergência, preserve o requisito e sinalize a diferença.

## Onde salvar

| Informação | Destino |
| --- | --- |
| Uso, configuração, API, exemplos e migração | `../docs/`, cadastrar no índice público |
| Contratos internos e histórico de decisões | `arquitetura.md`; separar `decisoes/<numero>-<tema>.md` quando necessário |
| Regras, termos e fluxos | `modulos/<tema>.md` ou `dominio/glossario.md` |
| Padrões, testes, dependências e ferramentas | `desenvolvimento.md`, depois guia específico se necessário |
| Serviços, acesso, ambientes, operação e checklists | `integracoes/`, `seguranca/`, `ambientes/`, `operacao/`, `checklists/` por tema |
| Critérios de uma entrega | `../specs/<numero>-<tema>.md` |

## Como documentar

Procure sinônimos e o guia existente antes de criar. Uma fonte por regra, links relativos para evidências estáveis, arquivos em minúsculas sem acentos separados por hífen. Português interno, inglês público. Registre apenas conhecimento confirmado e exemplos fictícios. Atualize índices, âncoras e referências no mesmo diff. Caminhos futuros não são entradas do catálogo.

## Modelo de guia

```md
# Assunto
Consulte quando ...
## Orientação
Condições, limites e exceções.
## Como verificar
Ação e resultado esperado.
## Referências
Links para contratos e testes.
```

## Exemplos

Primeiro guia de um adapter: crie `integracoes/<nome>.md` e cadastre situação, link e escopo. Se o formato de blocos mudar, registre o motivo na decisão e a migração no manual, sem copiar o contrato. Se a implementação voltar a cumprir a regra, acrescente o teste de regressão e explique por que o guia segue válido.
