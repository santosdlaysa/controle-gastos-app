# Seed de dados pessoais

O script `scripts/seed-dados-pessoais.ts` cadastra os dados financeiros pessoais na conta do dono do token, **pela API tRPC** (as mesmas procedures do app). Ele não acessa o banco diretamente.

Sem `--execute`, ele roda em **dry-run**: lê o que já existe na conta e imprime o plano, sem nenhuma escrita.

## O que é cadastrado

| Item | Como entra no app | Procedure |
|---|---|---|
| Salário líquido R$ 2.695,73 | Renda principal (modo líquido) | `income.updateProfile` |
| Vale R$ 991,00 | Receita recorrente **estimada** e **restrita** (não soma ao saldo bancário), a partir do mês inicial | `income.upsertRevenue` |
| Orçamento de variáveis R$ 600,00 | Padrão de todo mês, **só** gastos variáveis. O limite total não muda | `budget.updateDefaults` |
| Cartão BB, limite R$ 2.776,00 | Cartão de crédito, sem dia de fechamento e de vencimento | `bank.create` |
| Faculdade R$ 417,30, Academia R$ 125,00, Vivo R$ 70,00, Luz R$ 200,00, Outra despesa R$ 183,00 | Recorrências mensais fixas, a partir do mês inicial, sem término | `recurrence.create` |
| PS5 3/6 R$ 490,00 · GTA 6 1/4 (total R$ 449,90) · Guarda-roupa 4/6 R$ 200,66 · Empréstimo 1/2 R$ 550,00 · Faculdade parcelada 1/2 R$ 220,60 · Amazon 3/4 R$ 160,77 | Parcelamentos: a parcela indicada cai no mês inicial e as seguintes são criadas pelo servidor | `expense.create` com `installments` |

Detalhes:

- **Parcelamentos sem conta** por padrão (não se sabe quais são do cartão). Com `--cartao-bb`, todos entram no crédito do Cartão BB.
- **GTA 6:** o total exato R$ 449,90 é dividido pela regra do app (diferença na última parcela): 112,47 + 112,47 + 112,47 + 112,49. A parcela informada (R$ 112,48) daria R$ 449,92; o dry-run mostra a distribuição e esse aviso.
- **Numerações inferidas:** a do PS5 (3/6) e a do Empréstimo (1/2) foram deduzidas e precisam de confirmação. O dry-run avisa.
- **Términos:** o dry-run confere a última parcela calculada com o término informado e destaca divergências (por exemplo, se `--mes-inicial` mudar).
- **Dia do vencimento:** desconhecido. Despesas e recorrências usam o dia 10; ajuste no app se precisar.
- **Cartão BB:** fechamento e vencimento ficam vazios. Informe-os depois em Bancos → Cartão BB → "Limite e datas".

### Duplicados

Antes de criar, o script lê a conta e **pula**:

- salário já igual a R$ 2.695,73 (e não altera renda em modo bruto);
- receita recorrente com "vale" no nome vigente no mês inicial;
- orçamento variável padrão já igual a R$ 600,00;
- conta com o nome "Cartão BB" (sem alterar o limite dela);
- recorrência ativa com o mesmo nome vigente no mês inicial;
- despesa no mês inicial com o mesmo nome e a mesma parcela (`n/m`), ou com o mesmo `clientId` do seed.

Cada parcelamento também envia um `clientId` estável (`seed-pessoal:<nome>:<mês>:<n>/<m>`). Se a mesma chamada for repetida, o servidor devolve a despesa existente em vez de duplicar.

Se o perfil de renda já tiver um vale preenchido, o dry-run avisa: com a receita do vale, o benefício contaria duas vezes. Zere o vale na tela de renda.

## 1. Obter o token

O token é o JWT de sessão (válido por 1 ano). Duas formas:

**Pelo app na web:** entre na conta, abra as ferramentas do navegador (F12) → Console e rode:

```js
localStorage.getItem("app_session_token")
```

**Pela API de login:**

```bash
curl -s -X POST "$API/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"voce@exemplo.com","password":"sua-senha"}'
```

A resposta traz `{ "token": "...", "user": {...} }`.

Guarde o token numa variável de ambiente, para ele não ficar no histórico do terminal nem aparecer na tela. O script nunca imprime o token.

```bash
# bash
read -rs ORGENYX_TOKEN && export ORGENYX_TOKEN
```

```powershell
# PowerShell
$env:ORGENYX_TOKEN = Read-Host -MaskInput "Token"
```

## 2. Rodar o dry-run

```bash
npx tsx scripts/seed-dados-pessoais.ts --api https://<seu-servidor> --mes-inicial 2026-12
```

Opções:

| Opção | Padrão | Uso |
|---|---|---|
| `--api <url>` | `EXPO_PUBLIC_API_BASE_URL` | Endereço do servidor (sem `/api/trpc`) |
| `--token <jwt>` | `ORGENYX_TOKEN` | Token de sessão. Prefira a variável de ambiente |
| `--mes-inicial AAAA-MM` | `2026-12` | Mês da parcela indicada e início das recorrências e do vale |
| `--cartao-bb` | desligado | Lança os parcelamentos no crédito do Cartão BB |
| `--execute` | desligado | Grava de fato. Sem ele, nada é gravado |

Sem API ou token, o dry-run imprime o plano sem verificar duplicados.

No dry-run o script só faz leituras: `income.get`, `income.listRevenues`, `budget.getDefaults`, `bank.getAll`, `recurrence.list` e `expense.getByYear` (esta não lança recorrências, ao contrário de `expense.getByMonth`).

## 3. Conferir

Na tabela impressa, cada linha mostra tipo, descrição, valor, ação (`CRIAR` ou `PULAR: motivo`) e detalhe (mês da parcela, última parcela, total a lançar, conta). Abaixo vêm os avisos. Confira principalmente:

- as numerações inferidas (PS5 e Empréstimo);
- a distribuição das parcelas do GTA 6;
- se os parcelamentos devem ir para o cartão (`--cartao-bb`);
- os itens marcados `PULAR` e o que seria substituído (salário ou orçamento diferentes aparecem como "substitui R$ ...").

## 4. Executar

Com o plano conferido, rode o mesmo comando com `--execute`:

```bash
npx tsx scripts/seed-dados-pessoais.ts --api https://<seu-servidor> --mes-inicial 2026-12 --execute
```

O script relê a conta, cria só o que falta e para no primeiro erro. Para continuar depois de corrigir, rode de novo: o que já foi criado é pulado.

Depois, no app:

1. Informe fechamento e vencimento do Cartão BB.
2. Ajuste o dia de vencimento das despesas, se não for o dia 10.
3. Se algum parcelamento for do cartão e foi lançado sem conta, edite-o com "Esta e as próximas".
