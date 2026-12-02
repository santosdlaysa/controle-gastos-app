# Orgenyx: plano de evolução (fases 1 a 9)

> Desenho técnico acordado para a branch `feat/planejamento-financeiro`. Base: código de 02/12/2026 (v2.1.2) e `docs/FUNCIONALIDADES.md`.
> Cada fase pode ser implementada por um agente diferente. **Este documento é o contrato**: nomes de tabelas, colunas, funções e procedures daqui devem ser usados como estão. Se uma fase precisar divergir, atualize este arquivo na mesma mudança, explicando o motivo na seção 13 (Registro de decisões).

## Sumário

0. [Fundação comum (obrigatória antes de qualquer fase)](#0-fundação-comum)
1. [Fase 1: Home](#fase-1-home)
2. [Fase 2: Renda](#fase-2-renda)
3. [Fase 3: Recorrência e parcelas](#fase-3-recorrência-e-parcelas)
4. [Fase 4: Cartões e faturas](#fase-4-cartões-e-faturas)
5. [Fase 5: Planejamento (serviço central)](#fase-5-planejamento)
6. [Fase 6: Orçamento](#fase-6-orçamento)
7. [Fase 7: Metas](#fase-7-metas)
8. [Fase 8: Simulador](#fase-8-simulador)
9. [Fase 9: Assistente](#fase-9-assistente)
10. [Ordem de implementação e dependências](#10-ordem-de-implementação)
11. [Resumo de procedures tRPC](#11-resumo-de-procedures-trpc)
12. [Plano de testes](#12-plano-de-testes)
13. [Registro de decisões](#13-registro-de-decisões)

---

## 0. Fundação comum

Os itens marcados "já existe" foram entregues em paralelo (dinheiro, `app_migrations`/`runOnce`, SSL, regra de saldo em `server/bank-balance.ts`). O primeiro agente que precisar dos demais (0.2, 0.3, 0.6) os entrega; os outros reutilizam.

### 0.1 Dinheiro (`shared/money.ts`, **já existe**)

**Decisão:** cálculos em **centavos inteiros** (`number` inteiro, seguro até 2^53). **Colunas novas usam `numeric(12,2)`**, não `bigint`.

Por que `numeric(12,2)`:
- todas as colunas existentes são `numeric(10,2)`. Usar o mesmo tipo evita duas convenções no banco, mantém `SUM()`/`JOIN` entre tabelas exatos e deixa o painel admin legível;
- o Drizzle devolve `numeric` como **string** (`"1234.56"`); `toCents(string)` converte por parse de string, sem `parseFloat`, então é exato;
- `(12,2)` vai até R$ 9.999.999.999,99. As colunas antigas `(10,2)` continuam como estão; não serão alteradas.

API existente (servidor **e** app). Usar estes nomes; não criar equivalentes:

```ts
parseBRL(input): number | null             // texto do usuário -> REAIS ("1.500,50" -> 1500.5); null se inválido
toCents(v: number | string | null): number // reais (number ou string do banco) -> centavos
fromCents(cents): number                   // centavos -> reais (só para exibir/compat)
centsToDecimal(cents): string              // centavos -> "1234.50" (gravar em numeric)
formatBRL(reais, { symbol? }): string      // "R$ 1.500,50"
toMoneyInput(reais): string                // preencher campo ("1500,50")
splitInstallments(totalCents, n): number[] // resto vai para a ÚLTIMA parcela
```

Acréscimos permitidos (mesmo arquivo): `parseBRLCents(input): number | null` (extrair o miolo de `parseBRL`, que passa a ser `fromCents(parseBRLCents(x))`) e `sumCents(values)`. Regras de entrada já implementadas em `parseBRL`: aceita `R$`, sinal `-`, vírgula decimal com ponto de milhar (`"1.500,50"`), ponto decimal quando não há vírgula e não são 3 dígitos (`"1500.5"`), `"1.500"` = milhar, mais de 2 casas = inválido.

Convenções de API:
- **Procedures existentes** mantêm `value: number` em reais (compatibilidade com apps antigos já instalados); no servidor, converter com `toCents` logo na entrada e `centsToDecimal` para gravar.
- **Procedures novas** recebem e devolvem centavos inteiros em campos com sufixo `Cents` (`amountCents: z.number().int()`). Nada de float em procedure nova.
- No app, todo campo de valor novo ou tocado usa `parseBRL`/`parseBRLCents` (corrige o problema da vírgula em Configurações e Uber). Exibição sempre por `formatBRL`.

### 0.2 Competência (`shared/competence.ts`)

Competência é sempre string `"YYYY-MM"` (mesmo formato de `expenses.month`). `addMonths` **já existe** em `shared/expense-utils.ts` (aritmética inteira; `getNextMonth` delega para ela). `shared/competence.ts` reexporta `addMonths` de lá (fonte única) e acrescenta:

```ts
export type Competence = string;
export const COMPETENCE_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const zCompetence;                                         // z.string().regex(COMPETENCE_RE)
export { addMonths } from "./expense-utils";
export function monthDiff(from: Competence, to: Competence): number;
export function monthRange(from: Competence, count: number): Competence[];
export function daysInMonth(c: Competence): number;
export function clampDay(c: Competence, day: number): string;     // "YYYY-MM-DD", dia limitado ao fim do mês
export function todayISO(tz = "America/Sao_Paulo"): string;        // "YYYY-MM-DD" via Intl
export function competenceOfDate(isoDate: string, tz?: string): Competence;
```

**Toda função pura recebe `today: string` como parâmetro**; só os loaders/routers chamam `todayISO()`. Isso torna os testes determinísticos.

Colunas novas de data usam `date` do Postgres (`date("x", { mode: "string" })` no Drizzle, valor `"YYYY-MM-DD"`). `expenses.date` (varchar ISO) continua como está.

### 0.3 Status de valor

Toda linha de projeção carrega um `status`:

| Status | Definição exata | Exemplos |
|---|---|---|
| `efetivo` | Já aconteceu e está (ou deve estar) refletido no saldo real das contas. **Nunca entra na projeção para frente.** | ver regra de despesas abaixo; receita com `receivedDate`/`revenue_receipts`; pagamento de fatura registrado; aporte de meta registrado |
| `confirmado` | Existe como linha concreta no banco, com valor conhecido, ainda não liquidado | despesa materializada futura ou não paga; parcela futura; fatura (soma dos itens lançados) não paga; receita avulsa com `expectedDate` |
| `previsto` | Derivado de uma regra recorrente com valor fixo, ainda não materializado | salário líquido do mês; receita recorrente; recorrência de despesa com `amountIsEstimate = false` |
| `estimado` | Valor aproximado | recorrência com `amountIsEstimate = true`; saldo não utilizado do orçamento variável; receita recorrente marcada `isEstimate` |

Status de uma despesa (`expenseStatus(e, today)` em `server/finance/status.ts`; despesas não têm coluna de status), na ordem:
1. crédito: nunca é avaliada sozinha; conta pela fatura (R1, Fase 5);
2. `balanceApplied = true` → `efetivo` (o servidor já descontou do saldo na criação, ver `server/bank-balance.ts`), **qualquer que seja o mês**;
3. `paid = true` → `efetivo`;
4. não-crédito com data ≤ hoje → `efetivo` (legado: assume-se que o saldo informado manualmente já a reflete);
5. senão → `confirmado`.

Simulações (Fase 8) **não** criam status novo: as linhas ganham `simulated: true`.

### 0.4 Backfills idempotentes (`app_migrations`, **já existe**)

Tabela `app_migrations(name varchar(100) PK, "appliedAt")` e helper local `runOnce(name, fn(tx))` dentro de `ensureSchema` (`server/db-migrate.ts`): insere o nome e executa `fn` na mesma transação só se o nome for novo. **Todo backfill usa `runOnce`** com nome `"AAAA-MM-descricao"` e, além disso, é escrito de forma que rodar de novo não estrague nada (`WHERE coluna IS NULL`, `NOT EXISTS`). Blocos de schema novos vão no fim de `ensureSchema`, antes do `console.log("[db-migrate] Schema OK")`.

### 0.5 SSL condicional do Postgres (**já existe**)

`pgSslOption(url)` em `server/db.ts` (sem SSL para localhost ou `sslmode=disable`), usado por `getDb()` e `ensureSchema`. `closeDb()` encerra o pool nos testes.

### 0.6 Testes de integração

- `tests/helpers/test-db.ts`: lê `TEST_DATABASE_URL`; se ausente, as suítes de integração usam `describe.skipIf(!process.env.TEST_DATABASE_URL)`. Antes de importar qualquer módulo do servidor, define `process.env.DATABASE_URL = process.env.TEST_DATABASE_URL` (o `getDb()` lê essa variável). Nunca lê `.env`.
- `setupTestDb()`: roda `ensureSchema(url)` **duas vezes** (prova de idempotência) e `truncateAll()` (`TRUNCATE ... RESTART IDENTITY` em todas as tabelas do schema, exceto `app_migrations`). `afterAll` chama `closeDb()`.
- `createTestUser()` insere em `users`; `callerFor(user)` = `appRouter.createCaller({ user, req: {} as any, res: {} as any })`.
- Arquivos: unitários em `tests/finance/*.test.ts`, `tests/shared/*.test.ts`; integração em `tests/integration/*.int.test.ts`.
- Se o Vitest rodar arquivos de integração em paralelo e eles colidirem no mesmo banco, adicionar `vitest.config.ts` com `fileParallelism: false` para `tests/integration`.

### 0.7 Regras transversais

- Toda procedure nova é `protectedProcedure` e filtra por `ctx.user.id`. Nenhuma recebe `userId`. Ao receber `bankId`, `goalId`, `recurrenceId` etc., o servidor confirma que pertencem ao usuário (`assertOwned(table, id, userId)` em `server/finance/ownership.ts`) antes de usar.
- Escritas que tocam mais de uma linha relacionada (saldo + pagamento, aporte + saldo, divisão de recorrência) usam `db.transaction`.
- Mudanças de saldo de conta passam **só** por `server/bank-balance.ts` (já existe: `adjustDebitBalance(tx, userId, bankName, deltaCents)`, update atômico `debitBalance + delta`, ignora conta sem saldo). Acrescentar no mesmo arquivo `adjustDebitBalanceById(tx, userId, bankId, deltaCents)` e fazer as duas gravarem `banks."balanceUpdatedAt" = now()` (coluna da Fase 4). `bank.transfer` passa a usá-las, dentro de transação.
- Regra de saldo de despesas (já implementada, coluna `expenses.balanceApplied`): débito com banco de saldo definido desconta **na criação**; editar estorna e reaplica; excluir devolve; marcar como paga não mexe. Parcelas, recorrências materializadas, importação e Pluggy **não** descontam (ficam `balanceApplied = false` e seguem a regra 0.3).
- `profile.deleteAccount` deve apagar **todas** as tabelas novas do usuário (e também `banks`, `debtors`, `user_categories`, hoje esquecidas).
- `expense-db.ts#getExpensesByMonth` lista colunas explicitamente: cada coluna nova de `expenses` precisa ser adicionada ao `select`. O `catch` de fallback continua.
- CSRF: toda chamada a `/api/trpc` que não seja GET precisa de `Content-Type: application/json` (middleware `rejectNonJsonTrpcMutations` em `server/_core/cors.ts`, que responde 415). Como o cookie de sessão usa `sameSite: "none"`, um formulário de outro site (multipart, text/plain, urlencoded) chegaria com o cookie, e o tRPC executaria mutações sem input. Por isso nenhuma procedure nova pode depender de `FormData` ou `octet-stream`; upload de arquivo usa rota própria, com verificação de origem.
- Respostas ao cliente nunca incluem `users.passwordHash` (`auth.me` remove o campo).
- Sem chaves estrangeiras (padrão atual). Integridade é garantida no código e nos índices.
- Nota: no Drizzle o enum se chama `expense_payment_type`, no banco é `payment_type`. Não mexer; só não criar DDL a partir do Drizzle.

---

## Fase 1: Home

**Objetivo:** a Home deixa de misturar conceitos e mostra três números distintos: **saldo real**, **previsto** e **limite de cartão** (limite nunca é somado a dinheiro).

### Cards (ordem)

| # | Card | Conteúdo | Fonte |
|---|---|---|---|
| 1 | **Saldo em contas** | Σ `debitBalance` das contas não-cartão com saldo informado. Subtítulo "Atualizado em dd/mm" (mais antigo `balanceUpdatedAt`) | `planning.getMonthSummary.realBalanceCents` |
| 2 | **Previsto para o fim do mês** | saldo real + entradas pendentes − saídas pendentes do mês corrente. Chips com o quanto é confirmado, previsto e estimado | `planning.getMonthSummary.projectedEndBalanceCents`, `.breakdown` |
| 3 | **Livre para gastar** | limite seguro do mês, limite diário e semanal (Fase 6). Antes da Fase 6: só `projectedEndBalanceCents` | `planning.getMonthSummary.budget` |
| 4 | **Cartões** | por cartão: fatura atual (competência, status, vencimento), limite total, limite disponível e barra de uso (cores atuais 70/90%) | `card.getSummaries` (Fase 4). Antes: cálculo atual |
| 5 | **Próximo mês** | já existe. Passa a mostrar também o saldo previsto do próximo mês | `expense.getByMonth` (lista) + `planning.getProjection({ months: 2 })` |
| 6 | **Alertas** | até 3 alertas com "Ver todos" | `planning.getAlerts` |
| 7 | **Metas** | progresso das 2 metas ativas de maior prioridade (Fase 7) | `goal.list` |
| 8 | Minhas contas, Devedores, ações rápidas, banner "sem conta" | mantidos | existentes |

Regras de exibição:
- "Saldo em contas" **não** inclui benefícios restritos (vale) nem limite de cartão. Benefício aparece em linha separada "Vale/benefício: R$ X" quando existir.
- Contas sem saldo informado aparecem como "—" e não entram na soma (comportamento atual).
- Cada card trata `isLoading` com skeleton e `isError` com mensagem ("Não foi possível carregar"), sem esconder o resto da tela.

### Backend da Fase 1

Cria o esqueleto de `server/finance/` (ver Fase 5) e `server/planning-router.ts` com `getMonthSummary({ month })`, usando os dados que já existem (renda, despesas, bancos, orçamento). As fases seguintes **estendem** a mesma função; não criam outra.

```ts
type MonthSummary = {
  month: Competence;
  realBalanceCents: Cents;
  restrictedBenefitCents: Cents;      // vale (Fase 2); 0 antes
  incomeCents: Cents;                 // renda do mês (override > regra)
  expensesCents: Cents;               // total lançado no mês (como hoje, para compatibilidade)
  pendingInCents: Cents;              // entradas ainda não efetivas no mês
  pendingOutCents: Cents;             // saídas ainda não efetivas (faturas contam pela fatura)
  projectedEndBalanceCents: Cents;
  breakdown: Record<"confirmado" | "previsto" | "estimado", { inCents: Cents; outCents: Cents }>;
  budget: BudgetStatus | null;        // Fase 6
  cardsCreditLimitCents: Cents;       // só informativo
  alertsCount: number;
};
```

`hooks/use-expenses.ts` continua expondo `totalIncome/totalExpenses/balance` (outras telas usam), mas a Home passa a consumir `hooks/use-planning.ts` (`useMonthSummary(month)`, `useProjection(months)`, `useAlerts(month)`), com `placeholderData: keepPreviousData` como já é feito.

Invalidação: toda mutação de despesa, renda, banco, fatura, meta ou orçamento chama `utils.planning.invalidate()`.

### Como foi implementado (Fase 1, entregue)

Arquivos: `server/finance/summary.ts` (puras: `monthSummary`, `expenseTotals`, `summaryMonthsNeeded`), `server/planning-db.ts#getMonthSummary`, `planning.getMonthSummary` em `server/planning-router.ts`, `useMonthSummary` em `hooks/use-planning.ts`, `components/home/` (`home-card.tsx` com as peças comuns e `SummaryGate`, `month-selector.tsx`, `month-cards.tsx`, `commitments.tsx`, `pending-expenses.tsx`) e `app/(tabs)/index.tsx`. Sem mudança de schema. Ajustes em relação ao desenho acima (motivo na seção 13):

- **Uma chamada só:** `planning.getMonthSummary({ month })` devolve tudo o que a Home mostra, montado sobre `loadSnapshot` + `projectMonths` (do mês atual, no mínimo 12 meses, como `getAlerts`) + `currentBudgetStatus` + `computeAlerts`. Não há `useProjection(2)` nem `useAlerts` na Home. Formato (`MonthSummary`): `period` (`past`/`current`/`future`), saldo real (`realBalanceCents`, `hasBalance`, `balanceUpdatedAt` = o mais antigo, contas com e sem saldo), `restrictedBenefitCents`, `income` (bruto, descontos, líquido, outras, valor específico do mês, receitas recebidas e previstas, total), `expenses` e `nextMonthExpenses` (`count`, total, pagas e pendentes, em centavos), `forecast` (abertura, entradas, saídas, saldo final, guardado em metas, livre, `byStatus`; `null` em mês passado), `nextMonthClosingCents`, `budget` (`BudgetStatus` sem `categories`/`cash`), `cards` (quantidade, limite total e disponível, só informativos), `upcomingInvoices` (faturas com restante ou previsão nas 3 competências a partir do mês atual), `endingInstallments` (até 5 parcelamentos com parcela em aberto, por término), `alertsCount` e os 3 primeiros `alerts`.
- **Competência:** a Home tem seletor de mês (anterior/próximo e "Voltar para o mês atual"). Passado: renda e despesas do mês, sem previsão e com orçamento sem caixa (`safeBasis = 'closed'`). Futuro: até `mês atual + 34` (o servidor recusa a partir de +35, porque o mês seguinte precisa caber nos 36 meses da projeção). Lista de despesas, banner "sem conta", FAB, cartões ("Crédito em <mês>") e "Despesas do próximo mês" seguem o mês escolhido. O saldo real é sempre o de hoje.
- **Despesas pagas e pendentes** usam a marca `paid` (o que o usuário vê e marca na Home), não o status efetivo da 0.3. Os totais vêm de uma leitura própria do mês e do seguinte (qualquer mês, inclusive os anteriores ao snapshot), e o resumo lança antes as recorrências desses dois meses (`ensureMonthMaterialized`, idempotente, mesma regra de `expense.getByMonth`) para bater com as listas. O valor específico de renda do mês também é lido à parte (o snapshot só tem os meses projetados).
- **Compras no cartão:** compra no crédito de um cartão (`cardPurchaseMatcher` em `server/finance/card.ts`, a mesma regra de `loadSnapshot` e `card-db.cardExpensesWhere`) não paga não entra em "A pagar": fica em `expenses.onCardCount/onCardCents` (total = pagas + a pagar + no cartão) e a Home mostra "No cartão de crédito" à parte; ela é paga pela fatura. A lista "A pagar" usa `summary.cards.names` para tirar essas compras.
- **Marcar como paga na Home:** lista "A pagar em <mês>" com as despesas não pagas fora do cartão (5 + "Ver todas"); o círculo chama `expense.update({ paid: true })` com atualização otimista (`useExpenses`) e não mexe no saldo (regra 0.7); tocar na despesa abre a edição.
- **Saldo em contas** (cartão já existente, renomeado de "Saldo disponível") usa o número do servidor; o cálculo local de reserva, enquanto carrega, e o total da lista de contas passaram a ignorar contas marcadas como cartão (mesma regra de `realBalanceCents`). Subtítulo com a data de atualização, contas sem saldo e "não inclui limite de cartão"; vale aparece em linha à parte.
- **Cartões da Home, em ordem:** Saldo em contas → Previsto para o fim do mês (com status, guardado em metas e o previsto do mês seguinte) → Orçamento variável e limite seguro (por dia e por semana) → ações rápidas → atalhos Planejamento/Metas/Posso comprar? (substituem o cartão "Posso comprar?") → anúncio → alertas → Renda e despesas → A pagar → Próximo mês (agora com o saldo previsto) → Próximas faturas (com o limite disponível à parte) → Parcelas terminando → Cartões de crédito → Minhas contas → Devedores. Sem conta cadastrada, o estado vazio continua e, abaixo dele, atalhos, Renda e despesas, A pagar e Orçamento (despesa sem conta é caso legítimo).
- **Carregando e erro:** o cartão de previsão (ou o de renda, sem conta) mostra o esqueleto e "Não foi possível carregar o resumo do mês" com nova tentativa; os demais cartões do resumo ficam ocultos até ter dados, sem esconder o resto da tela.
- **Cartões de crédito da Home** continuam com o cálculo por despesas do mês (fatura do mês e limite); `card.getSummaries` não foi ligado para não mudar a seção existente. As faturas por competência de vencimento aparecem em "Próximas faturas".
- **Metas:** o progresso das metas não tem cartão próprio; a Home mostra o guardado em metas no previsto e o atalho "Metas".

---

## Fase 2: Renda

### 2.1 Evolução de `incomes` (1 linha por usuário, aditivo)

Semântica das colunas atuais, **mantida**:
- `salary` = salário **líquido** que cai na conta;
- `vale` = **benefício restrito** (VA/VR/VT). **Não entra no saldo bancário** nem no "livre para gastar"; aparece separado;
- `other` = outras rendas mensais fixas (tratadas como receita recorrente virtual com status `previsto`; **sem backfill** para `revenues`, para não contar duas vezes).

Colunas novas:

```sql
ALTER TABLE incomes ADD COLUMN IF NOT EXISTS "grossSalary" numeric(12,2);
ALTER TABLE incomes ADD COLUMN IF NOT EXISTS "salaryMode" varchar(5) NOT NULL DEFAULT 'net';   -- 'net' | 'gross'
ALTER TABLE incomes ADD COLUMN IF NOT EXISTS "netReferenceMonth" varchar(7);                    -- competência em que o líquido foi informado
ALTER TABLE incomes ADD COLUMN IF NOT EXISTS "salaryDay" smallint;                              -- 1..31, dia previsto do crédito
ALTER TABLE incomes ADD COLUMN IF NOT EXISTS "salaryBankId" integer;                            -- conta onde cai o salário (opcional)
ALTER TABLE incomes ADD COLUMN IF NOT EXISTS "benefitDay" smallint;
```

Backfill (`runOnce("2026-12-incomes-netref")`): `UPDATE incomes SET "netReferenceMonth" = to_char("updatedAt",'YYYY-MM') WHERE "netReferenceMonth" IS NULL`.

### 2.2 `payroll_deductions`

```sql
CREATE TABLE IF NOT EXISTS payroll_deductions (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  description varchar(100) NOT NULL,
  nature varchar(12) NOT NULL,            -- 'consignado' | 'inss' | 'ir' | 'plano' | 'outro'
  amount numeric(12,2) NOT NULL,          -- > 0
  "startMonth" varchar(7) NOT NULL,
  "endMonth" varchar(7),                  -- NULL = sem término; para 'consignado' = "término pendente"
  "installmentTotal" smallint,            -- consignado: se informado, endMonth = startMonth + total - 1
  status varchar(8) NOT NULL DEFAULT 'active',  -- 'active' | 'paused' | 'ended'
  notes varchar(255),
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payroll_deductions_user_idx ON payroll_deductions ("userId");
```

Ativo na competência `m`: `status = 'active' AND startMonth <= m AND (endMonth IS NULL OR m <= endMonth)`.

**Regra inviolável:** desconto em folha **nunca** vira despesa nem linha de saída da projeção. Ele só altera o salário líquido:

```ts
// server/finance/income.ts
export function netSalaryFor(m: Competence, income: IncomeProfile, deductions: Deduction[]): Cents;
// gross: grossSalary − Σ deduções ativas em m
// net:   salary + Σ deduções ativas em netReferenceMonth e inativas em m   (valor liberado)
//               − Σ deduções inativas em netReferenceMonth e ativas em m   (desconto novo)
export function freedByDeductions(m: Competence, deductions: Deduction[]): { deductionId: number; amountCents: Cents }[];
// deduções cujo endMonth = m − 1 (valor liberado a partir de m)
```

Alerta `deduction_end_pending`: deduções `consignado` ativas com `endMonth IS NULL`.

### 2.3 Receitas: `revenues` e `revenue_receipts`

```sql
CREATE TABLE IF NOT EXISTS revenues (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  description varchar(120) NOT NULL,
  kind varchar(14) NOT NULL,              -- 'recurring' | 'extra' | 'extraordinary'
  amount numeric(12,2) NOT NULL,          -- > 0
  "isEstimate" boolean NOT NULL DEFAULT false,
  "isRestricted" boolean NOT NULL DEFAULT false,  -- benefício que não entra no saldo bancário
  "bankId" integer,                       -- conta de destino (opcional)
  competence varchar(7),                  -- extra/extraordinary: competência; recurring: NULL
  "expectedDate" date,                    -- extra/extraordinary
  "receivedDate" date,                    -- extra/extraordinary: preenchido = efetivo
  "receivedAmount" numeric(12,2),
  "startMonth" varchar(7),                -- recurring
  "endMonth" varchar(7),                  -- recurring, opcional
  "dayOfMonth" smallint,                  -- recurring, opcional
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS revenues_user_idx ON revenues ("userId");

CREATE TABLE IF NOT EXISTS revenue_receipts (       -- recebimento de uma ocorrência recorrente
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  "revenueId" integer NOT NULL,
  competence varchar(7) NOT NULL,
  "receivedDate" date NOT NULL,
  amount numeric(12,2) NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS revenue_receipts_rev_comp_idx ON revenue_receipts ("revenueId", competence);
```

- `extra` = renda eventual esperada (freela, 13º); `extraordinary` = não recorrente e incomum (restituição, venda de bem). Na projeção, as duas entram só na própria competência; `extraordinary` é destacada e **não** entra em médias/sugestões de orçamento.
- Marcar como recebida com `bankId` e `adjustBalance: true` chama `adjustDebitBalanceById(+)`, na mesma transação. Desfazer o recebimento estorna.
- Renda do mês (`incomeFor(m)`): se `budgets.incomeOverride` existir para `m`, ele substitui salário líquido + `other` (comportamento atual). Receitas (`revenues`) somam por cima.

### Procedures (router `income`, estendido)

- `income.get` (inalterada; devolve as colunas novas também).
- `income.update` (inalterada, compatível) + `income.updateProfile({ grossSalaryCents?, salaryMode?, salaryDay?, salaryBankId?, benefitDay?, netCents?, valeCents?, otherCents? })`. Quando `netCents` muda, grava `netReferenceMonth = mês atual`.
- `income.listDeductions()`, `income.upsertDeduction({ id?, description, nature, amountCents, startMonth, endMonth?, installmentTotal?, status })`, `income.deleteDeduction({ id })`.
- `income.listRevenues({ from?, to? })`, `income.upsertRevenue({...})`, `income.deleteRevenue({ id })`, `income.markReceived({ revenueId, competence?, receivedDate, amountCents, adjustBalance })`, `income.unmarkReceived({ revenueId, competence? })`.

### UI

Configurações → "Renda mensal" vira tela `app/income.tsx`: salário (líquido/bruto), dia, conta; vale (rótulo "Benefício (não entra no saldo)"); descontos em folha (lista + modal); receitas (abas Recorrentes / Extras). Campos com `parseBRL`.

### 2.4 Como foi implementado (Fase 2, entregue)

Arquivos: `shared/competence.ts` (0.2), `server/finance/{types,income,loader,ownership}.ts`, `server/income-router.ts`, `hooks/use-income.ts`, `app/income.tsx`. Ajustes em relação ao desenho acima (motivo na seção 13):

- **`appliedBankId`** (coluna nova em `revenues` e `revenue_receipts`): conta em que o recebimento foi somado ao saldo; `NULL` = não aplicado. O estorno (`unmarkReceived`, `deleteRevenue`) usa essa coluna, não o `bankId` atual da receita. Na API aparece como `balanceApplied: boolean`.
- **Situação do desconto:** `paused` fica fora de todas as competências; `active` e `ended` valem pelo intervalo `[startMonth, endMonth]`. Encerrar sem data grava `endMonth = mês anterior` (ou `startMonth`, se for depois), para os meses em que o desconto valeu continuarem no histórico. `isDeductionActive(d, m)` em `server/finance/income.ts`.
- `netSalaryFor` nunca devolve valor negativo. `installmentTotal` informado recalcula `endMonth` no servidor.
- Encerrar (`status = 'ended'`) um desconto parcelado antes do fim (quitação antecipada) limita o `endMonth` das parcelas ao mês anterior (ou ao término já gravado, se ele já estava encerrado), para salvar de novo não estender o término.
- **Pausa no modo líquido:** como `paused` vale para todas as competências (inclusive `netReferenceMonth`), pausar um desconto não altera o líquido no modo `net` (no modo `gross`, aumenta). Corrigir exige guardar quando a pausa começou (`pausedFrom`); fica para a Fase 5, junto das projeções.
- `markReceived`/`unmarkReceived` travam a receita (`SELECT ... FOR UPDATE`): pedidos simultâneos não somam nem estornam o saldo duas vezes. O valor só é somado se a conta ainda for de débito (ela pode ter virado cartão depois do cadastro).
- Mudar a vigência de uma receita recorrente é recusado se deixar recebimentos de fora (eles sumiriam da tela com o saldo ainda somado).
- Excluir uma conta (`bank.delete`) limpa `incomes.salaryBankId` e `revenues.bankId` que apontavam para ela; o `appliedBankId` fica como está (o estorno não encontra a conta e não faz nada).
- **Procedure nova `income.getSummary({ month })`** → `incomeFor(m)` (`MonthIncome`): líquido, descontos ativos, override, receitas do mês com status (`efetivo` recebida, `confirmado`/`previsto`/`estimado` a receber), `revenuesReceivedCents` × `revenuesPendingCents`, `restrictedBenefitCents` (vale + receitas restritas), `totalCents` (o que entra nas contas), `freed` e `endPendingDeductionIds`. A Fase 5 reaproveita `incomeFor` em `projectMonths`.
- **Modo bruto e compatibilidade:** com `salaryMode = 'gross'`, `incomes.salary` passa a guardar o líquido do mês atual (bruto − descontos ativos), regravado a cada mudança de perfil ou de desconto. Assim as telas que ainda leem `salary` (Home, Histórico, assistente) mostram o líquido. `income.update` (app antigo) grava `netReferenceMonth = mês atual` quando o salário muda.
- `markReceived` repetido na mesma competência responde `CONFLICT`; recorrente exige competência dentro da vigência. Receita não troca entre recorrente e avulsa (exclua e cadastre de novo). Conta de destino (`bankId`, `salaryBankId`) precisa ser do usuário e não pode ser cartão de crédito.
- `deleteRevenue` estorna todos os recebimentos aplicados ao saldo (mesma regra de excluir despesa de débito).
- `adjustDebitBalanceById` ainda não grava `balanceUpdatedAt` (a coluna é da Fase 4, que deve acrescentar isso nas duas funções).
- `server/finance/loader.ts` tem leitores por entidade (`loadIncomeProfile`, `loadDeductions`, `loadRevenues`, `loadRevenueReceipts`, `loadIncomeOverride`); o `loadSnapshot` da Fase 5 deve compô-los.
- UI: exclusão confirmada em dois toques dentro do modal (o `Alert` com botões não funciona na web); erros aparecem dentro do modal.
- Pendente para as fases 1/5: a Home (`hooks/use-expenses.ts#totalIncome`) ainda soma o vale na renda do mês e não considera `revenues`; deve passar a usar `incomeFor`/`getMonthSummary`.

---

## Fase 3: Recorrência e parcelas

### 3.1 Colunas novas em `expenses`

```sql
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "bankId" integer;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "installmentGroupId" varchar(36);   -- uuid estável do grupo
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "installmentNumber" smallint;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "installmentTotal" smallint;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "installmentEndMonth" varchar(7);    -- competência da última parcela
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "recurrenceId" integer;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "paidWithBenefit" boolean NOT NULL DEFAULT false;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "invoiceMonth" varchar(7);           -- Fase 4

CREATE UNIQUE INDEX IF NOT EXISTS expenses_installment_idx
  ON expenses ("installmentGroupId", "installmentNumber") WHERE "installmentGroupId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS expenses_recurrence_month_idx
  ON expenses ("recurrenceId", month) WHERE "recurrenceId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS expenses_user_month_idx ON expenses ("userId", month);
CREATE INDEX IF NOT EXISTS expenses_user_bank_idx ON expenses ("userId", "bankId");
```

No Drizzle: `uniqueIndex(...).on(...).where(sql\`"installmentGroupId" IS NOT NULL\`)`.

`quantity` continua sendo gravado (`"n/m"`) para apps antigos. O servidor é a fonte: em `create`, `update` e `bulkCreate`, se vier `quantity` no formato `n/m` e não vierem os campos novos, o servidor preenche `installmentNumber/Total/EndMonth` e resolve o grupo (`resolveInstallmentGroup`: procura parcela `n−1` do mesmo usuário, mesmo nome normalizado, mesmo total, em `month − 1`; se achar, herda o `installmentGroupId`; senão gera `randomUUID()`). Assim, "Mandar para o próximo mês" de apps antigos continua ligando as parcelas.

### 3.2 Backfills (cada um com `runOnce`)

1. `2026-12-expenses-bankid`: `UPDATE expenses e SET "bankId" = b.id FROM banks b WHERE e."bankId" IS NULL AND e.bank IS NOT NULL AND b."userId" = e."userId" AND b.name = e.bank`.
2. `2026-12-expenses-installments`: para linhas com `quantity ~ '^\s*\d+\s*/\s*\d+\s*$'` e `installmentGroupId IS NULL`:
   - `n`, `m` extraídos; `startMonth = month − (n−1)`;
   - grupo determinístico: `md5(userId || '|' || lower(trim(name)) || '|' || m || '|' || startMonth || '|' || coalesce(bank,''))` formatado como uuid;
   - em duplicatas (mesmo grupo e mesmo `n`), só a de menor `id` recebe os campos (`ROW_NUMBER()` + `NOT EXISTS` de linha já atribuída). As demais ficam com o grupo nulo e aparecem num alerta "possíveis parcelas duplicadas". **Nada é apagado.**
   - `installmentEndMonth = startMonth + m − 1`.

O servidor passa a gravar `bankId` em todo `create`/`update` com banco: `upsertBank` passa a devolver o `id` (`INSERT ... ON CONFLICT (userId,name) DO UPDATE SET name = EXCLUDED.name RETURNING id`). `bank` (texto) continua sendo gravado. `bank.delete` passa a fazer, em transação, `UPDATE expenses SET "bankId" = NULL WHERE "bankId" = :id AND "userId" = :uid` (o texto fica, como hoje).

### 3.3 `expense_recurrences`

```sql
CREATE TABLE IF NOT EXISTS expense_recurrences (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  name varchar(255) NOT NULL,
  category varchar(100) NOT NULL,
  amount numeric(12,2) NOT NULL,
  "amountIsEstimate" boolean NOT NULL DEFAULT false,
  "dayOfMonth" smallint,                 -- 1..31 (limitado ao fim do mês)
  "startMonth" varchar(7) NOT NULL,
  "endMonth" varchar(7),                 -- NULL = sem término
  "paymentType" payment_type,            -- 'debit' | 'credit' | NULL (sem conta)
  "paidWithBenefit" boolean NOT NULL DEFAULT false,
  "bankId" integer,
  "expenseType" expense_type NOT NULL DEFAULT 'fixed',
  active boolean NOT NULL DEFAULT true,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS expense_recurrences_user_idx ON expense_recurrences ("userId");

CREATE TABLE IF NOT EXISTS expense_recurrence_skips (   -- "excluir só esta" não pode rematerializar
  "recurrenceId" integer NOT NULL,
  month varchar(7) NOT NULL,
  PRIMARY KEY ("recurrenceId", month)
);
```

**Materialização sob demanda** (`server/finance/materialize.ts`):

```ts
export function occurrencesFor(rec: Recurrence, m: Competence): boolean;  // pura
export async function ensureMonthMaterialized(userId: number, m: Competence, today: string): Promise<void>;
```

- Chamada por `expense.getByMonth` e `expense.getByBank` **apenas** para `m <= addMonths(competenceOf(today), 1)` (mês atual e o próximo, que a Home mostra). Meses mais distantes **não** são gravados: a projeção usa a regra (status `previsto`).
- `INSERT ... ON CONFLICT DO NOTHING` sobre `expenses_recurrence_month_idx` (`onConflictDoNothing({ target: [expenses.recurrenceId, expenses.month], where: sql\`"recurrenceId" IS NOT NULL\` })`). Pula meses em `expense_recurrence_skips`. Chamadas concorrentes são seguras.
- Linha materializada: `clientId = 'rec_' || recurrenceId || '_' || month`, `date = clampDay(m, dayOfMonth ?? 1)` às 12:00, `quantity = NULL`.

### 3.4 Parcelas

Parcelas são **finitas e materializadas todas de uma vez** na criação (até 120), idempotentes pelo índice único.

- `expense.create` ganha `installments?: { total: 2..120, current?: 1..total, amountMode: 'perInstallment' | 'total' }`. O servidor cria as linhas `current..total` em meses consecutivos a partir de `month` (com `splitInstallments` quando `amountMode = 'total'`).
- `expense.generateInstallments({ id })` substitui o loop do cliente em `generateRemainingInstallments` (mesmo nome de função no hook, agora chamando o servidor). Idempotente: `ON CONFLICT DO NOTHING` em `expenses_installment_idx`. Corrige a duplicação por toque duplo.
- "Mandar para o próximo mês" continua criando cópia (compatível), mas no servidor: `expense.moveToNextMonth({ id })` → retorna `{ created: boolean }` para a UI não mostrar sucesso falso.

### 3.5 Editar e excluir com escopo

```ts
expense.update({ id, ...campos, scope?: 'this' | 'thisAndFuture' })     // padrão 'this' (compatível)
expense.delete({ id, scope?: 'this' | 'thisAndFuture' | 'all' })        // padrão 'this'
```

| Origem | `this` | `thisAndFuture` | `all` |
|---|---|---|---|
| Parcela | altera/exclui a linha | aplica a todas do grupo com `installmentNumber >= n` | exclui o grupo inteiro |
| Recorrência | altera a linha; exclusão grava `expense_recurrence_skips` | **divide a regra**: antiga recebe `endMonth = m − 1`; nova regra começa em `m` com os novos valores; linhas materializadas com `month >= m` e não pagas passam para a nova regra e recebem os novos valores. Exclusão: `endMonth = m − 1` e apaga as materializadas futuras não pagas | exclui a regra e as materializadas não pagas; pagas ficam (com `recurrenceId` mantido) |
| Avulsa | normal | = `this` | = `this` |

Tudo em transação.

### 3.6 Dívidas: saldo restante e valor liberado

```ts
// server/finance/installments.ts
export function groupStatus(rows: ExpenseRow[], asOf: Competence): {
  groupId: string; name: string; installmentCents: Cents; total: number;
  paidCount: number; remainingCount: number; remainingCents: Cents;
  endMonth: Competence; freedFromMonth: Competence;   // endMonth + 1
};
// restante = Σ parcelas com month > asOf, mais a de asOf se não paga
export function freedByInstallments(m: Competence, groups: GroupStatus[]): Cents; // grupos com endMonth = m − 1
```

Procedure: `planning.getDebts()` → parcelamentos (grupos com parcelas restantes) + consignados (`payroll_deductions`) com restante (`amount × meses até endMonth`, ou "término pendente").

### Procedures

`expense.create` (estendida), `expense.update` (+`scope`), `expense.delete` (+`scope`), `expense.bulkCreate` (parse de `quantity`), `expense.generateInstallments`, `expense.moveToNextMonth`, `recurrence.list`, `recurrence.create`, `recurrence.update({ id, ..., fromMonth? })` (com `fromMonth` = divisão), `recurrence.delete({ id, keepMaterialized })`, `planning.getDebts`.

### UI

`components/expense-modal.tsx`: o campo "Quantidade/Parcelas" vira seletor "Única / Parcelada / Recorrente" (parcelada: nº de parcelas e "valor da parcela/valor total"; recorrente: dia, término opcional). Edição de parcela/recorrente pergunta "Só esta" / "Esta e as próximas" (e "Todas" ao excluir). Mantém o texto livre legado em despesas antigas sem grupo.

### 3.7 Como foi implementado (Fase 3, entregue)

Arquivos: `server/finance/installments.ts` (puras: `installmentPlan`, `planFromQuantity`, `installmentAmounts`, `groupStatus`, `groupStatuses`, `freedByInstallments`, `recurrenceDebt`, `deductionDebts`, `freedSchedule`, `summarizeDebts`), `server/finance/materialize.ts` (`occurrencesFor`, `ensureMonthMaterialized`), `server/expense-rows.ts` (operações de linha em transação: `upsertBank`, `updateRowInTx`, `deleteRowsInTx`, `lockRows`), `server/recurrence-db.ts`, `server/recurrence-router.ts`, `server/planning-router.ts` (só `getDebts` por enquanto), `app/debts.tsx`. Ajustes em relação ao desenho acima (motivo na seção 13):

- **Grupo de parcelas de apps antigos** (`resolveInstallmentGroup` em `server/expense-db.ts`): herda o grupo de qualquer parcela da **mesma compra** (mesmo usuário, nome normalizado, total e `installmentEndMonth`), não só da `n−1`; se não achar, usa o **id determinístico** do backfill (`md5(userId|nome|total|1º mês|banco)` calculado no próprio Postgres, para bater com o backfill), e não `randomUUID()`. Assim requisições concorrentes da mesma compra caem no mesmo grupo e o índice único resolve a corrida. `expense.create` com `installments` (app novo) usa `randomUUID()`.
- Se a parcela `n` do grupo já existe (compra repetida com o mesmo nome no mesmo mês), `expense.create` grava a despesa **sem grupo** em vez de recusar ou descartar; `bulkCreate`, `generateInstallments` e `copyToNextMonth` ignoram (idempotência).
- **Arredondamento:** com `amountMode = 'total'`, `splitInstallments` (resto na **última** parcela): R$ 449,90 em 4x = 112,47 + 112,47 + 112,47 + 112,49. A soma é sempre exata.
- `expense.create` com `installments` aceita `current` (começar da parcela 3 de 10, por exemplo). A parcela lançada agora segue a regra de saldo normal (débito com conta de saldo definido desconta); as futuras não descontam. Devolve `{ id, installmentsCreated }`.
- "Mandar para o próximo mês" continua com o nome `expense.copyToNextMonth` (já devolvia `{ created }` desde a Fase 0); não foi criado `moveToNextMonth`.
- `expense.create` não ganhou `bankId` na entrada: o servidor resolve pelo nome (`upsertBank` devolve o id) em `create`, `update`, `bulkCreate` e nas parcelas. `bulkCreateExpenses(userId, items)` recebe o usuário separado dos itens.
- **Escopo:** `update`/`delete` de parcela com `thisAndFuture` aplicam a `installmentNumber >= n` (na edição, data e "pago" só mudam na própria linha). Na recorrência, `thisAndFuture` divide a regra (`applyRecurrenceChanges`): se o mês é o início da regra, altera a própria regra; senão cria uma nova a partir do mês. As ocorrências já lançadas a partir do mês **passam todas** para a regra nova (as pagas mantêm os valores), senão a regra nova materializaria de novo o mesmo mês; os meses pulados também passam. A ocorrência escolhida é sempre excluída, mesmo paga.
- Alterações propagadas (parcelas seguintes em "esta e as próximas" e ocorrências de uma recorrência) nunca passam a descontar do saldo; só a linha editada segue a regra de edição (`updateRowInTx(..., { propagated: true })`). Parcelas futuras (criação e "Gerar parcelas") mantêm o devedor.
- Se só o término muda (ex.: "Encerrar após este mês"), a regra é alterada no lugar, sem divisão.
- `recurrence.update` sem `fromMonth` vale a partir do mês atual. Encurtar o término exclui as ocorrências não pagas depois dele. `recurrence.create`/`update` recebem `bankId` (conferido com o usuário); o modal converte o nome da conta escolhida em id.
- **Materialização:** `getByMonth` materializa o mês consultado (se for até o mês seguinte ao atual, inclusive meses passados desde o início da regra); `getByBank` materializa o mês atual e o seguinte. `getByYear`, histórico e exportação **não** materializam: meses nunca abertos não têm a linha (a projeção da Fase 5 usa a regra).
- **`planning.getDebts({ month? })`** (padrão: mês atual): parcelamentos com parcelas restantes, **recorrências com término** (empréstimos/financiamentos cadastrados como recorrentes) e consignados/descontos parcelados (`deductionDebts`; consignado sem término aparece como "término pendente" e fica fora do total). Restante = parcelas de `asOf` em diante não pagas (as não lançadas contam com o valor mensal). Devolve também `monthlyCents` e `freedSchedule` (quanto passa a sobrar por mês a cada término, com acumulado). O router `planning` foi criado aqui; as fases 1 e 5 acrescentam as demais procedures nele.
- Coluna `invoiceMonth` criada nesta fase, ainda sem uso (Fase 4).
- `bank.delete` também zera `expense_recurrences.bankId`. `profile.deleteAccount` apaga `expense_recurrences` e os `expense_recurrence_skips` delas.
- **UI:** modal com "Única / Parcelada / Recorrente" (parcelada: nº de parcelas, parcela atual, valor da parcela ou total, com prévia da divisão; recorrente: dia do vencimento e término `MM/AAAA` opcional). Na edição de parcela/recorrência, "Aplicar alterações em: Só esta / Esta e as próximas" e a linha "Parcela n de m · última em MM/AAAA". Excluir, "Mandar para o próximo mês" e "Gerar parcelas" confirmam **dentro do modal** (o `Alert` com botões não funciona na web); erros aparecem no modal. Tela `app/debts.tsx` ("Parcelas e dívidas", atalho "Parcelas" na Home): resumo, valor liberado por mês, parcelamentos, empréstimos, consignados e lista de recorrentes com "Encerrar após este mês".

---

## Fase 4: Cartões e faturas

### 4.1 `banks`

```sql
ALTER TABLE banks ADD COLUMN IF NOT EXISTS "closingDay" smallint;     -- 1..31
ALTER TABLE banks ADD COLUMN IF NOT EXISTS "dueDay" smallint;         -- 1..31
ALTER TABLE banks ADD COLUMN IF NOT EXISTS "balanceUpdatedAt" timestamp;
```

`bank.create`/`updateLimits` aceitam `closingDay`, `dueDay` (opcionais). Corrigir junto: `bank.getById` passa a filtrar por `userId` (IDOR da seção 17).

### 4.2 Competência da fatura

Competência da fatura = **mês do vencimento**.

```ts
// server/finance/card.ts (pura)
export function invoiceCompetence(purchaseDate: string, closingDay: number, dueDay: number): Competence;
// closeMonth = dia(compra) < closingDay(clamp) ? mês(compra) : mês(compra)+1
// dueMonth   = dueDay > closingDay ? closeMonth : closeMonth+1
export function invoiceDates(c: Competence, closingDay: number, dueDay: number): { closingDate: string; dueDate: string };
```

- Ao criar/editar despesa `paymentType = 'credit'` com `bankId` de cartão que tem `closingDay`/`dueDay`: o servidor grava `invoiceMonth = invoiceCompetence(date, ...)`; parcela `k` = `invoiceMonth + (k−1)`.
- Sem `closingDay` (legado): `invoiceMonth = month`. Em leituras, usar sempre `coalesce("invoiceMonth", month)`.
- `expenses.month` continua sendo o mês em que o usuário lançou (as listas mensais atuais não mudam).

### 4.3 Tabelas

```sql
CREATE TABLE IF NOT EXISTS credit_card_invoices (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  "bankId" integer NOT NULL,
  competence varchar(7) NOT NULL,
  status varchar(8) NOT NULL DEFAULT 'open',   -- 'open' | 'closed' | 'paid' | 'partial'
  "totalAmount" numeric(12,2),                 -- snapshot gravado quando fica 'paid'
  "paidAmount" numeric(12,2) NOT NULL DEFAULT 0,
  "paymentBankId" integer,                     -- última conta usada
  "closingDate" date,
  "dueDate" date,
  "paidAt" timestamp,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS cc_invoices_user_bank_comp_idx ON credit_card_invoices ("userId","bankId",competence);

CREATE TABLE IF NOT EXISTS credit_card_payments (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  "invoiceId" integer NOT NULL,
  amount numeric(12,2) NOT NULL,               -- > 0
  "paymentBankId" integer,                     -- NULL = pago por fora (não mexe em saldo)
  "paidAt" date NOT NULL,
  "clientRequestId" varchar(64) NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS cc_payments_user_req_idx ON credit_card_payments ("userId","clientRequestId");

CREATE TABLE IF NOT EXISTS card_credits (       -- estornos, créditos, ajustes
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  "bankId" integer NOT NULL,
  competence varchar(7) NOT NULL,              -- fatura afetada
  kind varchar(10) NOT NULL,                   -- 'refund' | 'credit' | 'adjustment'
  amount numeric(12,2) NOT NULL,               -- COM SINAL: refund/credit < 0; adjustment ± 
  description varchar(255) NOT NULL,
  "relatedExpenseId" integer,
  "createdAt" timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS card_credits_user_bank_comp_idx ON card_credits ("userId","bankId",competence);
```

Decisão: estornos ficam em `card_credits` e **não** em `expenses` com valor negativo. Assim `SUM(expenses.value)` (histórico, categorias, exportação) continua correto e o `z.number().positive()` atual não muda.

O total da fatura é **sempre calculado**: `total(c) = Σ despesas crédito com coalesce(invoiceMonth, month) = c e bankId (ou bank) = cartão + Σ card_credits(c)`. A linha em `credit_card_invoices` é criada sob demanda (`ensureInvoice`) no primeiro pagamento/consulta de detalhe. Status derivado em `invoiceStatus(total, paid, closingDate, today)`: `paid` se `paid >= total > 0`; `partial` se `0 < paid < total`; senão `closed` se `today >= closingDate`, `open` caso contrário. Gravado em cada escrita, mas a leitura sempre recalcula.

### 4.4 Pagamento de fatura (sem despesa duplicada)

`card.payInvoice({ bankId, competence, amountCents, paymentBankId?, paidAt, clientRequestId })`, em uma transação:
1. `ensureInvoice`; insere em `credit_card_payments` (`ON CONFLICT` no `clientRequestId` → devolve o resultado anterior, idempotente);
2. se `paymentBankId`: `adjustDebitBalanceById(tx, uid, paymentBankId, −amount)`;
3. recalcula `paidAmount`/`status`; se ficou `paid`, grava `totalAmount` e `paidAt` e marca `paid = true` nas despesas de crédito da fatura (mantém o filtro "Não pagas").

**Nenhuma linha em `expenses` é criada.** `card.deletePayment({ paymentId })` desfaz tudo (estorna o saldo e desmarca `paid` se a fatura deixar de estar paga).

Limite disponível = `creditLimit − Σ (total − pago)` de todas as faturas não pagas do cartão, incluindo parcelas futuras (o limite fica comprometido pelo total parcelado).

### 4.5 Migração `bank` (texto) → `bankId`

Progressiva, sem remover `bank`:
1. Fase 3 já grava `bankId` e faz backfill.
2. Leituras novas (`server/finance/*`, `card.*`) usam `bankId`; quando nulo, caem para `bank` comparando com `banks.name` (`resolveBankId(row, banksByName)`).
3. `expense.getByBank` ganha `bankId?` além de `bankName` (o app passa a usar `bankId`; `bankName` fica para apps antigos).
4. Remoção do texto: **fora deste plano**.

### 4.6 Importação de fatura em PDF

- **Biblioteca:** `unpdf` (ESM, build serverless do pdf.js, sem dependências nativas). Funciona com `esbuild --packages=external` porque fica em `node_modules` e é importada em tempo de execução. `pdf-parse@1` foi descartado (carrega arquivo de teste no import); `pdfjs-dist` direto exige configurar worker.
- **Cliente:** `expo-document-picker` (funciona em Android, iOS e Web) → base64 → `card.importPreview`. Limite de 5 MB validado nos dois lados.
- **Servidor** (`server/finance/pdf-import/`): `extractText` em memória → parser por emissor (`parsers/nubank.ts`, `parsers/generic.ts`, interface `InvoiceParser { canParse(text): boolean; parse(text): ParsedItem[] }`) → prévia `{ items: [{ date, description, amountCents, installment?: { n, m }, kind: 'purchase'|'refund'|'fee' , duplicateOf?: expenseId }], detectedCompetence, totalCents }`.
- **Nada é gravado nem logado**: sem `console.log` do texto/itens, sem gravar o arquivo; o buffer sai de escopo. Erros devolvem só mensagens genéricas ("Não foi possível ler o PDF").
- `card.importConfirm({ bankId, competence, items })`: cria despesas (compras/tarifas) e `card_credits` (estornos), com `clientId = 'pdf_' + sha256(userId|bankId|date|description|amountCents|ordem)` → dedupe pelo índice `(userId, clientId)` existente. Parcela `n/m` importada vira grupo pela regra 3.1. `source = 'import'`: `ALTER TYPE expense_source ADD VALUE IF NOT EXISTS 'import'` (aditivo) e atualizar `expenseSourceEnum`.

### Procedures (`server/card-router.ts`, router `card`)

`card.getSummaries({ month })`, `card.getInvoice({ bankId, competence })` (itens, créditos, pagamentos, datas, status), `card.listInvoices({ bankId, from, count })`, `card.payInvoice`, `card.deletePayment`, `card.addCredit`, `card.deleteCredit`, `card.importPreview`, `card.importConfirm`. Alterações: `bank.create`/`bank.updateLimits` (+closingDay/dueDay), `bank.getById` (filtro por usuário), `bank.transfer` (transação + ledger), `expense.getByBank` (+bankId).

### UI

`app/bank/[id].tsx` no modo crédito passa a mostrar a fatura da competência (abas por fatura, status, vencimento), botão "Pagar fatura" (conta de pagamento opcional, valor total ou parcial), "Adicionar estorno/crédito" e "Importar PDF". O ajuste de saldo feito no cliente desta tela não deve existir (o servidor aplica a regra `balanceApplied`); não pode haver desconto duplo.

### 4.7 Como foi implementado (Fase 4, entregue)

Arquivos: `server/finance/card.ts` (puras: `invoiceCompetence`, `invoiceDates`, `cycleDates`, `invoiceStatus`, `availableLimit`, `purchaseDateOf`, `computeInvoiceMonths`), `server/card-db.ts` (totais, faturas, pagamentos, créditos), `server/card-import.ts` (prévia e confirmação da importação), `server/card-router.ts`, `server/finance/pdf-import/{index,types,parsers/generic,parsers/nubank}.ts`, `hooks/use-cards.ts`, `components/card-invoice.tsx`, `lib/pick-pdf.ts` / `lib/pick-pdf.web.ts`. Ajustes em relação ao desenho acima (motivo na seção 13):

- **`invoiceMonth` gravado em todo caminho de escrita** por `refreshInvoiceMonths(db, userId, ids)` (`server/expense-rows.ts`): `create` (inclusive parcelas), `bulkCreate`, `generateInstallments`, `copyToNextMonth` e edições que mudam **data, conta ou tipo de pagamento** (`updateRowInTx`; editar só o nome não move a compra). Ocorrências de recorrência recebem a fatura na materialização (`occurrenceInvoiceMonth`). Parcela segue uma **âncora** (outra parcela do mesmo grupo e cartão com fatura definida): parcela k = fatura da âncora + (k − nÂncora). Sem âncora, a de menor número do lote é calculada pela data. Isso evita o erro de dia limitado (compra em 31/01, parcela de fevereiro com data 28/02). Data alterada à mão vale por si.
- A data da compra é o dia em **Brasília** (`purchaseDateOf`): `expenses.date` guarda o instante em UTC.
- `bank.updateLimits` com novo ciclo recalcula só as compras **não pagas** do cartão com `month >= mês atual` e que não vieram de importação (faturas passadas não mudam). Fechamento e vencimento são informados juntos e em dias diferentes.
- `credit_card_payments` ganhou `"balanceApplied"` (o pagamento só estorna o saldo na exclusão se de fato descontou; conta sem saldo definido não é alterada) e o índice `cc_payments_invoice_idx`. `card_credits` ganhou `"clientId"` com índice único parcial `(userId, clientId)` para deduplicar estornos importados.
- **Pagamento:** a linha da fatura é criada (e travada com `FOR UPDATE`) só nas escritas (pagamento, exclusão de pagamento, estorno); `getInvoice` não grava nada. Valor acima do restante é recusado; fatura sem valor a pagar também. `clientRequestId` repetido devolve o pagamento anterior com `duplicate: true`. Quando a fatura fica paga, as despesas dela são marcadas como pagas; quando deixa de estar paga numa escrita (pagamento excluído, estorno removido), todas as despesas da fatura são desmarcadas, inclusive as que o usuário tinha marcado uma a uma. Compra nova numa fatura já paga entra como não paga e a leitura passa a mostrar a fatura como parcial. Toda escrita que deixa a fatura paga (pagar o restante, estorno) marca como pagas as compras ainda não marcadas, mesmo que o status gravado já fosse `paid`. O `clientRequestId` é conferido de novo depois de travar a fatura, para que a mesma requisição enviada duas vezes em paralelo devolva o pagamento já gravado em vez de ser recusada.
- **Status:** `paid` quando algo foi pago e cobre o total (`paid > 0 && paid >= total`), então um estorno depois do pagamento total mantém a fatura paga.
- **Limite disponível:** faturas passadas **sem nenhum pagamento no app** não comprometem o limite (dados anteriores à Fase 4, quitados por fora); as parciais sim. Faturas negativas (estorno maior que as compras) não aumentam o limite.
- **Previsão:** `card.listInvoices` devolve `forecastCents` por competência, com as recorrências no crédito do cartão ainda não materializadas (`recurrenceForecast`, em `server/finance/materialize.ts` para evitar dependência circular).
- **bank.delete** de um cartão apaga as faturas, pagamentos e créditos dele (sem estornar as contas: o dinheiro de fato saiu); pagamentos de outros cartões feitos a partir da conta excluída passam a "pago por fora". `bank.create` religa pelo nome as despesas sem `bankId` (conta recriada) e há o backfill `2026-12-expenses-bankid-relink` (mesma regra, só nulos).
- `bank.getAll`/`getById` devolvem `closingDay`, `dueDay` e `balanceUpdatedAt`; as duas funções de `server/bank-balance.ts`, `bank.transfer` e `updateLimits` (saldo) gravam `balanceUpdatedAt`. `bank.transfer` continua em transação; não foi criado ledger (não há tabela para isso no plano).
- `expense.getByBank` aceita `bankId` (inclui as antigas sem id, pelo nome); `bankName` continua para apps antigos.
- **Importação:** `card.importPreview` é mutation (corpo JSON com o base64, sem `FormData`, compatível com o bloqueio de CSRF) e não grava nada. Cada item traz `duplicateOf: { kind: 'expense' | 'credit', id } | null` (mesmo `clientId` de importação anterior, ou lançamento do cartão com o mesmo valor e a mesma data, ou a mesma parcela n/m; estorno com o mesmo valor na fatura). A prévia devolve `importedTotalCents`, `statedTotalCents` (total impresso no PDF), `existingTotalCents`, `differenceCents` e `newItemsTotalCents`. `card.importConfirm` recebe os itens marcados com `occurrence` (ordem entre lançamentos idênticos, parte do `clientId`), grava `invoiceMonth` = competência do arquivo, parcela n/m com `month` = mês da compra + n − 1 e grupo pela regra da Fase 3, categoria `outro` por padrão, `source = 'import'`, sem mexer em saldo.
- Vencimento sem ano na linha: mês posterior ao do vencimento é do ano anterior. Valores são aceitos com ou sem ponto de milhar ("1.234,56" e "1234,56"). Linhas de pagamento da fatura anterior, saldos e totais são ignoradas.
- `shared/money.ts` ganhou `parseBRLCents` (o miolo de `parseBRL`).
- **UI:** no modo crédito, o mês navegado é a competência da fatura; o topo mostra "Limite disponível" e "Fatura". Painel com status, fechamento/vencimento ("Definir" quando faltam), compras, estornos, pago, restante, ações "Pagar fatura", "Estorno/crédito" e "Importar PDF", listas de estornos e pagamentos (excluir/desfazer em dois toques) e "Próximas faturas" com o valor previsto. Dia de fechamento e vencimento ficam no modal "Limite e datas". A Home ainda não usa `card.getSummaries` (fica para a revisão da Home nas fases 1/5).

---

## Fase 5: Planejamento

### 5.1 Estrutura `server/finance/`

| Arquivo | Conteúdo | DB? |
|---|---|---|
| `types.ts` | `FinanceSnapshot`, `ProjectionLine`, `ProjectionMonth`, `Alert`, `BudgetStatus` | não |
| `status.ts` | `expenseStatus`, regras do 0.3 | não |
| `income.ts` | `netSalaryFor`, `freedByDeductions`, `incomeFor` | não |
| `recurrence.ts` | `occurrencesFor`, `splitRecurrence` (pura) | não |
| `installments.ts` | `groupStatus`, `freedByInstallments` | não |
| `card.ts` | `invoiceCompetence`, `invoiceDates`, `invoiceTotal`, `invoiceStatus`, `availableLimit` | não |
| `budget.ts` | Fase 6 | não |
| `goals.ts` | Fase 7 | não |
| `projection.ts` | `projectMonths` | não |
| `alerts.ts` | `computeAlerts` | não |
| `scenario.ts` | Fase 8 `applyScenario` | não |
| `loader.ts` | `loadSnapshot(userId, from, to)`: **única** leitura de banco do serviço | sim |
| `materialize.ts`, `ownership.ts` (saldo: `server/bank-balance.ts`) | escritas e verificações | sim |
| `index.ts` | API pública: `getMonthSummary`, `getProjection`, `getAlerts`, `getDebts`, `simulate` (loader + funções puras) | via loader |

```ts
type FinanceSnapshot = {
  today: string;                          // "YYYY-MM-DD"
  banks: BankRow[];                       // com saldo, isCredit, limite, dias
  income: IncomeProfile | null; deductions: Deduction[];
  revenues: Revenue[]; revenueReceipts: RevenueReceipt[];
  incomeOverrides: Record<Competence, Cents>;
  expenses: ExpenseRow[];                 // meses [from − 1, to], já com bankId resolvido
  recurrences: Recurrence[]; skips: Set<string>;
  cardCredits: CardCredit[]; invoices: InvoiceRow[]; payments: PaymentRow[];
  budgets: ResolvedBudget[];              // Fase 6, por competência
  goals: Goal[]; contributions: Contribution[]; goalTargets: GoalTarget[];
};
type ProjectionLine = {
  source: 'salary'|'other_income'|'revenue'|'expense'|'recurrence'|'invoice'|'variable_budget'|'goal'|'benefit';
  refId: number | string | null; description: string;
  direction: 'in' | 'out'; amountCents: Cents; status: 'confirmado'|'previsto'|'estimado';
  date: string | null; simulated?: boolean;
};
type ProjectionMonth = {
  month: Competence; openingCents: Cents; inCents: Cents; outCents: Cents; closingCents: Cents;
  reservedForGoalsCents: Cents; freeCents: Cents;       // closing − reservado acumulado em metas
  restrictedBenefitCents: Cents; lines: ProjectionLine[];
  freedCents: Cents;                                    // valor liberado no mês (parcelas/consignados)
};
export function projectMonths(s: FinanceSnapshot, from: Competence, count: number): ProjectionMonth[]; // 1..36
```

### 5.2 Algoritmo de `projectMonths`

- `opening(primeiro mês)` = saldo real (Σ `debitBalance` de contas não-cartão com saldo). Se `from` ≠ mês atual, projeta desde o mês atual e descarta os meses anteriores a `from` (o mês atual é sempre a base).
- Mês corrente: só entram itens **não efetivos** (o saldo informado já reflete os efetivos). Meses futuros: tudo.
- Entradas: salário líquido (`previsto`; no mês corrente, efetivo se `salaryDay <= dia de hoje`; se `incomeOverride`, ele substitui salário + other), `other` (`previsto`), receitas (`recurring` → previsto/estimado se não houver `revenue_receipts`; `extra`/`extraordinary` → confirmado se não recebidas).
- Saídas, aplicando as regras anti-dupla-contagem:

| # | Regra |
|---|---|
| R1 | Despesa de crédito **nunca** entra individualmente: conta só pela fatura (`invoice`) na competência de vencimento, pelo valor `total − pago`. Recorrências de crédito somam na fatura prevista da competência. |
| R2 | Orçamento variável conta só o **saldo não utilizado**: `max(0, V(m) − gastoVariável(m))` (`estimado`). Despesas variáveis já lançadas contam por si (no débito) ou pela fatura (no crédito). |
| R3 | Recorrência materializada em `m` usa a linha da despesa; a regra é ignorada naquele mês (dedupe por `recurrenceId + month`). Meses em `skips` não geram nada. |
| R4 | Desconto em folha nunca é saída; só ajusta o líquido (2.2). |
| R5 | Benefício restrito (`vale`, `revenues.isRestricted`) e despesas com `paidWithBenefit` ficam fora do fluxo bancário; vão para `restrictedBenefitCents`. |
| R6 | Pagamento de fatura, transferência entre contas e aporte em meta **não** são consumo. Aporte reduz `freeCents`, não `closingCents` (o dinheiro continua no patrimônio). |
| R7 | Despesa sem conta (dinheiro, empréstimo) entra como saída normal, sem conta associada. |
| R8 | Ganhos Uber ficam fora da projeção nesta versão (registrado como pendência). |

- `closing = opening + in − out`; `opening(m+1) = closing(m)`.

### 5.3 Alertas (`computeAlerts(s, months)`)

`{ code, severity: 'info'|'warning'|'danger', month?, refId?, message, amountCents? }`. Códigos: `negative_balance` (closing < 0 em algum mês), `low_free_balance` (free < margem de segurança), `invoice_due_soon` (vence em ≤ 5 dias e não paga), `card_limit_high` (uso ≥ 90%), `variable_budget_exceeded`, `category_budget_exceeded`, `deduction_end_pending`, `installment_ending` (grupo termina no mês; mostra o valor liberado), `goal_behind`, `expenses_without_account`, `balance_stale` (`balanceUpdatedAt` > 30 dias), `possible_duplicate_installments`. Mensagens em português, prontas para a UI.

### Procedures (`server/planning-router.ts`, router `planning`)

`planning.getMonthSummary({ month })`, `planning.getProjection({ from?: Competence, months: z.number().int().min(1).max(36) })`, `planning.getAlerts({ month? })`, `planning.getDebts()`.

### UI

Nova tela `app/planning.tsx` (menu lateral "Planejamento"): seletor 3/6/12/24/36 meses, gráfico de barras do saldo previsto (reutilizar o componente de barras do Histórico), lista por mês com linhas agrupadas por status, eventos de valor liberado, alertas.

### 5.4 Como foi implementado (Fase 5, entregue)

Arquivos: `server/finance/projection.ts` (puras: `realBalanceCents`, `projectMonths`, `cashPosition`, `currentBudgetStatus`), `server/finance/alerts.ts` (`computeAlerts`), tipos `FinanceSnapshot`/`ProjectionLine`/`ProjectionMonth`/`Alert` e auxiliares em `server/finance/types.ts`, `plannedContributions`/`reservedNowCents` em `server/finance/goals.ts`, `recurrenceDebts`/`debtsAt` em `server/finance/installments.ts`, `loadRecurrenceSkips`/`loadRecurrenceActivity` em `server/finance/loader.ts`, `server/planning-db.ts` (`loadSnapshot`, `getProjection`, `getAlerts`, `getBudgetStatus`), `server/planning-router.ts`, `hooks/use-planning.ts`, `components/projection-chart.tsx`, `components/ui/section.tsx` (peças `SectionLabel`/`Card` extraídas das telas de renda, dívidas, metas e Configurações), `app/planning.tsx`. Sem mudança de schema. Ajustes em relação ao desenho acima (motivo na seção 13):

- **`loadSnapshot` fica em `server/planning-db.ts`**, não em `loader.ts`: ele reaproveita `card-db.listInvoices`/`cardAvailableLimit` (faturas e previsão das recorrências no crédito), `budget-db.loadResolvedBudgets` e os loaders de `goal-db`, que por sua vez importam `finance/loader.ts`; no `loader.ts` isso criaria ciclo de módulos. Continua sendo a única leitura do serviço; as funções de `finance/` são puras.
- **Snapshot:** contas (saldo, cartão = `isCredit` ou com limite, limite disponível, `balanceUpdatedAt`), renda, descontos, receitas e recebimentos, `incomeOverride` por mês, despesas de `mês atual − 2` até o fim do período (no mínimo o mês seguinte) com `onCard` (mesma regra de `cardExpensesWhere`), recorrências e pulos, parcelas dos parcelamentos que terminam no mês anterior ou depois (todas as competências: saldo devedor e o valor liberado já no mês atual; os terminados ficam fora do alerta de duplicidade), faturas por cartão e competência (`total − pago` + `forecastCents`), orçamento resolvido por mês e metas. `projectMonths` recusa período maior que o snapshot.
- **Linhas:** salário líquido e outras rendas (`previsto`; no mês atual só antes do dia do salário, sem dia = já recebido) ou o valor específico do mês; receitas não recebidas e não restritas com o status de `revenueOccurrencesFor`; despesas fora do cartão com status `confirmado` (0.3); fatura `confirmado` (restante) e "recorrências a lançar" `previsto` (previsão); recorrências não lançadas fora do cartão (`previsto`/`estimado`, mesmo com o dia já passado, como no limite seguro); orçamento variável não usado (`estimado`). Parcelas são despesas materializadas e entram como despesa (descrição "Nome (n/N)") ou pela fatura.
- **R2:** o gasto variável do mês inclui as recorrências variáveis ainda não lançadas, para a regra não contar duas vezes. O restante do orçamento conta no próprio mês, mesmo que seja gasto no crédito (simplificação; a fatura viria no mês seguinte).
- **Aportes em metas:** `plannedContributions` simula mês a mês o que falta da meta mensal (cada aporte previsto entra no guardado do mês seguinte, então a meta automática não cresce). Linhas `goal` ficam em `lines`, mas fora de `inCents`/`outCents` (R6); `reservedForGoalsCents` = guardado hoje + aportes previstos acumulados; `freeCents = closing − reservado`.
- **Campos a mais em `ProjectionMonth`:** `netCents` (o que move o saldo), `resultCents` (resultado do mês inteiro: no mês atual soma o `effective`, o que já aconteceu e está no saldo), `goalContributionsCents`, `freed` (eventos: parcelamento, recorrência com término e desconto em folha que terminaram no mês anterior), `debtRemainingCents` (`debtsAt(m + 1)`: assume pagas as parcelas do mês), `byStatus`, `effective`, `deficit` (`resultCents < 0`) e `negative` (`closing < 0`).
- **Limite seguro (Fase 6) lê a projeção:** `cashPosition` soma as linhas do mês atual (entradas sem as estimadas, saídas sem o orçamento variável, metas à parte). `pendingInflows`/`pendingOutflows` e `goal-db.goalsCashForMonth` foram removidos; `getBudgetStatus` passou de `budget-db` para `planning-db` (mesmo resultado, uma regra só).
- **Procedures:** `planning.getProjection({ from?, months })` devolve `{ today, currentMonth, from, hasBalance, realBalanceCents, months, alerts, summary }` (a tela faz uma chamada só); `from` anterior ao mês atual vira o atual e precisa estar nos próximos 36 meses. `planning.getAlerts({ month? })` usa 12 meses; com `month`, devolve os daquele mês e os sem mês. `planning.getDebts` usa `debtsAt`. **`getMonthSummary` não foi criado**: é da Fase 1 (Home) e deve ser montado sobre `loadSnapshot` + `projectMonths(s, mês, 1)` + `currentBudgetStatus`.
- **Alertas:** os da 5.3, mais `deficit_months` (meses com resultado negativo), `debt_ending` (fim de empréstimo/recorrência com término ou desconto em folha; `installment_ending` fica para parcelamentos) e `goal_overallocated` (7.3). `expenses_without_account` **não** foi criado: despesa sem conta (dinheiro, empréstimo) é caso legítimo. `low_free_balance` usa a margem de segurança do orçamento; sem margem, avisa quando o saldo não cobre o guardado em metas. Ordem: gravidade, depois mês.
- **UI:** menu lateral "Planejamento" → `app/planning.tsx`: horizonte 3/6/12/24/36 meses (padrão 12), resumo, alertas (4 + "Ver todos"), gráfico de barras do resultado mensal com a linha do saldo acumulado e gráfico de área do saldo devedor (react-native-svg, funciona na Web; o componente de barras do Histórico é feito de `View`s e não serve para valores negativos), legenda dos status e cartões por mês que expandem as linhas por status, aportes, valor liberado e benefício. Mutações de despesa, renda, conta, fatura, meta e orçamento invalidam `planning`.
- **Limitações conhecidas:** fatura do mês atual vencida e sem pagamento registrado no app conta como saída (conservador, igual ao limite seguro); ganhos Uber fora (R8); receitas não recebidas de meses passados não entram.

---

## Fase 6: Orçamento

### 6.1 Dados

```sql
CREATE TABLE IF NOT EXISTS budget_defaults (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL UNIQUE,
  "totalBudget" numeric(12,2),
  "variableBudget" numeric(12,2),
  "safetyMargin" numeric(12,2) NOT NULL DEFAULT 0,
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS category_budget_defaults (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  category varchar(100) NOT NULL,
  amount numeric(12,2) NOT NULL,
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS cat_budget_defaults_user_cat_idx ON category_budget_defaults ("userId", category);
ALTER TABLE budgets ADD COLUMN IF NOT EXISTS "variableBudget" numeric(12,2);   -- NULL = usa o padrão
```

Resolução para a competência `m` (`resolveBudget(m, defaults, monthRow, catDefaults, catMonth)`):
- total: `budgets.totalBudget` do mês se a linha existe **e** `> 0`; senão o padrão. (A linha de `budgets` também é criada por `incomeOverride` com `totalBudget = 0`, por isso 0 significa "não definido".)
- variável: `budgets.variableBudget` se não nulo; senão o padrão.
- por categoria: a linha do mês para aquela categoria, se existir; senão o padrão.
- `updateCategories` (por mês) passa a gravar só ajustes do mês. Não apagar padrões.

Backfill `runOnce('2026-12-budget-defaults')`: para cada usuário sem `budget_defaults`, copiar o `totalBudget` (>0) do mês mais recente e as `category_budgets` desse mês como padrão. Hoje o orçamento "some" ao virar o mês; isso corrige.

### 6.2 Fórmulas (`server/finance/budget.ts`)

Para a competência corrente `m`, hoje `d`, `D = daysInMonth(m)`, dias restantes `r = D − d + 1` (meses futuros: `r = D`):

```
V  = orçamento variável resolvido
S  = Σ despesas expenseType='variable' do mês (débito, crédito e sem conta; exceto paidWithBenefit)
restanteVariavel = max(0, V − S)
caixaDisponivel  = saldoReal + entradasPendentes(m) − saídasPendentes(m) sem a linha variable_budget
                   − aportesDeMetaPlanejados(m) − margemSeguranca
limiteSeguro     = V definido ? max(0, min(restanteVariavel, caixaDisponivel)) : max(0, caixaDisponivel)
limiteDiario     = floor(limiteSeguro / r)
limiteSemanal    = limiteDiario × min(7, r)
excedido         = S > V
```

```ts
type BudgetStatus = {
  totalBudgetCents: Cents | null; variableBudgetCents: Cents | null; variableSpentCents: Cents;
  variableRemainingCents: Cents; safeToSpendCents: Cents; dailyLimitCents: Cents; weeklyLimitCents: Cents;
  daysRemaining: number; exceeded: boolean;
  categories: { category: string; budgetCents: Cents | null; spentCents: Cents; remainingCents: Cents; source: 'month' | 'default' }[];
};
```

### Procedures (router `budget`, estendido)

`budget.get` (inalterada; devolve também o resolvido), `budget.getStatus({ month })` → `BudgetStatus`, `budget.getDefaults()`, `budget.updateDefaults({ totalBudgetCents?, variableBudgetCents?, safetyMarginCents?, categories?: {category, amountCents}[] })`, `budget.updateMonth({ month, totalBudgetCents?, variableBudgetCents?, categories? })`. As antigas `updateTotal`/`updateCategories` continuam funcionando para apps antigos.

### UI

Configurações → "Orçamento": "Padrão (todo mês)" e "Ajuste deste mês", campo "Orçamento de gastos variáveis" e "Margem de segurança". Categorias mostra origem (padrão/ajuste). Home card 3 usa `BudgetStatus`.

### 6.3 Como foi implementado (Fase 6, entregue)

Arquivos: `server/finance/budget.ts` (puras: `resolveBudget`, `daysRemaining`, `pendingInflows`, `pendingOutflows`, `budgetStatus`), `server/finance/status.ts` (`expenseStatus`, regra 0.3), tipos `ResolvedBudget`/`CashPosition`/`BudgetStatus` em `server/finance/types.ts`, `server/budget-db.ts` (leitura e escritas), `server/budget-router.ts`, `hooks/use-budget.ts`. Schema e backfill `2026-12-budget-defaults` como em 6.1. Ajustes em relação ao desenho acima (motivo na seção 13):

- **(Superado pela Fase 5, ver 5.4: o caixa do mês atual agora vem de `projectMonths`/`cashPosition`.)** Na entrega da Fase 6 a projeção ainda não existia (`projection.ts`/`loader.loadSnapshot`). As entradas e saídas pendentes do mês corrente são calculadas por `pendingInflows`/`pendingOutflows` em `budget.ts`, com as mesmas regras da 5.2 para o mês corrente (R1 crédito só pela fatura, R3 recorrência materializada não duplica, R4 desconto em folha não é saída, R5 benefício fora, R7 despesa sem conta é saída normal). Quando `projectMonths` existir, ele deve reutilizar essas funções (ou o limite seguro passa a ler a linha do mês corrente da projeção) para que os dois cálculos não divirjam.
- **Entradas pendentes:** renda fixa (override do mês, ou líquido + outras) só enquanto o dia do salário não chegou; sem `salaryDay`, considera recebida. Receitas não recebidas e não restritas com status `confirmado`/`previsto`; as `estimado` ficam de fora (limite conservador). Vale nunca entra.
- **Saídas pendentes:** despesas do mês com status `confirmado` (exceto `paidWithBenefit`); crédito de cartão só pela fatura que **vence** no mês (`total − pago` + `forecastCents` de `card.listInvoices`); recorrências fora de cartão ainda não lançadas e não puladas, mesmo com o dia já passado. Crédito sem cartão cadastrado é tratado como despesa comum.
- **Aportes de meta:** `plannedGoalsCents = 0` até a Fase 7, que deve preencher esse campo em `loadCashPosition`.
- **Caixa só no mês corrente:** mês futuro não tem saldo projetado (sem Fase 5), então o limite usa só o orçamento variável (`safeBasis = 'budget'`); mês passado devolve `safeBasis = 'closed'` e zeros. Sem nenhuma conta com saldo informado, o caixa é `null`. `BudgetStatus` ganhou campos aditivos: `month`, `totalSource`, `totalSpentCents`, `totalRemainingCents`, `fixedSpentCents`, `variableSource`, `safetyMarginCents`, `cashAvailableCents`, `cash` (detalhe do cálculo), `safeBasis` e `exceeded` por categoria. `source` da categoria é `null` quando ela só tem gasto, sem limite.
- **Gasto por categoria e total** somam todas as despesas do mês (`expenses.month`), como a tela de Categorias; o gasto variável (S) exclui `paidWithBenefit`. Despesa sem `expenseType` conta como compromisso fixo.
- **Margem de segurança** só existe no padrão (`budget_defaults.safetyMargin`), não por mês.
- **Escritas:** `updateDefaults` e `updateMonth` mexem só nos campos enviados. `null` remove: no padrão, sem limite; no mês, volta a usar o padrão (total grava 0 para preservar o `incomeOverride` da linha; variável grava NULL; categoria apaga a linha do mês). No padrão, categoria com 0 também sai. Categorias são gravadas uma a uma (upsert), não substituem o conjunto. Valores limitados a `numeric(10,2)` (colunas antigas de `budgets`). `budget.get` devolve `resolved` além das linhas do mês; `updateTotal`/`updateCategories` seguem gravando só o mês.
- **Backfill:** total do mês mais recente com `totalBudget > 0`; categorias do mês mais recente que tem alguma categoria com valor > 0 (podem ser meses diferentes). Só para quem ainda não tem padrão.
- **UI:** Configurações → "Orçamento" alterna entre "Padrão (todo mês)" e "Ajuste de <mês>"; no ajuste, campo vazio usa o padrão, mostrado como dica abaixo do rótulo. Categorias ganhou o resumo "Limite seguro para gastar" (por dia, por semana, como foi calculado), gastos variáveis × orçamento, compromissos fixos e limite total; cada categoria mostra a origem do limite (padrão ou ajuste do mês). `useExpenses` deixou de expor `budget`/`categoryBudgets`/`updateBudget`/`updateCategoryBudgets` (substituídos por `useBudget`). A Home ainda não tem o card 3 (Fase 1 não implementada).
- **Revisão:** Configurações envia só os campos que o usuário editou (`lib/budget-form.ts`) e não salva enquanto o padrão/ajuste não carregou (antes, salvar com a tela ainda vazia apagava o padrão). O assistente (`assistant.chat`) usa o orçamento resolvido, não só a linha do mês. Mudanças de saldo de conta (salvar saldo, criar/excluir conta, transferência) também invalidam `budget.getStatus`.

---

## Fase 7: Metas

### 7.1 Dados

```sql
CREATE TABLE IF NOT EXISTS financial_goals (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  name varchar(120) NOT NULL,
  "targetAmount" numeric(12,2) NOT NULL,
  "targetMonth" varchar(7),
  "bankId" integer,                       -- conta onde o dinheiro da meta fica (opcional)
  priority smallint NOT NULL DEFAULT 0,
  status varchar(10) NOT NULL DEFAULT 'active',   -- 'active' | 'paused' | 'done' | 'cancelled'
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS financial_goals_user_idx ON financial_goals ("userId");

CREATE TABLE IF NOT EXISTS goal_contributions (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  "goalId" integer NOT NULL,
  amount numeric(12,2) NOT NULL,          -- > 0 aporte; < 0 resgate
  competence varchar(7) NOT NULL,
  date date NOT NULL,
  "fromBankId" integer,
  "toBankId" integer,
  note varchar(255),
  "clientRequestId" varchar(64) NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS goal_contrib_user_req_idx ON goal_contributions ("userId","clientRequestId");
CREATE INDEX IF NOT EXISTS goal_contrib_goal_idx ON goal_contributions ("goalId");

CREATE TABLE IF NOT EXISTS goal_monthly_targets (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  "goalId" integer NOT NULL,
  competence varchar(7) NOT NULL,
  amount numeric(12,2) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS goal_targets_goal_comp_idx ON goal_monthly_targets ("goalId", competence);
```

### 7.2 Regras

- **Aporte é transferência, não consumo.** Não aparece em despesas, categorias, orçamento nem histórico de gastos. Na projeção, reduz `freeCents` (R6).
- Se `fromBankId` e `toBankId` forem contas diferentes, o aporte move saldo (`adjustDebitBalanceById` nas duas, na mesma transação, como `bank.transfer`). Se não, é só reserva (o dinheiro fica na mesma conta, marcado para a meta).
- **Um mesmo saldo não pode estar em duas metas.** Invariantes verificados em transação, com `SELECT ... FOR UPDATE` nas contas envolvidas:
  - por conta: `Σ guardado das metas com bankId = X  ≤  debitBalance(X)`;
  - global: `Σ guardado de todas as metas  ≤  Σ saldos positivos das contas`;
  - cada aporte pertence a exatamente uma meta; resgate não pode passar do guardado.
  - Quando o saldo de uma conta cai abaixo do reservado (ex.: atualização manual), não bloquear: gerar alerta `goal_overallocated`.
- `saved(goal) = Σ contributions.amount`.
- Meta mensal na competência `m`: `goal_monthly_targets` se existir; senão `ceil((target − saved) / max(1, monthDiff(m, targetMonth) + 1))` em centavos (sem `targetMonth`: sem meta mensal automática).
- `goalProgress(goal, contributions, targets, m)` → `{ savedCents, remainingCents, monthTargetCents, monthContributedCents, onTrack }`. `onTrack = false` gera `goal_behind`.

### Procedures (`server/goal-router.ts`, router `goal`)

`goal.list()`, `goal.get({ id })`, `goal.upsert({ id?, name, targetAmountCents, targetMonth?, bankId?, priority, status })`, `goal.delete({ id })` (só sem aportes; senão `status = 'cancelled'`), `goal.contribute({ goalId, amountCents, date, fromBankId?, toBankId?, note?, clientRequestId })`, `goal.deleteContribution({ id })`, `goal.setMonthlyTarget({ goalId, competence, amountCents | null })`.

### UI

Tela `app/goals.tsx` (menu lateral "Metas"): lista com progresso, detalhe com aportes e metas mensais, modal "Guardar dinheiro"/"Resgatar".

### 7.3 Como foi implementado (Fase 7, entregue)

Arquivos: `server/finance/goals.ts` (puras: `savedCents`, `monthTarget`, `goalPace`, `goalProgress`, `monthTargetSchedule`, `holdsReserve`, `allocationSummary`, `allocationViolation`), tipos `Goal`/`Contribution`/`GoalTarget`/`GoalProgress` em `server/finance/types.ts`, `server/goal-db.ts` (leitura e escritas), `server/goal-router.ts` (router `goal`), `hooks/use-goals.ts`, `app/goals.tsx`, `components/ui/sheet-form.tsx` (peças de formulário em folha extraídas da fatura do cartão e reutilizadas). Ajustes em relação ao desenho acima (motivo na seção 13):

- **Colunas a mais em `financial_goals`** (aditivas, `ADD COLUMN IF NOT EXISTS`): `kind varchar(20) NOT NULL DEFAULT 'other'` (`car`/`travel`/`emergency`/`other`), `icon varchar(40)` (nome do MaterialIcons), `"initialAmount" numeric(12,2) NOT NULL DEFAULT 0` (valor já guardado ao criar) e `"plannedMonthly" numeric(12,2)` (aporte mensal planejado). Data limite continua `targetMonth` (competência).
- **Guardado** = `initialAmount + Σ goal_contributions.amount`. O valor inicial reserva saldo como um aporte (é validado em `upsert`).
- **Reserva:** só metas `active`/`paused` reservam. `done`/`cancelled` liberam a reserva (o histórico fica). Aporte em meta concluída/cancelada é recusado; resgate é sempre permitido até o guardado. Reativar uma meta é validado.
- **Alocação exclusiva** (`allocationViolation(antes, depois)`): por conta (Σ guardado das metas com `bankId = X` ≤ saldo de X; conta sem saldo informado conta como 0) e global (Σ guardado ≤ Σ saldos positivos de contas não-cartão). Só recusa o que **piora** a situação: se o saldo caiu abaixo do reservado por fora, resgatar/reduzir continua permitido e `goal.list` devolve `allocation.overallocated` (base do alerta `goal_overallocated` da Fase 5). Toda escrita roda em transação com `pg_advisory_xact_lock(7007, userId)` e as contas do usuário travadas com `FOR UPDATE`, então dois aportes em paralelo não usam o mesmo saldo.
- **Movimento de saldo:** a conta da meta é sempre uma das pontas. Aporte com `fromBankId` diferente da conta da meta transfere origem → conta da meta; resgate com `toBankId` diferente transfere conta da meta → destino (`adjustDebitBalanceById` nas duas, mesma transação; as duas precisam ter saldo informado e a origem saldo suficiente). Sem duas contas diferentes é só reserva. `fromBankId`/`toBankId` só ficam gravados quando houve transferência; excluir o lançamento a desfaz, mas só se as duas contas ainda existirem com saldo informado (desfazer uma ponta só criaria ou sumiria com dinheiro). Resgate com transferência e exclusão de lançamento são validados pela alocação mesmo em meta concluída/cancelada, porque tiram saldo de uma conta que pode estar reservada para outra meta.
- **Meta mensal** na competência `m`: `goal_monthly_targets` > `plannedMonthly` (limitado ao que falta) > automática `ceil(falta / (monthDiff(m, targetMonth) + 1))`, onde "falta" usa o guardado **antes** de `m` (a meta do mês não encolhe conforme o usuário aporta). Depois da data limite, tudo o que falta. Só metas ativas.
- **Progresso x projeção:** `percent` = guardado ÷ alvo (real). Projeção pelo ritmo: aporte planejado, ou média líquida dos 3 meses anteriores; no mês corrente entra o que falta do ritmo. Devolve `projectedMonth`, `meetsDeadline` e `requiredMonthlyCents` (aporte necessário para a data limite). `onTrack = meetsDeadline` só para metas ativas com data limite (senão `null`); sem ritmo e com data limite, `false`.
- **Limite seguro (Fase 6):** `CashPosition` ganhou `reservedGoalsCents` (guardado em metas ativas/pausadas, que está no saldo mas não é para gastar) e `plannedGoalsCents` passou a ser o aporte que falta no mês (meta mensal − aportado). `caixa = saldo + entradas − saídas − reservado − aporte que falta − margem`.
- **Procedures:** como no desenho, mais `goal.list({ month? })`/`goal.get({ id, month? })` devolvendo `progress` por meta, `allocation` (disponível, reservado, livre, contas superalocadas), e no `get` os lançamentos, as metas mensais definidas e a agenda dos próximos 6 meses. `goal.contribute` é idempotente por `clientRequestId` (devolve `duplicate: true`). `goal.delete` sem aportes apaga a meta e as metas mensais; com aportes, cancela.
- **Outros:** `bank.delete` desvincula as metas da conta (a reserva passa a ser só global); `profile.deleteAccount` apaga as três tabelas. Aporte nunca vira linha em `expenses`, então não aparece em despesas, categorias, orçamento, histórico nem exportação.
- **UI:** menu lateral "Metas" → `app/goals.tsx`: resumo "Saldo nas contas / Guardado em metas / Livre" com aviso de superalocação; cards com ícone, progresso real, meta do mês e previsão de conclusão; detalhe com "Guardar dinheiro"/"Resgatar", metas mensais (toque para definir o valor do mês; vazio volta à automática), lançamentos (excluir com dois toques) e editar/excluir. Valores aceitam vírgula (`parseBRLCents`). A Home ainda não tem o card de metas (Fase 1 não implementada).

---

## Fase 8: Simulador

Reutiliza **exatamente** o mesmo `projectMonths` sobre um snapshot modificado em memória. Nada é persistido.

```ts
type Scenario = {
  purchases?: { description: string; amountCents: Cents; installments: number; bankId?: number; paymentType?: 'debit'|'credit'; date: string }[];
  extraExpenses?: { description: string; amountCents: Cents; month: Competence; recurringUntil?: Competence }[];
  extraIncomes?: { description: string; amountCents: Cents; month: Competence; recurringUntil?: Competence }[];
  removeRecurrenceIds?: number[];
  payOffInstallmentGroupIds?: string[];           // quitação antecipada
  salaryChangeCents?: { fromMonth: Competence; netCents: Cents };
  variableBudgetCents?: Cents;
};
// server/finance/scenario.ts
export function applyScenario(s: FinanceSnapshot, sc: Scenario): FinanceSnapshot;   // pura, não muta s; linhas novas com simulated: true
```

`simulation.run({ months: 1..36, scenario })` → `{ baseline: ProjectionMonth[], simulated: ProjectionMonth[], diff: { month, closingDeltaCents, freeDeltaCents }[], alertsAdded: Alert[], verdict: 'ok' | 'tight' | 'negative' }`.
- `negative`: algum `closing < 0` no simulado; `tight`: algum `free < safetyMargin`; senão `ok`.
- Implementada como `.mutation` **sem efeitos colaterais** (o input pode ser grande demais para GET). Documentar no código. `ownership` é verificado para `bankId`/`recurrenceId`/grupos citados.
- Compras no crédito usam `invoiceCompetence` do cartão (R1).

UI: tela `app/simulator.tsx` ("Posso comprar?"): valor, parcelas, cartão/conta, data; resultado com gráfico baseline × simulado e veredito.

### 8.1 Como foi implementado (Fase 8, entregue)

Arquivos: `server/finance/scenario.ts` (puras: `planPurchase`, `priceInstallmentCents`, `applyScenario`, `compareScenario`, `verdictOf`, `monthsToCover`, `lastAffectedMonth`), `server/planning-db.ts#simulatePurchase` (snapshot + projeção com e sem a compra), `server/simulation-router.ts` (router `simulation`), `hooks/use-simulation.ts`, `app/simulator.tsx`, `ComparisonChart` em `components/projection-chart.tsx`, `TextField` em `components/ui/sheet-form.tsx` (extraído das metas). Sem mudança de schema. Ajustes em relação ao desenho acima (motivo na seção 13):

- **Escopo do `Scenario`:** só `purchases` (o pedido da fase). `extraExpenses`, `extraIncomes`, `removeRecurrenceIds`, `payOffInstallmentGroupIds`, `salaryChangeCents` e `variableBudgetCents` ficam para quando houver uso (Fase 9 ou depois); `applyScenario` recebe planos já calculados (`PurchasePlan`).
- **Compra:** `{ description, category, amountCents, installments (1..120), bankId?, paymentType?, interestBps? (0..2000 = até 20% a.m.), firstMonth? }`. Em vez de `date`, a **competência da 1ª parcela** (padrão: mês atual, até 35 meses à frente); a data da compra é o dia de hoje naquele mês (`occurrenceDate`). Sem conta = dinheiro/empréstimo; `credit` exige cartão; conta que também é cartão escolhe débito ou crédito (padrão crédito).
- **Juros:** tabela Price, parcela arredondada ao centavo e total = parcela × n (gravado como `perInstallment`); sem juros, `splitInstallments` (gravado como `total`). O mesmo `PurchasePlan` é projetado e gravado.
- **Fatura:** 1ª parcela por `invoiceCompetence(data, fechamento, vencimento)`, as demais mês a mês (mesma regra de `computeInvoiceMonths`); cartão sem ciclo = mês da despesa. `SnapshotBank` ganhou `closingDay`/`dueDay`; `SnapshotInvoice.simulatedCents` vira a linha "Fatura X: compra simulada" (`simulated: true`). O total compromete o limite disponível.
- **Fora do cartão:** a parcela simulada vira `SnapshotExpense` com `simulated: true`, sempre `confirmado` (nunca efetiva, mesmo hoje), e entra nos parcelamentos (saldo devedor e valor liberado). Exceção (revisão): débito numa conta com saldo informado espelha a confirmação, que desconta a 1ª parcela do saldo na hora (`createExpense`, regra 0.7) mesmo com a 1ª parcela num mês futuro: no snapshot simulado o saldo da conta já cai e a parcela fica `balanceApplied` (efetiva); `purchaseOutCents` a mostra no mês atual. Sem isso a simulação mostrava o dinheiro saindo só no mês da parcela, e a projeção depois de confirmar, já no mês atual.
- **Validação:** cada parcela precisa ter pelo menos R$ 0,01 (valor ≥ número de parcelas) e no máximo `MAX_EXPENSE_CENTS` (numeric(10,2) de `expenses.value`; com juros a parcela pode passar do valor à vista). O app manda `firstMonth` só quando não é o mês atual, para o servidor usar o mês dele (fuso de São Paulo).
- **`simulation.run({ months?, purchase })`:** `.mutation` sem efeitos colaterais; o horizonte cresce até a última parcela/fatura (máx. 36; `coversAllInstallments`). Devolve `{ purchase, baseline, simulated, diff (com purchaseOutCents, belowMargin), verdict, baselineVerdict, budgetImpact, goalImpact, alertsAdded, hasBalance, realBalanceCents }`.
- **Alertas novos:** `computeAlerts` com e sem a compra (só os que surgem ou mudam), sem os de orçamento do mês atual, mais `card_limit_insufficient`, `purchase_over_budget` (orçamento total ou da categoria em cada mês de parcela, contando despesas lançadas + recorrências a lançar) e `goal_delayed` (o saldo livre fica negativo antes do que ficaria sem a compra).
- **Veredito:** `negative` se algum saldo final < 0; `tight` se algum livre < margem de segurança do mês; senão `ok`. `baselineVerdict` mostra quando o problema já existia.
- **`simulation.confirmPurchase({ clientRequestId, purchase })`:** recalcula o plano e chama `createExpense` (parcelado com `installments`) com `clientId = "sim:<clientRequestId>"`. `createExpense` passou a ser idempotente por `clientId`: trava `pg_advisory_xact_lock(7010, userId)` e devolve a já criada (`duplicate: true`), sem descontar saldo de novo.
- **UI:** `app/simulator.tsx`, acessível pela Home (cartão "Posso comprar?" abaixo das ações rápidas e menu lateral) e pelo Planejamento (botão no cabeçalho). Resultado: veredito, a compra (parcela, total, juros, primeira fatura), "O que muda", gráfico sem × com a compra, mês a mês, orçamento e metas; confirmar só aparece com o resultado da simulação atual.

---

## Fase 9: Assistente

### 9.1 Provedor configurável

`server/_core/env.ts` ganha (com fallback para as atuais):

```
ASSISTANT_API_URL   -> padrão https://api.openai.com (base OpenAI-compatível); só vale com ASSISTANT_API_KEY
ASSISTANT_API_KEY   -> fallback BUILT_IN_FORGE_API_KEY
ASSISTANT_MODEL     -> padrão "gpt-4o-mini" (sem ASSISTANT_API_KEY: BUILT_IN_FORGE_MODEL)
# Chave e endereço vêm sempre do mesmo conjunto: sem ASSISTANT_API_KEY, usa
# BUILT_IN_FORGE_API_KEY + BUILT_IN_FORGE_API_URL (padrão https://forge.manus.im).
ASSISTANT_MAX_TOKENS (padrão 1024)
```

`invokeLLM` recebe `opts?: { apiUrl, apiKey, model, maxTokens }`. O campo não padrão `thinking` só é enviado se `ASSISTANT_SEND_THINKING=true` (provedores OpenAI rejeitam ou ignoram). Corrigir a mensagem de `assertApiKey`. Sem chave configurada, `assistant.chat` devolve erro amigável ("Assistente indisponível no momento").

### 9.2 Tools (somente leitura)

`server/assistant/tools.ts`: cada tool = `{ definition: Tool, input: zodSchema, run(userId, args, today) }`. Os argumentos são validados com zod; **`userId` vem sempre de `ctx.user.id`, nunca dos argumentos**. Todas chamam `server/finance/index.ts`.

| Tool | Args | Chama |
|---|---|---|
| `get_month_summary` | `month?` | `getMonthSummary` |
| `get_projection` | `months` (1..36) | `getProjection` |
| `get_alerts` | `month?` | `getAlerts` |
| `get_budget_status` | `month?` | `budget.getStatus` (serviço) |
| `list_expenses` | `month`, `category?`, `bankName?`, `limit ≤ 50` | loader |
| `get_card_invoices` | `bankName?`, `month?` | `card` (serviço) |
| `get_debts` | — | `getDebts` |
| `get_goals` | — | `goals` (serviço) |
| `simulate_purchase` | `amount` (reais, string "1.500,50" ou número), `installments`, `bankName?`, `date?` | `simulate` |

Resultados em JSON com `*Cents` e o texto formatado (`formatBRL(fromCents(c))`) lado a lado, para o modelo não fazer contas.

### 9.3 Fluxo

`assistant.chat({ messages })` (o `month` atual vira opcional): loop de no máximo 5 rodadas de `tool_calls` → executa → devolve `role: 'tool'` → resposta final. Prompt de sistema curto, em português, com a data de hoje, a regra "use as ferramentas para qualquer número; não invente valores" e a regra "você não altera dados". **Sem escrita automática**: nenhuma tool muta dados. Se o usuário pedir para lançar algo, a resposta pode incluir `suggestedAction: { type: 'create_expense', draft }`, que o app abre no formulário já preenchido para o usuário confirmar.

Limites: 20 mensagens por conversa, 8 000 caracteres por mensagem, rate limit em memória de 30 chamadas/hora por usuário. Não logar conteúdo de mensagens nem resultados de tools.

UI: `app/(tabs)/assistant.tsx` deixa de ser placeholder: chat com histórico local (estado da tela), sugestões rápidas ("Quanto posso gastar hoje?", "Posso comprar algo de R$ 2.000 em 10x?").

### 9.4 Como foi implementado (Fase 9, entregue)

Arquivos: `server/assistant/tools.ts` (ferramentas, `runTool`, `present`, `TOOL_DEFINITIONS`), `server/assistant/chat.ts` (`runAssistantChat`, `systemPrompt`), `server/assistant-router.ts` (`assistant.status`, `assistant.chat`), `assistantConfig()` em `server/_core/env.ts`, `consumeRateLimit` em `server/_core/rate-limit.ts`, `hooks/use-assistant.ts`, `app/(tabs)/assistant.tsx`, `.env.example`. Sem mudança de schema. Ajustes em relação ao desenho acima (motivo na seção 13):

- **Não existe `server/finance/index.ts`:** o serviço central é `server/planning-db.ts` (5.4). As ferramentas chamam `readMonthSummary`, `getProjection`, `getAlerts`, `getBudgetStatus`, `getDebts`, `simulatePurchase` (planning-db), `listInvoices`/`cardAvailableLimit` (card-db) e `listGoals` (goal-db). `readMonthSummary` é o miolo de `getMonthSummary` **sem lançar recorrências** (o chat não grava nada; as recorrências não lançadas entram no saldo previsto pela projeção, só não nos totais de despesas lançadas). `getDebts` saiu do router de planejamento para o planning-db e é usado pelos dois.
- **Ferramentas:** as da 9.2, com `list_expenses` devolvendo também os totais por categoria (gastos por categoria) e filtros por categoria (nome ou rótulo) e conta; `get_card_invoices` com limite e limite disponível; `simulate_purchase` aceita `description`, `category`, `paymentType`, `interestPercent` ("1,99" → 199 pontos-base, pelo mesmo parser de dinheiro, sem float) e `firstMonth` (como o simulador da Fase 8, em vez de `date`); mais `propose_expense` (abaixo). Argumentos validados com zod; o JSON Schema enviado ao modelo é gerado do mesmo zod (`z.toJSONSchema`). Campos extras (como `userId`) são descartados. Conta e categoria são procuradas pelo nome, sem acento/caixa, **só entre as do usuário**; nome desconhecido volta como erro listando as cadastradas, para o modelo perguntar.
- **Resultados:** cada `xCents` ganha `xBRL` ao lado (`present`), de forma genérica. Erros de uso voltam ao modelo como `{ error }` (role `tool`); erros inesperados viram mensagem genérica e o log registra só o nome da ferramenta.
- **Sugestão de lançamento:** em vez do modelo escrever `suggestedAction` no texto, a ferramenta `propose_expense` (que não grava) valida e monta o rascunho (`ExpenseDraft`: nome, `valueCents`, categoria, data, competência, conta, tipo de pagamento, parcelas); o servidor devolve o último como `suggestedAction: { type: 'create_expense', draft }`. O app mostra o rascunho com "Lançar despesa", que chama `addExpense` de `use-expenses` (`expense.create`, a procedure normal), e "Descartar".
- **Fluxo:** até 5 chamadas ao modelo por mensagem (`MAX_TOOL_ROUNDS`); se o modelo ainda pedir ferramentas na 5ª, a resposta é uma mensagem amigável. Até 8 ferramentas por rodada. Tempo máximo de 60 s por chamada ao provedor. `month` continua opcional (apps antigos mandam) e só entra no prompt como o mês que o usuário está vendo.
- **Limites:** 20 mensagens por conversa (o app manda as últimas 20), 8 000 caracteres por mensagem, última mensagem do usuário; **6 por minuto e 30 por hora por usuário** (a tarefa pediu limite por minuto; o de hora do desenho foi mantido). Em memória, mesmo armazenamento do rate limit do login.
- **Provedor:** `invokeLLM(params, opts)` recebe `apiUrl`, `apiKey`, `model`, `maxTokens`, `sendThinking`, `timeoutMs`; respeita `maxTokens` do pedido; monta o endpoint a partir da base (`chatCompletionsUrl`: base, base com `/v1`/`/v1beta/openai` ou endpoint completo). Chave e endereço vêm do mesmo conjunto (revisão: antes a `ASSISTANT_API_KEY` podia ir para `BUILT_IN_FORGE_API_URL`): com `ASSISTANT_API_KEY`, `ASSISTANT_API_URL` ou `https://api.openai.com`; sem ela, `BUILT_IN_FORGE_API_KEY` com `BUILT_IN_FORGE_API_URL` ou `https://forge.manus.im`. As variáveis são lidas a cada chamada (`assistantConfig()`). `assistant.status` devolve `{ available }`; sem chave, `assistant.chat` responde `PRECONDITION_FAILED` "Assistente indisponível no momento..." e a tela mostra o aviso. Falha do provedor vira "O assistente não respondeu agora..." e o log registra só o tipo do erro.
- **UI:** cabeçalho no padrão anterior (roxo), sugestões rápidas, balões, indicador "Consultando seus dados...", erros na própria conversa, "Nova conversa", Enter envia na web (Shift+Enter quebra a linha), aviso de que as respostas são geradas por IA.
- **Testes:** `tests/assistant/assistant.test.ts` (unitários, LLM mockado: argumentos, `present`, busca de conta, definições sem `userId`, erros sem tocar no banco, endpoint e variáveis do provedor, prompt, limite de 5 rodadas) e `tests/integration/assistant.int.test.ts` (valores de cada ferramenta contra o serviço, isolamento entre usuários com `userId` injetado, simulação e rascunho sem gravar nada, chat com tool calls, sugestão confirmada pela procedure normal, indisponível sem chave, rate limit por minuto, validação do histórico). `countAll` foi para `tests/helpers/test-db.ts`. O teste antigo do prompt com o orçamento (`assistant-budget.int.test.ts`) saiu: o orçamento resolvido agora é coberto por `get_budget_status`.

---

## 10. Ordem de implementação

| Ordem | Fase | Depende de |
|---|---|---|
| 1 | Fundação (seção 0) + Fase 1 (Home com `getMonthSummary` básico) | — |
| 2 | Fase 2 Renda | 0 |
| 3 | Fase 3 Recorrência/parcelas | 0 |
| 4 | Fase 4 Cartões | 3 (`bankId`, `invoiceMonth`) |
| 5 | Fase 5 Planejamento | 2, 3, 4 (usa o que existir; campos ausentes = vazio) |
| 6 | Fase 6 Orçamento | 5 |
| 7 | Fase 7 Metas | 5 |
| 8 | Fase 8 Simulador | 5 (6 e 7 opcionais) |
| 9 | Fase 9 Assistente | 5, 8 |

Fases que rodarem em paralelo: só uma por vez edita `server/db-migrate.ts`/`drizzle/schema.ts` em cada commit; adicionar blocos novos **no fim** de `ensureSchema` (antes do `console.log`) para reduzir conflitos. A Home (Fase 1) é revisitada ao fim das fases 4, 6 e 7 para ligar os cards 3, 4 e 7.

---

## 11. Resumo de procedures tRPC

| Router | Novas | Alteradas (compatíveis) |
|---|---|---|
| `planning` (novo) | `getMonthSummary`, `getProjection`, `getAlerts`, `getDebts` | — |
| `income` | `updateProfile`, `getSummary`, `listDeductions`, `upsertDeduction`, `deleteDeduction`, `listRevenues`, `upsertRevenue`, `deleteRevenue`, `markReceived`, `unmarkReceived` | `get` (colunas novas) |
| `expense` | `generateInstallments`, `moveToNextMonth` | `create` (+installments, +bankId), `update`/`delete` (+scope; saldo pela regra `balanceApplied`), `bulkCreate` (parse quantity), `getByMonth` (materializa, colunas novas), `getByBank` (+bankId) |
| `recurrence` (novo) | `list`, `create`, `update`, `delete` | — |
| `card` (novo) | `getSummaries`, `getInvoice`, `listInvoices`, `payInvoice`, `deletePayment`, `addCredit`, `deleteCredit`, `importPreview`, `importConfirm` | — |
| `bank` | — | `create`/`updateLimits` (+closingDay, dueDay), `getById` (filtro userId), `transfer` (transação), `delete` (zera bankId), `getAll` (+campos) |
| `budget` | `getStatus`, `getDefaults`, `updateDefaults`, `updateMonth` | `get` (devolve resolvido) |
| `goal` (novo) | `list`, `get`, `upsert`, `delete`, `contribute`, `deleteContribution`, `setMonthlyTarget` | — |
| `simulation` (novo) | `run` | — |
| `assistant` | — | `chat` (tools, provedor por env) |
| `profile` | — | `deleteAccount` (apaga todas as tabelas novas + banks/debtors/user_categories) |

Arquivos novos: `shared/competence.ts`, `server/finance/*` (5.1), `server/finance/pdf-import/{index,parsers/nubank,parsers/generic}.ts`, `server/planning-router.ts`, `server/recurrence-router.ts`, `server/card-router.ts`, `server/goal-router.ts`, `server/simulation-router.ts`, `server/assistant/tools.ts`, `hooks/use-planning.ts`, `hooks/use-cards.ts`, `hooks/use-goals.ts`, `app/income.tsx`, `app/planning.tsx`, `app/goals.tsx`, `app/simulator.tsx`, `tests/helpers/test-db.ts`.

---

## 12. Plano de testes

Comando: `TEST_DATABASE_URL=postgres://postgres:test@localhost:54329/orgenyx_test pnpm test`. Sem `TEST_DATABASE_URL`, as suítes de integração são puladas (não falham).

| Fase | Unitários (funções puras) | Integração (Postgres de teste, via `createCaller`) |
|---|---|---|
| 0 | `parseBRL`/`parseBRLCents` ("1.500,50", "1500.5", "1.500", "-10,00", "abc", "1,234"), `toCents("0.1")+toCents("0.2") = 30`, `splitInstallments(1000,3) = [333,333,334]`, `addMonths("2026-12",1) = "2027-01"`, `monthDiff`, `clampDay("2027-02",31)` | `ensureSchema` duas vezes sem erro; `runOnce` executa uma vez; `expenseStatus` (balanceApplied, paid, data ≤ hoje) |
| 1 | `getMonthSummary` puro: saldo real ignora cartões e contas sem saldo | usuário A não vê dados de B em `planning.*` |
| 2 | `netSalaryFor` (modo net e gross, desconto termina → valor liberado; desconto novo), consignado sem término gera alerta, vale fora do saldo | CRUD de deduções/receitas; `markReceived` com `adjustBalance` altera saldo e `unmarkReceived` estorna; nenhuma despesa criada por desconto |
| 3 | `occurrencesFor` (início, fim, skip), `groupStatus` (restante, liberado), parse de quantity | `getByMonth` duas vezes (e em paralelo) materializa 1 vez; não materializa além do próximo mês; `generateInstallments` idempotente; `update scope thisAndFuture` em parcela e em recorrência (divisão); `delete this` em recorrência não rematerializa; backfill de `bankId` e de parcelas com duplicatas (nada apagado, índice único válido); `create` com `quantity` de app antigo liga o grupo |
| 4 | `invoiceCompetence` (antes/no/depois do fechamento, `dueDay < closingDay`, fevereiro, dia 31), `invoiceStatus`, `availableLimit` com parcelas futuras e estornos | `payInvoice` total e parcial: saldo da conta de pagamento cai, nenhuma despesa nova, `clientRequestId` repetido não duplica; `deletePayment` estorna; `importPreview` com PDF de exemplo sintético (gerado no teste, sem dados reais) não grava nada; `importConfirm` duas vezes não duplica; `bank.getById` de outro usuário → null |
| 5 | `projectMonths`: R1 (crédito só pela fatura), R2 (orçamento variável só o restante), R3 (materializada não duplica regra), R4, R5, R6; mês corrente ignora efetivos; 36 meses; determinismo (mesmo snapshot → mesmo resultado); `computeAlerts` | `getProjection({ months: 37 })` rejeitado; snapshot completo do banco bate com cenário montado à mão |
| 6 | `resolveBudget` (padrão × ajuste, total 0 = não definido), fórmulas de limite seguro/diário/semanal no 1º e no último dia do mês, excedido | backfill de padrões; `updateMonth` não apaga padrão |
| 7 | `goalProgress`, meta mensal automática, invariantes de reserva | `contribute` acima do saldo livre é rejeitado; mesmo saldo em duas metas é rejeitado; aporte não aparece em `expense.getByMonth` nem em categorias; transferência entre contas em transação |
| 8 | `applyScenario` não muta o snapshot original; compra 10x no crédito cai nas faturas certas; veredito | `simulation.run` não altera nenhuma tabela (contagem de linhas antes/depois) |
| 9 | validação zod dos argumentos das tools; tool ignora `userId` vindo do modelo | `invokeLLM` mockado com `tool_calls` → executa tool → resposta final; limite de 5 rodadas; nenhuma mutação após o chat |

Antes de cada commit: `pnpm check`, `pnpm lint`, `pnpm test` (com `TEST_DATABASE_URL`), `pnpm build`.

---

## 13. Registro de decisões

| Data | Decisão | Motivo |
|---|---|---|
| 02/12/2026 | Colunas novas em `numeric(12,2)`, cálculo em centavos inteiros | Compatível com as colunas `numeric(10,2)` existentes; conversão exata por string |
| 02/12/2026 | Estornos em `card_credits`, não como despesa negativa | Preserva `SUM(expenses.value)` em histórico/categorias/exportação e a validação `positive()` |
| 02/12/2026 | Parcelas materializadas na criação; recorrências sob demanda (até o próximo mês) | Parcelas são finitas e comprometem limite; recorrências são abertas |
| 02/12/2026 | Desconto em folha só ajusta o líquido, nunca vira saída | Evita contar duas vezes com o salário líquido |
| 02/12/2026 | `incomes.other` continua como renda recorrente virtual, sem backfill para `revenues` | Evita contagem dupla e migração arriscada |
| 02/12/2026 | Competência da fatura = mês do vencimento; `expenses.month` mantém o significado atual | Compatibilidade com as listas mensais; `invoiceMonth` separa o conceito |
| 02/12/2026 | Mês corrente: despesa não-crédito com data ≤ hoje é efetiva (já está no saldo informado) | O saldo é manual; heurística determinística e documentada |
| 02/12/2026 | `unpdf` para PDF | ESM, sem nativos, compatível com `esbuild --packages=external` |
| 02/12/2026 | Ganhos Uber fora da projeção | Escopo; registrar como pendência |
| 02/12/2026 | Plano alinhado ao código já entregue em paralelo: `shared/money.ts` (API em reais na borda, `splitInstallments` com resto na última parcela), `runOnce`/`app_migrations(name)`, `pgSslOption` em `server/db.ts`, saldo via `server/bank-balance.ts` + `expenses.balanceApplied` | Evitar duas utilidades para o mesmo fim |
| 02/12/2026 | `revenues`/`revenue_receipts` ganham `appliedBankId` | Estornar exatamente a conta em que o recebimento entrou, mesmo se a receita mudar de conta depois (mesma ideia de `expenses.balanceApplied`) |
| 02/12/2026 | Desconto `ended` vale pelo intervalo de datas; encerrar sem data grava `endMonth` | Com status global, encerrar apagaria o desconto dos meses passados e, no modo líquido, não liberaria o valor |
| 02/12/2026 | `income.getSummary` (procedure extra) | A tela de renda e Configurações precisam do líquido calculado no servidor antes da Fase 5 |
| 02/12/2026 | Modo bruto mantém `incomes.salary` = líquido do mês atual | Telas e apps antigos que leem `salary` continuam corretos sem migração |
| 02/12/2026 | Grupo de parcela de app antigo: herda da mesma compra (nome, total, término) ou id determinístico igual ao do backfill | Requisições concorrentes da mesma compra convergem para o mesmo grupo; `randomUUID()` criaria grupos diferentes |
| 02/12/2026 | Parcela repetida no `create` é gravada sem grupo | Compra legítima repetida não pode ser perdida nem quebrar o índice único |
| 02/12/2026 | Dividir recorrência move também as ocorrências pagas a partir do mês | Senão a regra nova materializaria de novo os mesmos meses (duplicata) |
| 02/12/2026 | `getDebts` inclui recorrências com término | Empréstimos pagos fora da folha são cadastrados como recorrentes com término |
| 02/12/2026 | `copyToNextMonth` mantém o nome (sem `moveToNextMonth`) | Já existia com `{ created }`; evitar duas procedures para a mesma ação |
| 02/12/2026 | `invoiceMonth` recalculado só quando muda data, conta ou tipo de pagamento; parcelas seguem a âncora do grupo | Editar o nome não deve mover a compra; parcela k sempre na fatura da 1ª + k − 1, mesmo com dia limitado ao fim do mês |
| 02/12/2026 | `credit_card_payments.balanceApplied` e `card_credits.clientId` (aditivos) | Estornar o saldo só do que foi descontado; deduplicar estornos importados |
| 02/12/2026 | Faturas passadas sem pagamento registrado não comprometem o limite | Dados anteriores à Fase 4 não têm pagamentos; contá-las zeraria o limite de quem já usa o app |
| 02/12/2026 | Fatura paga também quando o pago supera o total (estorno posterior) | Estorno depois de quitar não pode reabrir a fatura |
| 02/12/2026 | Excluir cartão apaga faturas, pagamentos e créditos dele | O cartão deixou de existir; as despesas continuam com o nome (texto) |
| 02/12/2026 | `recurrenceForecast` em `materialize.ts` | `card.ts` não importa `materialize.ts` (evita ciclo de módulos) |
| 02/12/2026 | Fase 6 antes da Fase 5: entradas/saídas pendentes do mês corrente em `server/finance/budget.ts` (`pendingInflows`/`pendingOutflows`) | O limite seguro precisa do caixa do mês e `projectMonths` ainda não existe; as funções seguem as regras da 5.2 e devem ser reutilizadas pela projeção |
| 02/12/2026 | Limite seguro ignora receitas `estimado` e considera recebida a renda fixa sem dia de salário | Limite seguro é conservador: na dúvida, não conta com dinheiro que pode não entrar |
| 02/12/2026 | Caixa do limite seguro só no mês corrente; mês futuro usa só o orçamento variável | Sem projeção (Fase 5) não há saldo de abertura confiável para meses futuros |
| 02/12/2026 | `BudgetStatus` com campos extras (`cash`, `safeBasis`, totais e fixos) | A UI explica como o limite foi calculado sem refazer conta no app |
| 02/12/2026 | Categorias de orçamento gravadas uma a uma (`null` remove) em `updateDefaults`/`updateMonth` | Ajuste de uma categoria não apaga as demais nem o padrão |
| 02/12/2026 | Metas com `kind`, `icon`, `initialAmount` e `plannedMonthly` | Pedidos do produto (tipo de meta, ícone, valor inicial, aporte planejado); colunas aditivas |
| 02/12/2026 | Valor inicial conta como guardado e reserva saldo | Senão o mesmo dinheiro poderia estar no valor inicial de uma meta e nos aportes de outra |
| 02/12/2026 | Meta concluída/cancelada libera a reserva | O dinheiro foi usado (ou a meta abandonada); manter reservado travaria o saldo para sempre |
| 02/12/2026 | Validação de alocação só recusa o que piora o estado | Saldo editado à mão pode ficar abaixo do reservado; resgatar precisa continuar possível (vira alerta) |
| 02/12/2026 | Trava por usuário (`pg_advisory_xact_lock`) além de `FOR UPDATE` nas contas | Usuário sem conta também precisa serializar; dois aportes em paralelo não podem usar o mesmo saldo |
| 02/12/2026 | Meta mensal usa o guardado antes do mês; planejado tem prioridade sobre a automática | A meta do mês não encolhe com os aportes do próprio mês; o valor que o usuário planejou vence o cálculo |
| 02/12/2026 | Limite seguro desconta o guardado em metas (`reservedGoalsCents`) além do aporte que falta no mês | Dinheiro reservado está no saldo real, mas não está livre para consumo (R6) |
| 02/12/2026 | `loadSnapshot` em `server/planning-db.ts` | Reaproveita `card-db`, `budget-db` e `goal-db` sem ciclo de módulos com `finance/loader.ts` |
| 02/12/2026 | Limite seguro lê o caixa do mês atual da projeção; `pendingInflows`/`pendingOutflows` removidos | Uma regra só para o caixa: projeção e limite seguro nunca divergem |
| 02/12/2026 | `getProjection` devolve objeto (meses, alertas, resumo) | A tela precisa dos três; uma leitura do banco em vez de duas |
| 02/12/2026 | `getMonthSummary` fica para a Fase 1 | Só a Home usa; o serviço central já tem tudo para montá-lo |
| 02/12/2026 | Mês deficitário pelo resultado do mês inteiro (`resultCents`), saldo pelo pendente (`netCents`) | No mês atual o salário já recebido está no saldo; sem somá-lo, todo mês atual pareceria deficitário |
| 02/12/2026 | Orçamento variável não usado conta no próprio mês; recorrência variável não lançada entra no gasto variável | Simplificação documentada; evita contar a recorrência e o orçamento duas vezes |
| 02/12/2026 | Sem alerta `expenses_without_account` | Despesa sem conta (dinheiro, empréstimo) é legítima; o alerta seria ruído |
| 02/12/2026 | Alertas `deficit_months`, `debt_ending` e `goal_overallocated` | Pedidos da fase (déficit e fim de dívidas) e alerta previsto na 7.3 |
| 02/12/2026 | Simulador só com compras (`purchases`); demais campos do `Scenario` adiados | Escopo da fase; evitar código sem uso |
| 02/12/2026 | Simulador recebe a competência da 1ª parcela em vez da data | Pedido do produto; a data da compra é derivada (dia de hoje naquele mês) e a fatura mostrada no resultado |
| 02/12/2026 | Juros pela tabela Price, em pontos-base inteiros | Parcelamento com juros mais comum; taxa inteira evita float na entrada; total = parcela × n em centavos |
| 02/12/2026 | Compra simulada é sempre `confirmado` (nunca efetiva) | Pela regra 0.3, despesa fora do cartão com data ≤ hoje seria efetiva e a compra de hoje não apareceria |
| 02/12/2026 | `createExpense` idempotente por `clientId` (trava por usuário) | Confirmar a compra não pode duplicar parcelas nem o desconto no saldo em toque duplo ou nova tentativa |
| 02/12/2026 | Alertas `card_limit_insufficient`, `purchase_over_budget` e `goal_delayed` | Pedidos da fase (margem/limite, orçamento e atraso de metas) em todos os meses afetados, não só no atual |
| 02/12/2026 | Home numa procedure só (`planning.getMonthSummary`), com campos além do desenho | Evita várias requisições por tela; a Home não recalcula nada |
| 02/12/2026 | Pagas/pendentes da Home pela marca `paid`, não pelo status efetivo | É o que o usuário marca na própria Home; o status efetivo segue na projeção |
| 02/12/2026 | Resumo lança as recorrências do mês e do seguinte | Os totais precisam bater com a lista de despesas, que já faz isso |
| 02/12/2026 | Home aceita competência até o mês atual + 34 | O mês seguinte entra no resumo e a projeção vai até 36 meses |
| 02/12/2026 | Seção "Cartões de crédito" da Home mantida como estava | Preservar a funcionalidade existente; faturas por vencimento ficam em "Próximas faturas" |
| 02/12/2026 | Compra no cartão não paga fica fora de "A pagar" na Home (lista e total), em `onCardCents` | Ela já está na fatura ("Próximas faturas" e projeção); contar também como conta a pagar seria dupla contagem, e marcá-la paga sozinha não paga a fatura |
| 02/12/2026 | Ferramentas do assistente chamam `planning-db`/`card-db`/`goal-db` (não há `server/finance/index.ts`) | O serviço central ficou em `planning-db.ts` desde a Fase 5; uma regra só para tela e assistente |
| 02/12/2026 | `readMonthSummary`: resumo do mês sem lançar recorrências | O chat não pode gravar nada; a projeção já conta as recorrências não lançadas |
| 02/12/2026 | Sugestão de lançamento pela ferramenta `propose_expense` (sem escrita) | O servidor valida conta, categoria e valor antes de o app mostrar o botão; o texto do modelo nunca vira dado |
| 02/12/2026 | Rate limit do assistente: 6/min e 30/h por usuário, em memória | A tarefa pede limite por minuto; o limite por hora do desenho protege o custo do provedor |
| 02/12/2026 | JSON Schema das ferramentas gerado do zod | Uma fonte só para validação e para o que o modelo vê |
| 02/12/2026 | Provedor padrão `https://api.openai.com` quando não há URL | `ASSISTANT_API_KEY` sozinha deve funcionar com a OpenAI; Forge continua por `BUILT_IN_FORGE_*` |
