# Orgenyx: relatório da evolução (fases 0 a 10)

> Branch `feat/planejamento-financeiro` (criada a partir de `newapp`), 02/12/2026. Nada foi enviado (`git push`), publicado nem implantado.
> Desenho técnico e registro de decisões: `docs/PLANO-EVOLUCAO.md`. Estado atual do app: `docs/FUNCIONALIDADES.md`.

## Sumário

1. [Diagnóstico inicial](#1-diagnóstico-inicial)
2. [Alterações por fase](#2-alterações-por-fase)
3. [Arquivos modificados](#3-arquivos-modificados)
4. [Migrations (schema)](#4-migrations-schema)
5. [Testes](#5-testes)
6. [Validação final (Fase 10)](#6-validação-final-fase-10)
7. [Pendências](#7-pendências)
8. [Roteiro de teste manual](#8-roteiro-de-teste-manual)

---

## 1. Diagnóstico inicial

Levantamento da branch `newapp` (app v2.1.2), antes de qualquer mudança.

**Produto.** O app registrava despesas mês a mês, com saldo de contas e limite de cartões manuais, renda simples (salário + vale + outros), orçamento só do mês corrente, devedores, histórico e módulo Uber. Não havia: parcelas com vínculo entre si, despesas recorrentes, fatura de cartão por fechamento/vencimento, descontos em folha, receitas previstas, metas, projeção de saldo, simulação de compra. A aba Assistente mostrava "Em breve".

**Segurança (prioridade alta).**
1. `admin.*` (inclusive `executeSQL`) aceitava qualquer usuário logado.
2. `migration.applyMigrations` permitia DDL a qualquer usuário.
3. `bank.getById` sem filtro de usuário (IDOR).
4. Reset de senha sem limite de tentativas, código com `Math.random`; login e cadastro sem rate limit.
5. CORS aceitava qualquer origem com credenciais.
6. Sem `RESEND_API_KEY`, o código de reset ia para o log.
7. Painel web admin com sessão forjável (cookie fixo) e credenciais versionadas no repositório Java.

**Dados e consistência.** Saldo ajustado só na tela do banco; "Gerar parcelas" duplicava com dois toques; "Mandar para o próximo mês" avisava sucesso mesmo sem criar; excluir a conta não apagava bancos, devedores e categorias; transferência e devedores sem transação; histórico ignorava a renda específica do mês; valores com vírgula viravam inteiros (`parseFloat("1500,50") = 1500`); somas em float.

**Schema.** Sem chaves estrangeiras; despesa ligada ao banco pelo nome. O `server/db-migrate.ts` antigo **falhava num banco vazio** (o `UPDATE banks ... e.bank` rodava antes de criar a coluna `expenses.bank`) e remarcava `isCredit` a cada boot, desfazendo a escolha do usuário.

**Testes.** Um teste efetivo (login). Nenhum teste de regra de negócio nem de banco.

---

## 2. Alterações por fase

As fases foram executadas na ordem 0 → 2 → 3 → 4 → 6 → 7 → 5 → 8 → 1 → 9 → 10 (dependências na seção 10 do plano). Cada fase teve uma etapa de implementação e outra de revisão adversarial; os commits `fix:` no fim de cada fase são as correções da revisão.

### Fase 0: segurança e fundação
- `shared/money.ts` (centavos inteiros, `parseBRL` com vírgula e milhar, `splitInstallments`) e `shared/competence.ts`.
- `admin.*` com `adminProcedure`; `migration.applyMigrations` removido; `bank.getById` filtrado; dono promovido a admin pelo `OWNER_OPEN_ID`.
- Rate limit (login, cadastro, esqueci/reset por e-mail e IP), código de reset com `crypto.randomInt`, guardado como HMAC e invalidado após N erros; CORS por `CORS_ORIGINS`; código nunca no log; CSRF bloqueado no tRPC (só JSON).
- Saldo bancário centralizado no servidor (`server/bank-balance.ts`, `expenses.balanceApplied`); parcelas idempotentes; `bank.transfer`/`debtor.update` em transação; exclusão de conta completa; histórico com a renda do mês.
- App: vírgula decimal em todos os formulários, Premium centralizado (anúncio de abertura respeita), erros visíveis.
- Backfills com `runOnce` (`app_migrations`); SSL condicional; testes de integração com Postgres local.
- Commits: `781ae5e`, `a27a1e6`, `e48ec4a`, `945fc7f`, `b181f89`, `ebf2eff`. Fora deste repositório: painel web (`fix/seguranca-admin`: `477ec5d`, `9027fae`, `d8c557b`) e repositório Java (`fix/remover-credenciais`: `376a9de`).
- Plano técnico: `277ae81`.

### Fase 2: renda
- Salário bruto ou líquido, descontos em folha (nunca viram despesa), receitas recorrentes/extras com recebimento por competência e estorno na conta certa. Tela `app/income.tsx`.
- Commits: `a18ed02`, `d7cac2f`, `411b236`, `ee29dc7`.

### Fase 3: parcelas e recorrências
- Grupo estável de parcelas (com backfill das parcelas antigas `n/m`, sem apagar duplicatas), recorrências sob demanda, editar/excluir com escopo, dívidas com valor liberado. Modal com Única/Parcelada/Recorrente e tela `app/debts.tsx`.
- Commits: `8b800ce`, `19d4a25`, `132c4e9`, `e3054c9`.

### Fase 4: cartões e faturas
- Competência da fatura pelo fechamento/vencimento, pagamento total/parcial sem criar despesa, estornos, limite disponível com parcelas futuras, importação de PDF (Nubank e genérico) com prévia e deduplicação.
- Commits: `6b3909b`, `6f7b335`, `1d8cf5e`, `85833f7`, `b7925ca`.

### Fase 6: orçamento
- Orçamento padrão (todo mês) + ajuste do mês, margem de segurança, limite seguro por dia/semana; backfill do último orçamento como padrão.
- Commits: `415ac2d`, `08760d1`, `aa0fe39`, `6ccd299`, `9011537`, `8b85980`.

### Fase 7: metas
- Metas com aportes, resgates, meta mensal, previsão e reserva exclusiva de saldo (com trava por usuário). Tela `app/goals.tsx`.
- Commits: `4ad3ced`, `a5dfd8a`, `2ff8658`, `2565032`, `fe4253d`, `e10cf15`.

### Fase 5: planejamento
- Serviço central (`server/planning-db.ts` + `server/finance/projection.ts`/`alerts.ts`): projeção de até 36 meses, regras para não contar duas vezes, alertas, dívidas. Tela `app/planning.tsx` com gráficos em react-native-svg.
- Commits: `d1e4d97`, `a9294d2`, `6858292`, `e89a91c`, `ea8d5b5`, `60a884c`, `03831a1`.

### Fase 8: simulador
- "Posso comprar?": projeção com e sem a compra sem gravar, juros pela tabela Price, veredito, alertas novos e confirmação idempotente. Tela `app/simulator.tsx`.
- Commits: `9bf6da4`, `38f8e0b`, `52037ee`, `bc49c05`, `3f59291`.

### Fase 1: Home
- `planning.getMonthSummary` (uma chamada para a Home inteira), seletor de competência, saldo real × previsto, orçamento, alertas, "A pagar", faturas e parcelas terminando.
- Commits: `0b0cf47`, `9f0e533`, `685486a`, `bc080e9`.

### Fase 9: assistente
- Chat com ferramentas somente leitura no servidor, sugestão de lançamento confirmada pelo usuário, provedor por variáveis de ambiente, rate limit. Tela do chat.
- Commits: `7813c9c`, `bce9e14`, `4497e90`, `a98702e`.

### Script de dados pessoais
- `scripts/seed-dados-pessoais.ts` (dry-run por padrão) e `docs/SEED-DADOS-PESSOAIS.md`. Commit: `dfea779`.

### Fase 10: validação final
- Teste de atualização de um banco no formato antigo, conferência Drizzle × banco, verificação de que nenhuma procedure aceita `userId`, pagamento de fatura na projeção (`de3b80f`).
- Alertas e confirmações na web (`lib/alert.ts` + `lib/alert.web.ts`): o `Alert.alert` do react-native-web não faz nada, então sair da conta, excluir conta/devedor/categoria/banco e os avisos de valor inválido não funcionavam na web (`8b0d67c`).
- Correção de 3 erros de tipo antigos (`28253d1`).
- Documentação: este relatório, `docs/FUNCIONALIDADES.md` e `README.md`.

---

## 3. Arquivos modificados

`git diff --stat newapp` (fim da Fase 10): cerca de 170 arquivos, +25 mil linhas.

| Área | Arquivos novos | Arquivos alterados |
|---|---|---|
| Compartilhado | `shared/money.ts`, `shared/competence.ts` | `shared/expense-utils.ts`, `types/expense.ts` |
| Serviço financeiro (puro) | `server/finance/{alerts,budget,card,goals,income,installments,loader,materialize,ownership,projection,scenario,status,summary,types}.ts`, `server/finance/pdf-import/{index,types}.ts`, `server/finance/pdf-import/parsers/{nubank,generic}.ts` | — |
| Servidor (acesso a dados e routers) | `server/{bank-balance,budget-db,card-db,card-import,card-router,expense-rows,goal-db,goal-router,planning-db,planning-router,recurrence-db,recurrence-router,simulation-router}.ts`, `server/assistant/{chat,tools}.ts`, `server/_core/{cors,rate-limit}.ts` | `server/{db,db-migrate,routers,expense-db,expense-router,bank-router,budget-router,income-router,category-router,debtor-router,history-router,profile-router,admin-router,migration-router,assistant-router,uber-earnings-router,pluggy,pluggy-router}.ts`, `server/_core/{env,index,llm,local-auth,mailer,oauth,sdk}.ts`, `drizzle/schema.ts` |
| Telas | `app/{income,debts,planning,goals,simulator}.tsx` | `app/(tabs)/{index,assistant,banks,categories,debtors,history,settings}.tsx`, `app/bank/[id].tsx`, `app/{_layout,bank-select,onboarding}.tsx` |
| Componentes | `components/card-invoice.tsx`, `components/projection-chart.tsx`, `components/home/{home-card,month-selector,month-cards,commitments,pending-expenses}.tsx`, `components/ui/{section,sheet-form}.tsx` | `components/{expense-modal,transfer-modal,uber-earning-modal,category-edit-modal}.tsx`, `components/ui/icon-symbol.tsx` |
| Hooks e lib | `hooks/use-{assistant,budget,cards,goals,income,planning,simulation}.ts`, `lib/{alert,alert.web,budget-form,expense-feedback,pdf-file,pick-pdf,pick-pdf.web}.ts` | `hooks/use-{expenses,auth,migration,purchases,app-open-ad,uber-earnings}.ts`, `lib/_core/{api,auth}.ts` |
| Testes | `vitest.config.ts`, `tests/setup.ts`, `tests/helpers/*`, `tests/fixtures/legacy-schema.sql`, `tests/finance/*`, `tests/shared/*`, `tests/assistant/*`, `tests/integration/*`, `tests/security/*`, `tests/scripts/*` | `tests/auth.*.test.ts`, `tests/mailer.test.ts` |
| Scripts e config | `scripts/test-db.mjs`, `scripts/seed-dados-pessoais*.ts`, `.env.example` | `package.json`, `pnpm-lock.yaml`, `render.yaml` |
| Documentação | `docs/PLANO-EVOLUCAO.md`, `docs/SEED-DADOS-PESSOAIS.md`, `docs/RELATORIO-EVOLUCAO.md` | `README.md`, `docs/FUNCIONALIDADES.md` |

Dependências novas: `unpdf` (leitura de PDF no servidor), `expo-document-picker` e `expo-file-system` (seleção e leitura do PDF no celular). Os gráficos usam o `react-native-svg` que já estava no projeto.

---

## 4. Migrations (schema)

Todas em `server/db-migrate.ts` (`ensureSchema`, roda no boot), **aditivas e idempotentes**, refletidas em `drizzle/schema.ts`. Nenhum `DROP`, nenhuma coluna renomeada, nenhum dado apagado.

| Fase | Tabelas novas | Colunas/índices novos | Backfill (`runOnce`) |
|---|---|---|---|
| 0 | `app_migrations` | `expenses.balanceApplied`; `password_reset_tokens.codeHash`, `attempts` (`code` deixa de ser obrigatório); `budgets.incomeOverride` e `uber_earnings.entryType` garantidos (antes vinham de `applyMigrations`) | `2026-12-banks-iscredit-backfill` (antes rodava a cada boot) |
| 2 | `payroll_deductions`, `revenues`, `revenue_receipts` | `incomes.grossSalary`, `salaryMode`, `netReferenceMonth`, `salaryDay`, `salaryBankId`, `benefitDay`; `revenues.appliedBankId`, `revenue_receipts.appliedBankId` | `2026-12-incomes-netref` |
| 3 | `expense_recurrences`, `expense_recurrence_skips` | `expenses.bankId`, `installmentGroupId`, `installmentNumber`, `installmentTotal`, `installmentEndMonth`, `recurrenceId`, `paidWithBenefit`, `invoiceMonth`; índices únicos parciais de parcela e de ocorrência | `2026-12-expenses-bankid`, `2026-12-expenses-installments` |
| 4 | `credit_card_invoices`, `credit_card_payments`, `card_credits` | `banks.closingDay`, `dueDay`, `balanceUpdatedAt`; valor `import` em `expense_source`; `credit_card_payments.balanceApplied`; `card_credits.clientId` | `2026-12-expenses-bankid-relink` |
| 6 | `budget_defaults`, `category_budget_defaults` | `budgets.variableBudget` | `2026-12-budget-defaults` |
| 7 | `financial_goals`, `goal_contributions`, `goal_monthly_targets` | `financial_goals.kind`, `icon`, `initialAmount`, `plannedMonthly` | — |
| 1, 5, 8, 9, 10 | — | — | — |

---

## 5. Testes

`pnpm test` com `TEST_DATABASE_URL` (Postgres 16 local no Docker, container `orgenyx-test-pg`): **430 testes passando em 37 arquivos** (1 arquivo pulado: `tests/auth.logout.test.ts`, já desativado antes). Sem `TEST_DATABASE_URL`, as suítes de integração são puladas.

| Tema pedido | Onde está coberto |
|---|---|
| Parcelas sem duplicação | `integration/installments`, `integration/recurrence-installments` (toque duplo, concorrência, app antigo, `bulkCreate`), `integration/legacy-upgrade` (backfill com duplicatas), `finance/installments` |
| Competência das faturas | `finance/card` (antes/no/depois do fechamento, `dueDay < closingDay`, fevereiro, virada de ano), `integration/cards` |
| Receitas previstas e efetivas | `finance/income`, `integration/income` (recebida soma ao saldo, desfazer estorna, concorrência) |
| Recorrências | `integration/recurrence-installments` (materialização única em paralelo, escopo, término), `finance/installments` |
| Descontos em folha | `finance/income` (`netSalaryFor`, término libera valor), `integration/income`, R4 em `finance/projection` |
| Pagamento de fatura sem dupla contagem | `integration/cards` (sem despesa nova, `clientRequestId`, paralelo), R1 em `finance/projection`, `integration/planning` (**novo**: saldo cai uma vez e a fatura sai da projeção e da Home) |
| Projeção negativa | `finance/projection` (cenário completo), `integration/planning` (alerta e resumo) |
| Encerramento de empréstimos | `finance/projection` (valor liberado, `debt_ending`), `integration/planning`, `integration/installments` (planning.getDebts) |
| Metas e transferências | `finance/goals`, `integration/goals` (aporte de outra conta em transação, desfazer), `integration/bank-balance` (`bank.transfer` concorrente, sem deadlock) |
| Isolamento por usuário | `integration/isolation`, testes de isolamento em cada router novo, `integration/assistant` (userId do modelo ignorado), `security/procedure-inputs` (**novo**: nenhuma procedure aceita `userId`/`ownerId`) |
| Schema e migração | `integration/db-migrate` (idempotência; **novo**: toda coluna do Drizzle existe no banco), `integration/legacy-upgrade` (**novo**, ver 6.1) |

---

## 6. Validação final (Fase 10)

### 6.1 Banco limpo e banco no formato antigo

- **Banco limpo:** `setupTestDb` aplica `ensureSchema` duas vezes seguidas antes de cada arquivo de integração; `legacy-upgrade` também cria um banco vazio separado (`orgenyx_fresh`) e aplica duas vezes.
- **Banco antigo:** o schema da branch `newapp` foi reconstruído em `tests/fixtures/legacy-schema.sql` e conferido contra o `db-migrate.ts` antigo rodado de verdade (checkout de `newapp` num worktree temporário, `pg_dump -s` dos dois bancos: idênticos). O teste `tests/integration/legacy-upgrade.int.test.ts`, num banco local separado (`orgenyx_legacy`):
  - grava dados no formato antigo: dois usuários, despesas com `quantity` `"3/10"`, `"4/10"` repetida (toque duplo), `"2/12"` sem conta, `"2"`, `"5/3"`; `bank` em texto (inclusive um banco nunca cadastrado); renda antiga (salário, vale, outros); orçamentos e categorias de dois meses; devedor, Uber, categoria e token de reset;
  - aplica o `ensureSchema` novo duas vezes;
  - confirma: todas as linhas e colunas antigas iguais; backfills registrados uma vez; `isCredit` marcado para quem teve crédito; `bankId` ligado pelo nome do próprio usuário (sem conta continua sem conta); parcelas agrupadas com término certo, duplicata e textos inválidos sem grupo, índice único válido; renda no modo líquido com mês de referência; último orçamento virou padrão; um boot seguinte não altera nada (nem desfaz ajustes do usuário); o schema migrado é **igual** ao de um banco criado do zero (colunas, tipos, nulos, padrões, índices e enums); as procedures novas leem os dados antigos (despesas, orçamento, renda, projeção, dívidas) e o outro usuário continua isolado.

### 6.2 Comandos

| Comando | Resultado |
|---|---|
| `pnpm test` (com `TEST_DATABASE_URL`) | 430 passando, 0 falhas |
| `pnpm build` | OK (`dist/index.mjs`) |
| `npx expo export --platform web` | OK: bundle web e 31 rotas estáticas (exportado para uma pasta temporária, para não sobrescrever o `dist/` do servidor) |
| `npx expo export --platform android --platform ios` | OK: bundles nativos gerados (validação estática; não executa em aparelho) |
| `pnpm check` | 7 erros de tipo, **todos anteriores à evolução** (na `newapp` eram 13; 3 foram corrigidos na Fase 10). Ver pendências |
| `pnpm lint` | 12 erros, **todos anteriores** (na `newapp` eram 13), das regras do React Compiler em telas antigas. Ver pendências |

### 6.3 Revisão estática de APIs só-web e só-nativas

| Ponto | Situação |
|---|---|
| `Alert.alert` (não faz nada no react-native-web) | **Corrigido:** `lib/alert.ts`/`lib/alert.web.ts` (`window.alert`/`window.confirm` na web) em todas as telas. As telas novas já usavam confirmação em dois toques e toasts |
| Seleção de PDF da fatura | `lib/pick-pdf.ts` (nativo: `expo-document-picker` + `expo-file-system`) e `lib/pick-pdf.web.ts` (web: `File.arrayBuffer` + `btoa`) |
| Gráficos | `react-native-svg` (Android, iOS e Web) |
| `KeyboardAvoidingView` | `padding` no iOS e `height`/nenhum no Android; na web não interfere |
| Enter para enviar no assistente | Só na web (`Platform.OS === 'web'`); no celular o botão envia |
| Haptics | Só fora da web |
| Anúncios e compras | `use-app-open-ad.web.ts`, `ad-banner.web.tsx`; RevenueCat não roda na web |
| Exportar PDF e download de CSV | `window`/`document` só no ramo `Platform.OS === 'web'`; no celular, CSV pelo compartilhar |
| Datas | Competência e "hoje" calculados no servidor no fuso de Brasília; o app só mostra |

---

## 7. Pendências

**Antes do deploy (só o dono pode fazer)** — também em `docs/PENDENCIAS.md`:
- Trocar a senha do PostgreSQL do Render (vazada no histórico do repositório Java, commit `b8cd971`).
- Tirar do ar o painel web publicado até o deploy da branch `fix/seguranca-admin`; gerar de novo o `API_TOKEN` com o `OWNER_OPEN_ID`.
- Verificar e revogar `credentials.json` e `orgenyx-495316-6475f292411c.json` (versionados no repositório do app) e removê-los do repositório.
- Configurar no Render: `CORS_ORIGINS`, `RESEND_API_KEY`/`RESEND_FROM`, `OWNER_OPEN_ID`, `ASSISTANT_API_KEY` (e opcionalmente `ASSISTANT_API_URL`, `ASSISTANT_MODEL`).
- Ordem de deploy: backend (migrations rodam no boot) → painel web → build EAS do app. Revisar o diff e fazer o merge; nada foi enviado.

**Técnicas (não bloqueiam o deploy)**
- `pnpm check`: 7 erros de tipo antigos (`edgeToEdgeEnabled` em `app.config.ts`; tipos de `@react-navigation` em `app/(tabs)/_layout.tsx` e `components/haptic-tab.tsx`; `placeholder={{ color }}` do `expo-image` em `app/(tabs)/index.tsx` e `app/bank/[id].tsx`, que não tem efeito).
- `pnpm lint`: 12 erros antigos do React Compiler (`react-hooks/refs` na Home e no toast; `set-state-in-effect` em `expense-modal`, `category-edit-modal`, `uber-earning-modal`).
- Pausa de desconto em folha no modo líquido não muda o líquido (precisa de `pausedFrom`).
- Excluir devedor ou categoria deixa a referência nas despesas.
- Ganhos Uber fora da projeção; receitas não recebidas de meses passados não entram.
- Rate limit do assistente em memória (por instância).
- `Scenario` do simulador só com compras (renda extra, quitar parcelamento etc. ficaram para depois).
- Modo escuro e modo Uber não persistem; aba Início não redireciona no modo Uber; nome "Controle de Gastos" ainda no onboarding, mode-select e PDF Uber.
- Android e iOS não foram executados neste ambiente: seguir o roteiro abaixo antes da publicação.

---

## 8. Roteiro de teste manual

Fazer em **Android**, **iOS** e **Web**, com uma conta nova e com uma conta que já tinha dados da versão anterior (para conferir a migração).

### 8.1 Migração e acesso
1. Abrir com a conta antiga: despesas, parcelas `n/m`, bancos, renda e orçamento aparecem como antes; parcelas antigas aparecem em Parcelas e dívidas; o orçamento do último mês vale para o mês atual.
2. Login com senha errada 10 vezes: bloqueio com mensagem amigável. Esqueci a senha: código chega por e-mail e troca a senha uma vez.
3. Web: "Sair" pelo menu lateral e por Configurações pede confirmação (`window.confirm`) e sai.

### 8.2 Despesas, parcelas e recorrências
4. Nova despesa de débito numa conta com saldo pela Home: o saldo cai. Editar o valor ajusta; excluir devolve. Marcar como paga não mexe no saldo.
5. Despesa sem conta ("Dinheiro / Sem conta"): é aceita, aparece no "A pagar" e na projeção.
6. Parcelada de R$ 449,90 em 4x (valor total): parcelas de 112,47 e a última de 112,49. Tocar duas vezes em salvar não duplica. "Gerar próximas parcelas" duas vezes não duplica.
7. Recorrente (aluguel dia 10, sem término): aparece no mês atual e no seguinte, não além. "Excluir só esta" e voltar ao mês: não reaparece. "Esta e as próximas" muda só daqui em diante.
8. Valor "1.500,50" em todos os formulários (despesa, saldo, limite, renda, orçamento, meta, Uber, transferência): grava 1.500,50.

### 8.3 Cartões e faturas
9. Definir fechamento 5 e vencimento 12 num cartão. Compra no dia 4: fatura do mês; no dia 5 ou depois: fatura seguinte. Compra 10x: parcelas em faturas consecutivas e limite disponível cai o total.
10. Pagar parte da fatura a partir de uma conta: saldo cai, fatura "parcial", nenhuma despesa nova. Pagar o restante: "paga". Excluir o pagamento: saldo volta. Na Home, a compra no cartão não aparece em "A pagar".
11. Estorno: abate a fatura. Importar PDF de fatura: a prévia não grava; confirmar duas vezes não duplica. No Android/iOS, o seletor de arquivo abre e lê o PDF; na web, o `<input type="file">`.

### 8.4 Renda, orçamento, metas
12. Renda no modo bruto com consignado de 12 parcelas: líquido = bruto − desconto; no mês seguinte ao término, Planejamento mostra o valor liberado. Nenhuma despesa é criada pelo desconto.
13. Receita extra: marcar recebida soma ao saldo; desfazer estorna. Tocar rápido duas vezes soma uma vez só.
14. Orçamento padrão e ajuste do mês em Configurações: o ajuste não apaga o padrão. Categorias mostra o limite seguro por dia e por semana.
15. Meta com valor inicial e aporte de outra conta: saldo transferido, "Livre" diminui. Tentar guardar mais do que o livre: recusado. Resgatar: volta.

### 8.5 Planejamento, simulador, Home, assistente
16. Planejamento 12 e 36 meses: gráficos aparecem nas três plataformas; meses negativos geram alerta; empréstimo com término mostra o valor liberado.
17. Posso comprar?: R$ 3.000 em 10x no cartão mostra veredito e gráfico com e sem a compra; nada é gravado até "Confirmar"; confirmar duas vezes grava uma vez.
18. Home: trocar de competência (passado, atual, futuro); o previsto bate com o Planejamento; pull-to-refresh atualiza.
19. Assistente: "Quanto gastei este mês por categoria?" e "Posso comprar um celular de R$ 2.000 em 10x?" respondem com os dados da conta; "Lance um almoço de R$ 35" mostra uma sugestão que só grava ao confirmar. Na web, Enter envia e Shift+Enter quebra a linha. Sem chave configurada, aparece o aviso de indisponível.

### 8.6 Plataforma
20. Web: excluir banco, devedor, categoria e ganho Uber pedem confirmação e funcionam; avisos de valor inválido aparecem.
21. iOS: teclado não cobre os campos dos modais (renda, saldo, metas, simulador). Android: botão voltar fecha modais e folhas.
22. Excluir a conta: todos os dados somem e a sessão termina.
