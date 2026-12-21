# Constituição do Scriptum · 1.0.0

1. **Propósito.** Biblioteca MIT de gestão editorial multilíngue e orquestração de agentes. Separar regras do produto consumidor, ferramentas de autoria e execução assíncrona.
2. **DDD.** Organização, autoria, idioma, revisão e estado editorial são explícitos. A API, o editor, os workers e o MCP aplicam os mesmos casos de uso. Identidade, persistência, modelos e telemetria passam por portas e adapters.
3. **SDD e TDD.** Antes de implementar: especificação, contratos, plano, tarefas e aprovação. Confirmar o teste falhando pelo motivo esperado, implementar o comportamento e refatorar. Regressões começam pelo teste.
4. **Qualidade.** TypeScript estrito, pnpm exclusivo e justificativa para dependências. Controles acessíveis (WCAG 2.2 AA), textos localizáveis e limites de execução e custo. Separar trabalho demorado do ciclo HTTP.
5. **Autorização.** Isolar organizações em cada leitura e efeito. Reavaliar autoria, delegação, idioma, estado e escopos na execução. Aprovação humana para ações sensíveis e confirmação para operações destrutivas. Skills não concedem acesso.
6. **Integridade.** Validar entradas no servidor. Não executar conteúdo como código. Persistir revisões e propostas auditáveis; impedir publicação silenciosa sobre versão concorrente. Sem segredos, dados pessoais ou textos privados em telemetria.
7. **Entrega.** Cada implementação incrementa SemVer com notas, exemplos e testes. 100% do manual de uso deve estar disponível via MCP na mesma versão. Mudanças incompatíveis exigem migração explícita. Versões de agentes e textos são independentes do software.
8. **Governança.** Esta constituição prevalece. Emendas exigem motivação, impacto e aprovação explícita do mantenedor.
