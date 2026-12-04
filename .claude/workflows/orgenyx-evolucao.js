export const meta = {
  name: 'orgenyx-evolucao',
  description: 'Implementa as fases 0-10 da evolução do Orgenyx (segurança, renda, parcelas, cartões, orçamento, metas, planejamento, simulador, Home, IA, validação)',
  phases: [
    { title: 'Fundação', detail: 'Fase 0 (app, web admin, Java) + desenho do modelo de dados' },
    { title: 'Revisão Fase 0', detail: 'revisão adversarial da segurança' },
    { title: 'Fases funcionais', detail: 'implementar + revisar cada fase em sequência' },
    { title: 'Validação', detail: 'Fase 10, docs e script de dados pessoais' },
  ],
}

const APP = 'C:\\Users\\ldsantos\\Documents\\controle-gastos-app'
const WEB = 'C:\\Users\\ldsantos\\Documents\\controle-gastos-web'
const JAVA = 'C:\\Users\\ldsantos\\Documents\\controle-gastos-backend'

const RULES = `
CONTEXTO
- App Orgenyx (finanças pessoais), repo ${APP}, branch atual "feat/planejamento-financeiro" (criada a partir de "newapp"). Já está checada; não troque de branch.
- Stack: Expo 56 / React Native / Expo Router / NativeWind / React Query no cliente; Express + tRPC 11 + Drizzle ORM + PostgreSQL em server/. O backend real é o server/ deste repo (deploy no Render). NÃO use o repo Java.
- Leia docs/FUNCIONALIDADES.md (inventário completo do estado atual, incluindo seção 17 de problemas conhecidos) antes de começar. Se existir docs/PLANO-EVOLUCAO.md, ele é o desenho de dados/arquitetura acordado: siga-o; se precisar divergir, atualize o documento explicando.
- O schema em produção é aplicado por server/db-migrate.ts (SQL idempotente: CREATE TABLE IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, DO..EXCEPTION). Toda mudança de banco: adicionar lá de forma ADITIVA e idempotente + refletir em drizzle/schema.ts. Nunca DROP/renomear colunas existentes nem apagar dados. Backfills devem ser idempotentes e não rodar destrutivamente a cada boot.
- Despesas sem banco/cartão (dinheiro, empréstimo) são caso legítimo: banco é sempre opcional.
- Textos de UI em português com acentuação correta. Manter identidade visual existente. Compatível com Android, iOS e Web (nada de API só-nativa sem fallback web).

REGRAS INVIOLÁVEIS
- NUNCA conecte ao banco de produção: não rode pnpm db:push, scripts/db-push*, nem suba o servidor usando o .env; não leia/imprima valores de .env. Testes de integração usam SOMENTE um Postgres local em Docker: container "orgenyx-test-pg" (postgres:16, porta host 54329, senha "test", db "orgenyx_test"), via variável TEST_DATABASE_URL=postgres://postgres:test@localhost:54329/orgenyx_test. Se o container não existir, crie (docker run -d --name orgenyx-test-pg -e POSTGRES_PASSWORD=test -e POSTGRES_DB=orgenyx_test -p 54329:5432 postgres:16); se existir, docker start.
- Não faça git push, deploy, EAS build/update, nem publique nada.
- Commits: em português, padrão conventional (feat:/fix:/test:/refactor:/docs:), e a mensagem DEVE terminar com a linha:
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Faça git add apenas dos arquivos que você mudou (não use git add -A / git add .). Nunca commite .env, credenciais, credentials.json ou arquivos *.json de service account.
- Antes de commitar rode: pnpm check, pnpm lint, pnpm test (com TEST_DATABASE_URL definido), pnpm build. Se algo falhar por causa sua, corrija. Se uma falha já existia antes da sua mudança, não a esconda: registre em "pendencias".
- Valores monetários: use a utilidade de dinheiro definida no plano (centavos inteiros nos cálculos); nunca float puro para somar dinheiro. Entrada do usuário deve aceitar vírgula ("1.500,50").
- Todas as queries/mutações filtram por ctx.user.id; nenhuma procedure nova pode aceitar userId do cliente.
- Cálculos financeiros ficam no backend (serviço central), determinísticos e testados.
- Não deixe código morto novo; reutilize hooks/componentes/routers existentes em vez de recriar.
`

