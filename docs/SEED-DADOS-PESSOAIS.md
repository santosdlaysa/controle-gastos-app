# Seed de dados pessoais

O script `scripts/seed-dados-pessoais.ts` grava os dados financeiros na conta do dono do token. Ele usa **a API tRPC**, as mesmas procedures do app, e não se conecta ao banco. Por isso:

- só altera a conta da sessão, porque o usuário vem do token e é conferido pelo `auth.me` antes de qualquer escrita;
- cada gravação roda numa transação no servidor e segue as mesmas regras do app (fatura, parcelas, saldo);
- valores sempre em **centavos inteiros**.

Sem `--execute`, o script roda em **dry-run**. Nesse modo ele só faz leituras e mostra:

- o inventário da conta;
- a prévia, com cada item marcado como CRIAR, ATUALIZAR, PRESERVAR ou PENDENTE;
- as validações;
- as despesas já cadastradas que não correspondem a nenhum item do seed (servem para achar duplicatas com outro nome).

## O que é cadastrado

| Tabela | Conteúdo |
|---|---|
| `incomes` | Salário **bruto** R$ 4.205,76 (modo bruto). O vale do perfil vai a R$ 0,00 para o benefício não contar duas vezes |
| `payroll_deductions` | INSS 393,29 · Consignado 1 670,72 · Consignado 2 395,57 · E-Vida 31,31 · Seguro de vida 5,23 · Desconto alimentação 13,91 (total 1.510,03 → líquido **2.695,73**). A partir de 2026-12, sem término. Não viram despesas |
| `revenues` | Vale-alimentação: saldo de R$ 991,00 (1.391,00 − 400,00 da casa), **estimado e restrito** (não soma ao saldo) · Doce Preço R$ 400,00/mês estimado desde 2027-01 · 13º de 2027 R$ 3.000,00 estimado em 2027-12. Nada é marcado como recebido |
| `user_categories` | Telefonia, Assinaturas digitais, "Beleza, lazer e compras" (`pessoal`), se ainda não existirem |
| `banks` | Cartão BB: limite 2.776,00, fecha dia 22, vence dia 5. Se já existir um cartão BB (por exemplo "Banco do Brasil" ou "Ourocard"), só ajusta limite e datas. Nenhum saldo é criado |
| `budget_defaults` | Variável R$ 600,00, só para despesas **variáveis** (o limite total não muda): alimentação e delivery 150, transporte 250, assinaturas 100, pessoal 100 |
| `expense_recurrences` | Faculdade 417,30 e Academia 125,00 (no crédito do BB) · Plano Vivo 70,00 · Energia elétrica 200,00 · Outra despesa (a identificar) 183,00. Mensais, dia 10, sem término |
| `expenses` | PS5 3/6, Empréstimo adicional 1/2 (sem conta) · Guarda-roupa 4/6, Faculdade parcelada 1/2, Amazon 3/4, GTA 6 1/4 (no crédito do BB) · Compras novas R$ 404,00 (variável, fatura de jan) · Fatura fechada de dez R$ 1.983,99 (vence 05/12). Nenhuma é marcada como paga |
| `financial_goals` | Meu carro 2027: R$ 20.000 até 2027-12, com aportes planejados de jan 100, fev 600, mar 900 e de abr a dez 1.500 · Reserva de emergência: R$ 10.000, R$ 400/mês desde abr/2027. Saldo inicial **zero** |

### Regras contra duplicidade
- **Parcelamento que já existe em dez/2026** com o mesmo nome (ou um nome conhecido, como "Empréstimo" ou "Guarda roupa"): é preservado. O script confere a numeração e o valor e só gera as parcelas futuras que faltarem.
- **Conta fixa lançada à mão em dez/2026:** a recorrência começa em jan/2027 e o lançamento de dezembro é mantido.
- **Recorrência, desconto, receita, categoria ou meta com o mesmo nome:** é preservada. Um desconto com valor diferente é atualizado.
- **R$ 404,00:** se já houver compras individuais na fatura de jan do cartão, o valor não é lançado. Fica PRESERVAR se a soma das compras bater; caso contrário, PENDENTE.
- **Fatura de dez:** só é lançada se não houver compras individuais nela.
- **Chaves estáveis:** cada lançamento envia um `clientId` estável (`seed-pessoal:...`). Rodar de novo não duplica: a segunda execução mostra 0 operações.

### GTA 6
O total exato é R$ 449,90, pago em 112,48 + 112,48 + 112,48 + 112,46. Por isso a fatura de jan fecha em **R$ 1.640,81**: Faculdade 417,30 + Academia 125,00 + Guarda-roupa 200,66 + Faculdade parcelada 220,60 + Amazon 160,77 + GTA 112,48 + compras 404,00.

## Validações (conferidas pelo script)

| Item | Valor |
|---|---|
| Salário líquido | R$ 2.695,73 |
| Renda disponível estimada | R$ 3.686,73 |
| Despesas fixas mensais | R$ 995,30 |
| Variáveis planejadas | R$ 600,00 |
| Janeiro com os R$ 404 já gastos | R$ 3.133,81 |
| Janeiro com o orçamento variável cheio | R$ 3.329,81 |
| A partir de abril | R$ 1.595,30 |
| Fatura BB de janeiro | R$ 1.640,81 |
| Meta do carro (aportes + 13º) | R$ 18.100,00: faltam R$ 1.900,00 para os R$ 20.000,00 |

## Como rodar

```powershell
# token pelo login (não aparece na tela)
$env:ORGENYX_TOKEN = (Invoke-RestMethod -Method Post -Uri "$API/api/auth/login" -ContentType "application/json" -Body '{"email":"...","password":"..."}').token

npx tsx scripts/seed-dados-pessoais.ts --api $API             # prévia
npx tsx scripts/seed-dados-pessoais.ts --api $API --execute   # grava
```

Se der erro, o script para na primeira falha. Basta rodar de novo: o que já foi gravado é preservado.

## Depois de rodar, no app
1. Quando pagar a fatura de dezembro, registre o pagamento em Bancos → Cartão BB.
2. Detalhe as "Compras novas (a detalhar)" se quiser separar por categoria.
3. Identifique a "Outra despesa (a identificar)".
4. Ajuste o dia de vencimento das contas se não for o dia 10.