const RESULT = {
  type: 'object',
  properties: {
    resumo: { type: 'string', description: 'o que foi feito, em português, objetivo' },
    commits: { type: 'array', items: { type: 'string' }, description: 'SHA curto + título de cada commit criado' },
    arquivos: { type: 'array', items: { type: 'string' } },
    migrations: { type: 'array', items: { type: 'string' }, description: 'mudanças de schema (tabela/coluna/índice) adicionadas' },
    testes: { type: 'string', description: 'testes adicionados e resultado de check/lint/test/build' },
    pendencias: { type: 'array', items: { type: 'string' } },
  },
  required: ['resumo', 'commits', 'arquivos', 'migrations', 'testes', 'pendencias'],
}

const review = (fase, impl) => agent(`${RULES}
Você é o REVISOR ADVERSARIAL da ${fase}. Outro agente acabou de implementar e commitar. Relato dele:
${JSON.stringify(impl)}

Tarefa:
1. Inspecione os commits dessa fase (git log / git show) e o código resultante. Procure ativamente: vazamento entre usuários (falta de filtro userId), dupla contagem de valores (despesa + fatura, desconto em folha + salário líquido, transferência como consumo), erros de centavos/arredondamento, competência (mês) errada, falta de idempotência/transação, migrations não idempotentes ou destrutivas, regressões em funcionalidades existentes (ver docs/FUNCIONALIDADES.md), quebra na Web, textos sem acento, código morto, requisitos da fase que ficaram de fora.
2. Corrija os problemas CONFIRMADOS (não especule), adicione testes que os cubram, rode check/lint/test/build e commite ("fix: ..." ).
3. Requisitos grandes demais para corrigir agora: registre em pendencias com detalhe.`, { label: `revisar: ${fase}`, phase: 'Fases funcionais', schema: RESULT })

// ───────── Fundação ─────────
phase('Fundação')
const [p0, web, java, plano] = await parallel([
  () => agent(`${RULES}
FASE 0 — Segurança e consistência (app + server). Implemente TODOS os itens:
- admin.* (getTables, getTableData, executeSQL) passam a usar adminProcedure; system.notifyOwner idem. migration.applyMigrations: remover do cliente (o db-migrate do boot já cobre) e torná-la adminProcedure ou removê-la; ajustar hooks/use-migration.ts para não chamá-la. O painel admin em settings.tsx deve depender de user.role === 'admin' (vindo do servidor), não de e-mail fixo. Observação: há um painel web separado (${WEB}) que chama admin.executeSQL/getTableData com um JWT do OWNER_OPEN_ID — ele precisa continuar funcionando como admin.
- Isolamento por userId em todas as queries/mutações (auditar todos os routers e expense-db.ts); corrigir IDOR em bank.getById; pluggy.syncAndSave não deve importar itemId de outro usuário (no mínimo validar/registrar posse; documente o limite se não for possível).
- Rate limit (em memória, por IP + e-mail) em /api/auth/login, /api/auth/register, /api/auth/forgot-password, /api/auth/reset-password; limite de tentativas por código de reset (invalidar após N erros).
- Código de reset com crypto.randomInt; guardar hash do código, não o código puro, se viável com compatibilidade. mailer: nunca logar o código; sem RESEND_API_KEY retornar falha/registrar só "e-mail não configurado".
- CORS: allowlist por env (CORS_ORIGINS, separado por vírgula) + origens do Expo dev em NODE_ENV=development; credenciais só para origens permitidas. Limite de body razoável (ex.: 10mb, pois a Fase 4 importará PDF).
- Remover logs de requisição verbosos de sdk.ts que exponham dados.
- profile.deleteAccount apaga TODAS as tabelas do usuário (banks, debtors, user_categories, password_reset_tokens por e-mail, e quaisquer novas) dentro de uma transação.
- Saldo bancário: centralize no servidor. Criar/editar/excluir despesa de DÉBITO vinculada a um banco com saldo definido ajusta debitBalance no servidor, na mesma transação, independentemente da tela de origem (Home, FAB, tela do banco). Remover o ajuste duplicado do cliente em app/bank/[id].tsx. Decida e documente a regra (ex.: ajusta quando a despesa de débito é criada; "paid" não altera saldo) e mantenha coerente. bank.transfer e debtor.update em transação com SELECT ... FOR UPDATE ou UPDATE atômico; transfer valida saldo suficiente quando conhecido e from != to.
- Parsing monetário com vírgula: criar utilitário compartilhado (shared/money.ts: parseBRL, formatBRL, toCents, fromCents, splitInstallments com ajuste de arredondamento na última parcela) e usar em settings.tsx (renda/orçamento), uber-earning-modal.tsx, modais de saldo, banks.tsx, debtors.tsx, expense-modal.tsx.
- Idempotência de geração de parcelas: gerar parcelas restantes não pode duplicar mesmo com duplo toque ou requisições concorrentes (dedup no servidor por chave estável; ex.: clientId determinístico "inst:<hash>:<n>" usando o índice único (userId, clientId)). "Mandar para o próximo mês" deve avisar quando já existe.
- Histórico (app/(tabs)/history.tsx + history.getSummaries) deve usar incomeOverride do mês quando existir.
- Anúncio de abertura (hooks/use-app-open-ad.ts) não aparece para Premium; centralizar o estado premium (contexto/provider único ou React Query) para que todas as telas vejam a mesma assinatura.
- Bugs menores do inventário que forem baratos: "Conta removida" antes do fim da exclusão, chave crua de categoria nos modais, ExpenseModal sem await/sem tratamento de erro.
TESTES: configure Vitest com testes de integração contra o Postgres local do Docker (helper que roda ensureSchema de server/db-migrate.ts num banco limpo; testes pulam com aviso claro se TEST_DATABASE_URL não estiver definido). Adicione um script "test:db" no package.json que sobe o container. Cubra: autorização admin (usuário comum recebe FORBIDDEN em admin.*), isolamento (usuário A não lê/edita/exclui dados de B em expense/bank/debtor/category/budget), bank.getById, rate limit, deleteAccount completo, ajuste de saldo, transfer atômico, idempotência de parcelas (inclusive chamadas concorrentes), parseBRL, splitInstallments, history com override. Use createCaller do tRPC com contexto fake de usuário.
Commite em commits lógicos.`, { label: 'Fase 0: app + server', phase: 'Fundação', schema: RESULT }),

  () => agent(`Repo ${WEB} (painel admin Next.js 16 do Orgenyx; leia AGENTS.md: esta versão do Next tem mudanças — consulte node_modules/next/dist/docs/ antes de escrever código). Branch atual "fix/seguranca-admin"; não troque. Não faça push/deploy. Não leia nem imprima .env.local.
Problemas a corrigir:
1. src/lib/auth.ts: a sessão é o cookie literal "authenticated" — forjável. Troque por um token assinado (jose, HS256, segredo ADMIN_SESSION_SECRET via env, expiração 7d) verificado no layout (admin) e em TODAS as rotas /api/*.
2. /api/auth/login: comparação de senha com timingSafeEqual e rate limit simples em memória por IP.
3. Rotas que montam SQL por interpolação (ex.: DELETE FROM expenses WHERE id = \${id} em src/app/api/expenses/route.ts e quaisquer outras): eliminar injeção — validar id como inteiro positivo (zod ou Number.isInteger) e, idealmente, não montar SQL a partir de input; revise todas as rotas em src/app/api.
4. Atualize .env.example com ADMIN_SESSION_SECRET e documente no README que o API_TOKEN precisa ser de um usuário admin (OWNER_OPEN_ID), pois o backend passará a exigir role admin em admin.*.
Rode pnpm lint e pnpm build (se o build exigir env, use valores fictícios só no comando). Commits em português (conventional) terminando com a linha "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"; git add só dos arquivos alterados.`, { label: 'Fase 0: web admin', phase: 'Fundação', schema: RESULT }),

  () => agent(`Repo ${JAVA} (Spring Boot legado, NÃO usado pelo app). Branch "fix/remover-credenciais"; não troque, não faça push. Tarefa mínima: em src/main/resources/application.properties remover usuário/senha/URL do banco de produção e trocar por variáveis de ambiente (\${DB_URL}, \${DB_USERNAME}, \${DB_PASSWORD}) e mudar spring.jpa.hibernate.ddl-auto para "validate" (ou "none") para nunca alterar o schema de produção; spring.jpa.show-sql=false. Adicione um README curto dizendo que o projeto é legado e que a credencial antiga continua no histórico do git e precisa ser rotacionada no Render. Não tente reescrever histórico. Não rode a aplicação (ela conectaria ao banco). Commit em português terminando com "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>".`, { label: 'Fase 0: repo Java', phase: 'Fundação', effort: 'low', schema: RESULT }),

  () => agent(`${RULES}
Você é o ARQUITETO. NÃO altere código e NÃO commite. Sua única saída em disco é o arquivo docs/PLANO-EVOLUCAO.md (outro agente está mexendo no código em paralelo; não toque em mais nada).
Leia o código atual (drizzle/schema.ts, server/db-migrate.ts, server/*-router.ts, server/expense-db.ts, hooks/use-expenses.ts, app/(tabs)/index.tsx, app/bank/[id].tsx, components/expense-modal.tsx, app/(tabs)/settings.tsx, app/(tabs)/categories.tsx, server/assistant-router.ts, server/_core/llm.ts) e escreva o desenho técnico para as fases 1–9 abaixo, para que agentes diferentes implementem cada fase de forma consistente:
- Convenção de dinheiro (centavos inteiros em cálculo; colunas novas numeric(12,2) ou bigint em centavos — decida e justifique, mantendo compatibilidade com colunas numeric(10,2) existentes) e de competência ("YYYY-MM").
- Status de valor: efetivo, confirmado, previsto, estimado — definições exatas.
- Fase 2 Renda: evolução de incomes (salário bruto, benefícios restritos como vale que NÃO entram no saldo bancário, compatibilidade com salary/vale/other atuais) + tabela payroll_deductions (valor, início, término opcional = "término pendente", natureza: consignado/INSS/IR/plano/outro, status) + tabela de receitas (recorrentes, extras, extraordinárias, data prevista e efetiva). Regra: desconto em folha nunca vira despesa se a projeção usa líquido.
- Fase 3 Recorrência/parcelas: colunas novas em expenses (installmentGroupId estável, installmentNumber, installmentTotal, installmentEndMonth, recurrenceId, bankId) + tabela expense_recurrences (regra mensal, início, término opcional, método de pagamento, bankId, categoria, natureza); materialização sob demanda por competência com idempotência via índice único; editar "só esta" vs "esta e futuras"; saldo restante de dívidas e valor liberado após quitação. Compatibilidade com quantity "n/m" existente (backfill/parse).
- Fase 4 Cartões: banks ganha closingDay, dueDay; tabela credit_card_invoices (bankId, competência, status aberta/fechada/paga/parcial, total, pago, paymentBankId, datas); regra de competência da fatura a partir da data da compra e dia de fechamento; estornos/créditos/ajustes (valor negativo ou tipo); pagamento da fatura liquida obrigação e debita conta de pagamento SEM criar despesa duplicada; migração progressiva de expenses.bank (texto) para bankId; importação de PDF (parse em memória no servidor, prévia, confirmação, nada armazenado/logado; escolha de biblioteca compatível com o build esbuild).
- Fase 5 Planejamento: serviço central server/finance/ (funções puras + loaders), router planning, 1–36 meses, regras anti-dupla-contagem (despesa de crédito conta via fatura, não individualmente; orçamento variável conta só o saldo não utilizado), alertas.
- Fase 6 Orçamento: orçamento padrão recorrente + ajuste por mês; orçamento exclusivo de variáveis; fórmulas de limite seguro, diário, semanal.
- Fase 7 Metas: financial_goals, goal_contributions, metas mensais por competência (ex.: goal_monthly_targets), regra de que aporte é transferência (não consumo) e que um mesmo saldo não pode estar em duas metas.
- Fase 8 Simulador: entrada, saída, reutilizando o serviço de projeção sem persistir.
- Fase 9 Assistente: tools estruturadas (function calling OpenAI-compatível via server/_core/llm.ts) que chamam o serviço financeiro; provedor/modelo configurável por env; sem escrita automática.
- Fase 1 Home: quais cards, de quais procedures vêm, distinção saldo real × previsto × limite de cartão.
- Lista de procedures tRPC novas/alteradas por fase, arquivos novos, e plano de testes por fase.
Seja concreto (nomes de tabelas/colunas/tipos/índices, assinaturas de funções), mas conciso. Retorne um resumo curto.`, { label: 'Arquiteto: PLANO-EVOLUCAO.md', phase: 'Fundação' }),
])
log('Fundação concluída')

phase('Revisão Fase 0')
const p0r = await agent(`${RULES}
REVISOR DE SEGURANÇA da Fase 0. Relato do implementador: ${JSON.stringify(p0)}
Verifique item a item a lista da Fase 0 em docs/FUNCIONALIDADES.md seção 17 e o pedido original: admin só com adminProcedure; nenhuma procedure sem filtro userId (audite TODOS os routers, um por um); rate limit funcionando; código de reset seguro e fora de logs; CORS; deleteAccount completo em transação; saldo bancário centralizado e sem ajuste duplicado no cliente; transfer/debtor atômicos; vírgula em todos os campos monetários; idempotência de parcelas sob concorrência; histórico com override; anúncio para Premium. Tente quebrar cada correção com um teste. Corrija o que estiver errado, rode check/lint/test/build, commite. Inclua no final também o commit do arquivo docs/PLANO-EVOLUCAO.md (escrito pelo arquiteto, ainda não commitado) com a mensagem "docs: adicionar plano técnico da evolução".`, { label: 'revisar: Fase 0', phase: 'Revisão Fase 0', schema: RESULT })

// ───────── Fases funcionais (sequenciais: compartilham schema e telas) ─────────
phase('Fases funcionais')
const FASES = [
  { nome: 'Fase 2 — Renda detalhada', spec: `Evoluir incomes e o router income preservando os registros atuais (salary/vale/other continuam válidos). Suporte: salário bruto, descontos em folha (tabela payroll_deductions: valor, início, término opcional, natureza, status), salário líquido calculado, consignados (sem data final = ativos nas projeções com indicação "término pendente"), benefícios restritos (vale-alimentação: não somam ao saldo bancário), receitas extras, recorrentes e extraordinárias, datas previstas e efetivas de recebimento (marcar como recebida). Não contabilizar desconto em folha como despesa quando a projeção usa o líquido. UI: evoluir a seção "Renda mensal" de app/(tabs)/settings.tsx (ou uma tela app/income.tsx ligada a ela) e o passo de renda do onboarding, mantendo o visual. Testes do cálculo de líquido, consignado sem término, receita prevista x recebida, isolamento.` },
  { nome: 'Fase 3 — Despesas recorrentes e parceladas', spec: `Reutilizar expenses, components/expense-modal.tsx e o router expense. Identificador estável de parcelamento, número da parcela, total e mês de término; backfill/parse das despesas antigas com quantity "n/m" de forma idempotente. Geração de parcelas idempotente mesmo com requisições concorrentes (índice único + ON CONFLICT). Valores em centavos com ajuste de arredondamento na última parcela (permitir informar valor total OU valor da parcela). Despesas recorrentes mensais (início, término opcional, método de pagamento, banco/cartão opcional) via regra de recorrência materializada por competência sob demanda (ao consultar o mês), nunca infinita fisicamente. Editar "só esta ocorrência" ou "esta e futuras" (no modal). Calcular saldo restante das dívidas/parcelamentos e valor mensal liberado após a quitação (procedure + exibição onde fizer sentido). Manter "Mandar para o próximo mês" e "Gerar todas as próximas parcelas" funcionando sobre o novo modelo. Testes: idempotência concorrente, arredondamento (ex.: 449,90 em 4x = 112,47/112,47/112,48/112,48 ou regra documentada, somando exatamente 449,90), recorrência com e sem término, edição de futuras.` },
  { nome: 'Fase 4 — Cartões de crédito', spec: `Evoluir app/bank/[id].tsx e o router bank. Dia de fechamento e vencimento; faturas por cartão e competência (aberta, fechada, paga, parcial) com competência calculada pela data da compra e dia de fechamento; compras à vista, parcelamentos e recorrências vinculados ao cartão; estornos, créditos e ajustes; previsão das próximas faturas. Pagamento da fatura (total ou parcial) liquida a obrigação e debita a conta de pagamento escolhida, em transação, SEM duplicar as despesas individuais. Migrar progressivamente expenses.bank (texto) para bankId, preservando registros antigos (backfill idempotente por nome + userId; novas gravações preenchem os dois). Importação de fatura PDF: upload pelo app (expo-document-picker; na web input file), parse em memória no servidor, prévia com lançamentos e diferença entre total importado e lançamentos existentes, confirmação antes de gravar, dedup; não armazenar PDF nem logar conteúdo. Testes: competência da fatura em torno do dia de fechamento, pagamento parcial, estorno, pagamento sem dupla contagem, dedup da importação.` },
  { nome: 'Fase 6 — Orçamento inteligente', spec: `Reutilizar budgets, category_budgets e app/(tabs)/categories.tsx. Orçamento padrão recorrente (vale para todos os meses) + ajuste específico por mês; orçamento exclusivo para despesas variáveis separado dos compromissos fixos. Calcular no backend: limite planejado, utilizado, restante, limite seguro de consumo (considerando dinheiro disponível, obrigações pendentes, receitas confirmadas, reservas planejadas/metas e margem de segurança configurável), limite diário e semanal sugerido. Ajustar Configurações e Categorias para editar padrão vs mês. Testes das fórmulas.` },
  { nome: 'Fase 7 — Metas financeiras', spec: `Criar app/goals.tsx e tabelas financial_goals e goal_contributions (+ metas mensais por competência). Campos: nome, ícone, valor desejado, data limite, valor inicial, aporte planejado, aportes efetivos, status. Metas de carro, viagem, reserva de emergência, outros. Calcular progresso real e projeção de conclusão separadamente. Aportes/transferências para metas não são despesas de consumo. Impedir que o mesmo saldo seja contado em várias metas (alocação exclusiva com validação no servidor). Router goals, testes.` },
  { nome: 'Fase 5 — Planejamento financeiro', spec: `Criar app/planning.tsx, router planning e o serviço central de cálculo (server/finance/) que as fases anteriores já começaram — consolide, não duplique. Projeção de 1 a 36 meses considerando receitas recorrentes, descontos em folha, despesas fixas, parcelas, faturas futuras, orçamento variável (só a parte não utilizada), receitas extraordinárias e aportes em metas. Diferenciar efetivo/confirmado/previsto/estimado. Exibir saldo mensal, acumulado, meses deficitários e evolução das dívidas (gráfico simples com react-native-svg, funcionando na Web). Nunca contar a despesa individual de cartão e sua fatura ao mesmo tempo. Alertas de déficit, excesso de gastos e encerramento de dívidas. Testes com cenário completo (incluindo saldo negativo projetado e fim de empréstimo).` },
  { nome: 'Fase 8 — Simulador "Posso comprar?"', spec: `Funcionalidade "Posso comprar?": valor, parcelas, cartão (opcional), juros (opcional), primeira competência. Simular no backend, reutilizando o serviço de projeção sem persistir, o impacto em todos os meses afetados (faturas, orçamento, metas). Alertas de déficit, margem insuficiente e atraso de metas. Botão de confirmar que só então cria a compra (parcelada idempotente). Tela/modal acessível pela Home e pelo Planejamento. Testes.` },
  { nome: 'Fase 1 — Home', spec: `Editar app/(tabs)/index.tsx mantendo identidade visual e TODAS as funcionalidades existentes (ver docs/FUNCIONALIDADES.md seção 4). Adicionar: seletor de competência; renda bruta e líquida; receitas previstas e recebidas; despesas totais, pagas e pendentes; saldo financeiro previsto do mês; saldo real das contas; despesas do mês atual e do próximo mês; marcar despesas como pagas direto na Home; card de orçamento variável (gasto e restante); limite seguro para novas compras; resumo das próximas faturas; próximas parcelas a terminar; atalhos para Planejamento, Metas e "Posso comprar?". Rotular claramente e nunca misturar saldo bancário real, saldo previsto do mês e limite de cartão. Preferir uma procedure agregadora (ex.: planning.homeSummary) para não multiplicar requisições. Se o arquivo ficar grande demais, extraia componentes em components/home/.` },
  { nome: 'Fase 9 — Assistente financeiro IA', spec: `Ativar app/(tabs)/assistant.tsx (hoje placeholder "Em breve") como chat, reutilizando assistant.chat. O servidor expõe ao LLM ferramentas estruturadas (function calling compatível com OpenAI via server/_core/llm.ts) que consultam SOMENTE dados do ctx.user: resumo mensal, próximas faturas, despesas por categoria, orçamento disponível, parcelas a terminar, projeções, metas e simulação de compra — todas chamando o serviço financeiro determinístico. Prompt de sistema proíbe inventar valores; respostas em português. Nenhuma ação de escrita automática: se o usuário pedir para lançar algo, a resposta propõe e o app mostra um botão de confirmação que chama a procedure normal. Provedor/modelo/chave por env (documentar em README/.env.example); se não configurado, a tela mostra mensagem clara. Limite de mensagens por usuário/minuto. Testes das tools (isolamento e valores) com LLM mockado.` },
]

const fasesResultado = []
for (const f of FASES) {
  const impl = await agent(`${RULES}
IMPLEMENTE a ${f.nome}.
${f.spec}
Siga docs/PLANO-EVOLUCAO.md. Reutilize o que as fases anteriores criaram (veja git log). Commits lógicos; testes obrigatórios.`, { label: `implementar: ${f.nome}`, phase: 'Fases funcionais', schema: RESULT })
  const rev = await review(f.nome, impl)
  fasesResultado.push({ fase: f.nome, impl, rev })
  log(`${f.nome} concluída`)
}

// ───────── Validação ─────────
phase('Validação')
const [val, seed] = await parallel([
  () => agent(`${RULES}
FASE 10 — Validação final.
1. Rode do zero contra um banco local limpo: ensureSchema duas vezes seguidas (idempotência) e também sobre um banco com o schema ANTIGO (checkout de drizzle/schema/db-migrate da branch newapp num banco separado, insira dados no formato antigo — despesas com quantity "n/m", bank texto, incomes antigos — e depois aplique o db-migrate novo): confirme que os dados antigos são preservados e os backfills funcionam.
2. Rode pnpm check, pnpm lint, pnpm test, pnpm build e "npx expo export --platform web" (valida o bundle Web). Corrija falhas.
3. Garanta testes cobrindo: parcelas sem duplicação, competência das faturas, receitas previstas e efetivas, recorrências, descontos em folha, pagamento de fatura sem dupla contagem, projeção negativa, encerramento de empréstimos, metas e transferências, isolamento por usuário. Adicione os que faltarem.
4. Android/iOS não podem ser executados aqui: faça uma revisão estática de APIs só-web/só-nativas nas telas novas e liste o roteiro de teste manual.
5. Atualize docs/FUNCIONALIDADES.md (estado novo, removendo da seção 17 o que foi resolvido) e README.md (rotas, tabelas, envs novos). Escreva docs/RELATORIO-EVOLUCAO.md com: diagnóstico inicial, alterações por fase, arquivos modificados, migrations, testes, pendências e roteiro de teste manual.
Commite tudo.`, { label: 'Fase 10: validação + docs', phase: 'Validação', schema: RESULT }),
  () => agent(`${RULES}
Crie scripts/seed-dados-pessoais.ts (rodável com "npx tsx scripts/seed-dados-pessoais.ts") que cadastra, via API tRPC HTTP (não acesso direto ao banco), os dados financeiros abaixo na conta do usuário dono do token. Parâmetros: --api <url> (padrão EXPO_PUBLIC_API_BASE_URL), --token <jwt> (ou env ORGENYX_TOKEN), --mes-inicial 2026-12, e --execute. SEM --execute é dry-run: só imprime tabela do que seria criado, sem nenhuma chamada de escrita (pode fazer leituras para detectar o que já existe). Antes de criar, consultar o que já existe e pular duplicados (mesmo nome/competência/parcela). Não imprimir o token. NÃO execute o script com --execute; rode apenas a checagem de tipos/compilação (pode rodar dry-run contra nada? não — apenas garanta que compila e que a lógica de montagem é testada por um teste unitário puro da função que monta o plano).
Use as procedures da versão NOVA do app (renda detalhada, recorrências, parcelamentos, cartão, orçamento variável) — leia os routers atuais do branch. Dados:
- Salário líquido R$ 2.695,73 (cadastrar como salário líquido/renda principal recorrente).
- Receita adicional estimada do vale R$ 991,00: benefício de uso restrito, status ESTIMADO (não somar ao saldo bancário).
- Orçamento EXCLUSIVO de despesas variáveis R$ 600,00 (não usar como limite total de despesas).
- Cartão BB: cartão de crédito com limite R$ 2.776,00 (criar se não existir; dias de fechamento/vencimento desconhecidos — deixar vazios e avisar).
- Despesas fixas recorrentes mensais (natureza fixa, início no mês inicial, sem término): Faculdade R$ 417,30; Academia R$ 125,00; Vivo R$ 70,00; Luz R$ 200,00; "Outra despesa" R$ 183,00.
- Parcelamentos (parcela de dezembro/2026 → término): PS5 3/6 R$ 490,00 até 2027-03; GTA 6 1/4 R$ 112,48 até 2027-03 com total EXATO R$ 449,90 (deixe o ajuste de centavos coerente com a regra de arredondamento do app e mostre no dry-run a distribuição das 4 parcelas); Guarda-roupa 4/6 R$ 200,66 até 2027-02; Empréstimo 1/2 R$ 550,00 até 2027-01; Faculdade parcelada 1/2 R$ 220,60 até 2027-01; Amazon 3/4 R$ 160,77 até 2027-01. ATENÇÃO, inconsistências que o dry-run deve destacar: "PS5 3/6" em dez/26 terminaria em mar/27 (ok: 3,4,5,6 = dez..mar); "GTA 6 1/4" em dez/26 terminaria em mar/27 (ok); "Guarda-roupa 4/6" dez→fev (ok); "Empréstimo 1/2" dez→jan (ok); numerações do PS5 e do Empréstimo foram INFERIDAS e precisam de confirmação — imprima aviso. Não vincule parcelamentos ao cartão BB a menos que flag --cartao-bb seja passada (não sabemos quais são do cartão).
Adicione docs/SEED-DADOS-PESSOAIS.md explicando como obter o token, rodar o dry-run, conferir e executar. Commite.`, { label: 'Script de dados pessoais', phase: 'Validação', schema: RESULT }),
])

return { fundacao: { p0, web, java, plano, p0r }, fases: fasesResultado, validacao: val, seed }
