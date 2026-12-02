# Orgenyx: funcionalidades atuais

> Levantamento atualizado em 02/12/2026 a partir da branch `feat/planejamento-financeiro` (app **v2.1.2**), ao fim da evolução descrita em `docs/PLANO-EVOLUCAO.md` (fases 0 a 10).
> Descreve o que o app **faz hoje**. O detalhamento técnico de cada fase está em `docs/PLANO-EVOLUCAO.md` e o histórico da evolução em `docs/RELATORIO-EVOLUCAO.md`.
> O levantamento anterior (branch `newapp`) está no histórico do git.

## Sumário

1. [Visão geral](#1-visão-geral)
2. [Navegação](#2-navegação)
3. [Acesso: login, cadastro e primeiro uso](#3-acesso-login-cadastro-e-primeiro-uso)
4. [Início (Home)](#4-início-home)
5. [Despesas, parcelas e recorrências](#5-despesas-parcelas-e-recorrências)
6. [Bancos, cartões e faturas](#6-bancos-cartões-e-faturas)
7. [Renda](#7-renda)
8. [Categorias e orçamento](#8-categorias-e-orçamento)
9. [Metas financeiras](#9-metas-financeiras)
10. [Planejamento e dívidas](#10-planejamento-e-dívidas)
11. [Simulador "Posso comprar?"](#11-simulador-posso-comprar)
12. [Assistente financeiro (IA)](#12-assistente-financeiro-ia)
13. [Devedores](#13-devedores)
14. [Histórico e exportação](#14-histórico-e-exportação)
15. [Módulo Uber](#15-módulo-uber)
16. [Configurações](#16-configurações)
17. [Limitações e problemas conhecidos](#17-limitações-e-problemas-conhecidos)
18. [Monetização: anúncios e Premium](#18-monetização-anúncios-e-premium)
19. [Recursos que existem só no código](#19-recursos-que-existem-só-no-código)
20. [Backend e API](#20-backend-e-api)
21. [Infraestrutura, deploy e testes](#21-infraestrutura-deploy-e-testes)

---

## 1. Visão geral

Orgenyx (antigo "Controle de Gastos") é um app de finanças pessoais organizado por **competência** (mês). Roda em Android, iOS e Web.

| Item | Valor |
|---|---|
| Versão | 2.1.2 (`app.config.ts`). O `package.json` ainda diz 2.0.0 |
| Pacotes | Android `com.orgenyx.controlegastos` (minSdk 24) · iOS `com.orgenyx` |
| Frontend | Expo 56, React Native 0.85, Expo Router, NativeWind, React Query (cache persistido em AsyncStorage) |
| Backend | Express + tRPC 11 + Drizzle ORM + PostgreSQL, hospedado no Render |
| Autenticação | E-mail e senha (JWT de 1 ano), com rate limit e reset de senha por código com hash |
| Monetização | AdMob (banner e abertura) + assinatura Premium via RevenueCat |

O que o app permite fazer hoje:

- registrar despesas únicas, **parceladas** (grupo estável, sem duplicar) e **recorrentes** (geradas sob demanda), com ou sem conta;
- controlar o saldo das contas (ajustado **no servidor**, em qualquer tela) e o limite dos cartões;
- acompanhar **faturas de cartão** por competência (fechamento e vencimento), pagar total ou parcialmente, lançar estornos e importar fatura em PDF;
- cadastrar a **renda** em detalhe: salário bruto ou líquido, descontos em folha (consignado, plano etc.) e receitas previstas e recebidas;
- definir **orçamento padrão** (todo mês) com ajuste por mês, e ver o **limite seguro** para gastar por dia e por semana;
- criar **metas** com aportes, resgates e reserva exclusiva de saldo;
- ver a **projeção** de até 36 meses, os **alertas** e as **dívidas** (parcelamentos, empréstimos, consignados) com o valor liberado quando terminam;
- **simular uma compra** ("Posso comprar?") antes de lançar;
- conversar com um **assistente** que lê os dados do usuário (nunca grava sem confirmação);
- acompanhar quem deve dinheiro ao usuário, ver o histórico anual e exportar relatórios;
- usar um módulo opcional para motoristas de aplicativo (ganhos e gastos Uber).

Banco ou cartão é **opcional**: despesas sem conta (dinheiro, empréstimo etc.) são um caso de uso legítimo e entram normalmente na projeção.

Todos os cálculos financeiros (saldo previsto, faturas, orçamento, metas, dívidas, simulação) ficam no servidor, em centavos inteiros (`shared/money.ts`), em funções puras de `server/finance/` com testes.

---

## 2. Navegação

### Barra de abas (`components/custom-tab-bar.tsx`)

| Posição | Aba | Tela |
|---|---|---|
| 1 | Início | `app/(tabs)/index.tsx` |
| 2 | Histórico | `app/(tabs)/history.tsx` |
| centro | **FAB "+"** | ação contextual |
| 3 | Assistente | `app/(tabs)/assistant.tsx` (chat com IA) |
| 4 | Config | `app/(tabs)/settings.tsx` |

**Telas fora da barra:**

| Rota | Tela | Como chegar |
|---|---|---|
| `/(tabs)/categories` | Categorias e limite seguro | Home (ações rápidas), menu lateral |
| `/(tabs)/banks` | Bancos | FAB nas demais telas, menu lateral |
| `/(tabs)/debtors` | Devedores | Home, Configurações |
| `/(tabs)/uber-earnings` | Ganhos Uber | Home (ícone do carro), menu lateral |
| `/bank/[id]` | Detalhe da conta/cartão e fatura | Home, Bancos |
| `/income` | Renda (salário, descontos em folha, receitas) | Home (cartão de renda), Configurações |
| `/debts` | Parcelas e dívidas | Home (ações rápidas "Parcelas", "Parcelas terminando"), Planejamento |
| `/planning` | Planejamento (projeção e alertas) | Home (previsto, alertas, atalhos), menu lateral |
| `/goals` | Metas | Home (atalhos), menu lateral |
| `/simulator` | Posso comprar? | Home (atalhos), menu lateral, Planejamento |

### FAB central (`lib/fab-action.ts`)

- **Início:** abre "Nova despesa", com escolha entre este mês e o próximo.
- **Ganhos Uber:** abre o seletor Ganho/Gasto.
- **Demais telas:** abre a tela **Bancos**.

### Menu lateral (Home)

- **Geral:** Início, Categorias, Histórico, Bancos, Metas, Planejamento, Posso comprar?, Assistente IA e, se o módulo Uber estiver ativo, Ganhos de Uber.
- **Ferramentas:** Exportar relatório e Configurações.
- **Rodapé:** Sair da conta, com confirmação (na web, pelo `window.confirm`).

---

## 3. Acesso: login, cadastro e primeiro uso

### Login e cadastro (`app/login.tsx`)

- Duas abas: **Entrar** e **Criar conta**. Campos e-mail e senha, com botão de mostrar/ocultar.
- O servidor exige senha com 8 caracteres ou mais.
- **Rate limit** por e-mail e por IP em login, cadastro, esqueci a senha e reset (resposta 429 com `Retry-After`).
- A sessão fica salva no SecureStore (celular) ou no localStorage + cookie (web). Ao abrir o app, o usuário salvo é usado na hora e validado em segundo plano.

### Esqueci a senha (`app/forgot-password.tsx`)

1. O usuário informa o e-mail e recebe um **código de 6 dígitos** (gerado com `crypto.randomInt`), válido por 15 minutos, enviado pelo Resend. O banco guarda só o hash do código.
2. Ele digita o código, a nova senha (8+ caracteres) e a confirmação. Depois de algumas tentativas erradas o código é invalidado.

### Primeiro acesso

1. **Pergunta do Uber** (`app/mode-select.tsx`): liga ou desliga o módulo Uber.
2. **Escolha de modo:** Despesas pessoais ou Ganhos Uber.
3. **Onboarding** (`app/onboarding.tsx`) em 4 passos: boas-vindas, primeiro banco ou cartão (pode pular), renda (líquido ou bruto, opcional) e conclusão.

Quem já tem dados no servidor pula o onboarding. Usuários da versão antiga, que guardava tudo no aparelho, passam por uma **migração automática** dos dados locais para o servidor (`hooks/use-migration.ts`).

---

## 4. Início (Home)

A Home tem **seletor de competência** (mês anterior/próximo e "Voltar para o mês atual"). Mês passado mostra renda e despesas do mês, sem previsão; mês futuro vai até o mês atual + 34. Os números do resumo vêm de uma chamada só ao servidor (`planning.getMonthSummary`); a Home não recalcula nada.

**Cartões, em ordem**
1. **Saldo em contas:** soma das contas com saldo informado (cartões ficam de fora), data da atualização mais antiga e quantas contas estão sem saldo. Tocar permite editar o saldo de uma conta (aceita saldo negativo e "valor recebido", somado ao saldo).
2. **Previsto para o fim do mês:** saldo previsto (o mesmo número do Planejamento), com o que é efetivo, confirmado, previsto e estimado, quanto está guardado em metas e o previsto do mês seguinte.
3. **Orçamento variável e limite seguro:** gasto, restante e limite seguro por dia e por semana.
4. **Ações rápidas:** Histórico, Categorias, Devedores, Parcelas e Exportar.
5. **Atalhos:** Planejamento, Metas e Posso comprar?
6. **Alertas:** os 3 primeiros, com "Ver todos" (Planejamento).
7. **Renda e despesas do mês:** renda bruta, descontos, líquido, receitas recebidas e previstas; despesas pagas e pendentes.
8. **A pagar em <mês>:** despesas não pagas fora do cartão (compras no cartão saem pela fatura e não entram aqui), com o círculo de "pago" e "Ver todas".
9. **Próximas faturas:** o que falta pagar nas 3 próximas competências, com status.
10. **Parcelas terminando:** até 5 parcelamentos em aberto, por ordem de término.
11. **Despesas do próximo mês**, **Cartões de crédito** (fatura do mês, limite e barra de uso), **Minhas contas** (com modo reordenar e exclusão por toque longo) e o atalho **Devedores**.

**Outros comportamentos**
- Banner "N despesa(s) sem conta": lista as despesas do mês sem banco, só como atalho para editar (não é tratado como erro).
- Puxar a tela para baixo atualiza tudo. Sem nenhuma conta, aparece o estado vazio com "Adicionar conta".
- Carregando ou com erro, o cartão de previsão mostra o esqueleto e "Não foi possível carregar o resumo do mês" com nova tentativa.

---

## 5. Despesas, parcelas e recorrências

### Formulário (`components/expense-modal.tsx`)

| Campo | Regras |
|---|---|
| Nome | Obrigatório |
| Categoria | Categorias do usuário, com cor e ícone |
| Tipo | **Única**, **Parcelada** (nº de parcelas, parcela atual, valor da parcela ou total, com prévia da divisão) ou **Recorrente** (dia do vencimento e término `MM/AAAA` opcional) |
| Mês do lançamento | "Este mês" ou "Próximo mês" (ao criar pelo FAB da Home) |
| Dia do mês | Opcional, entre 1 e o último dia do mês |
| Banco/Cartão | Opcional: "Dinheiro / Sem conta", bancos cadastrados ou texto livre (cria o banco) |
| Tipo de pagamento | Opcional: Débito ou Crédito |
| Natureza | Opcional: Fixo ou Variável |
| Devedor | Opcional. Só aparece se houver devedores |
| Valor (R$) | Obrigatório, maior que 0. Aceita vírgula e milhar ("1.500,50") |

### Regras

- **Parcelas:** a compra parcelada cria todas as parcelas de uma vez num grupo estável (`installmentGroupId`). Valor total dividido em centavos com o resto na última parcela (R$ 449,90 em 4x = 3 × 112,47 + 112,49). Gerar parcelas, mandar para o próximo mês e importar do app antigo são **idempotentes**, inclusive com toque duplo e requisições em paralelo.
- **Recorrências** (aluguel, assinatura, empréstimo pago fora da folha): a regra fica em `expense_recurrences` e as ocorrências são lançadas sob demanda até o mês seguinte ao atual. "Excluir só esta" não volta a gerar o mês.
- **Editar/excluir com escopo:** "só esta", "esta e as próximas" e "todas", em parcelas e recorrências.
- **Saldo:** criar, editar ou excluir uma despesa de débito numa conta com saldo informado ajusta o saldo **no servidor**, em qualquer tela. Marcar como paga não mexe no saldo.
- **Mandar para o próximo mês:** cria uma cópia no mês seguinte (continua a mesma compra, se for parcela) e avisa quando ela já existe.
- **Compra no cartão:** entra na fatura pela competência do cartão (`invoiceMonth`), não no "A pagar" da Home.

---

## 6. Bancos, cartões e faturas

### Lista de bancos (`app/(tabs)/banks.tsx`)

- Cadastra **Débito/Conta** (saldo inicial opcional, pode ser negativo) ou **Cartão de crédito** (limite opcional).
- Excluir mantém as despesas (ficam com o nome do banco, sem vínculo) e apaga faturas, pagamentos e estornos do cartão.

### Detalhe (`app/bank/[id].tsx`)

- Navegação por mês, alternância **Débito/Crédito**, filtros (não pagas, parcelas, categoria), banner de despesas sem tipo.
- **Transferir** entre contas (em transação no servidor; não deixa a origem negativa nem com transferências simultâneas).
- **Cartão:** no modo crédito, o mês é a **competência da fatura** (mês do vencimento). Mostra limite disponível (considera parcelas futuras, estornos e pagamentos), status (aberta, fechada, parcial, paga), fechamento e vencimento, compras, estornos, pago e restante.
- **Pagar fatura** total ou parcial, a partir de uma conta (desconta o saldo uma vez) ou "pago por fora". Não cria despesa, então a compra nunca é contada junto com a fatura. Pagamento repetido (mesmo `clientRequestId`) não duplica; excluir o pagamento devolve o saldo.
- **Estorno/crédito** abate a fatura sem virar despesa negativa.
- **Importar fatura em PDF** (Nubank e genérico): prévia sem gravar nada, com o que já foi lançado; confirmar duas vezes não duplica.
- Definir fechamento e vencimento recalcula as compras não pagas do mês atual em diante.

---

## 7. Renda

Tela `app/income.tsx` (Home → cartão de renda, ou Configurações → Renda).

- **Salário** no modo **líquido** (valor que cai na conta) ou **bruto** (o líquido é calculado: bruto − descontos ativos). Dia do salário e conta de recebimento opcionais. Vale fica fora do saldo bancário.
- **Descontos em folha** (consignado, plano de saúde, pensão etc.): início, término ou nº de parcelas, pausa e encerramento antecipado. **Nunca viram despesa**: só alteram o líquido. Quando terminam, o valor liberado aparece na projeção. Consignado sem término gera alerta.
- **Receitas** recorrentes, extras e extraordinárias, com valor estimado, benefício restrito (fora do saldo) e conta. **Marcar como recebida** soma ao saldo da conta (uma vez só, mesmo com toques simultâneos); desfazer estorna da conta em que entrou.
- **Valor específico do mês** (override) continua valendo e substitui salário + outras rendas naquele mês.

---

## 8. Categorias e orçamento

### Categorias

- 7 categorias padrão (Transporte, Alimentação, Moradia, Saúde, Educação, Lazer e Outro); criar, renomear, trocar cor (20) e ícone (32), excluir (as despesas mantêm a categoria).
- Tela **Categorias** (`app/(tabs)/categories.tsx`): donut do mês, gasto, percentual e disponível por categoria, e o resumo **"Limite seguro para gastar"** (por dia, por semana e como foi calculado).

### Orçamento (Configurações → Orçamento)

- **Padrão (todo mês):** limite total, orçamento variável, margem de segurança e limite por categoria.
- **Ajuste do mês:** sobrescreve o padrão só naquela competência; campo vazio usa o padrão.
- **Limite seguro** = o menor entre o restante do orçamento variável e o caixa livre do mês (saldo + entradas pendentes − saídas pendentes − guardado em metas − margem), dividido pelos dias restantes. Nunca negativo.
- Usuários antigos: o último orçamento salvo virou o padrão (migração automática, uma vez).

---

## 9. Metas financeiras

Tela `app/goals.tsx`.

- Metas com tipo (carro, viagem, reserva de emergência, outra), ícone, valor alvo, data limite, conta, prioridade, valor inicial e aporte mensal planejado.
- **Guardar dinheiro** e **Resgatar**: aporte de outra conta transfere o saldo para a conta da meta (em transação); excluir o aporte desfaz.
- **Reserva exclusiva:** o mesmo saldo não pode estar em duas metas; aporte acima do saldo livre é recusado. Saldo que cai abaixo do reservado vira alerta de superalocação (sem bloquear resgate).
- **Meta do mês:** definida pelo usuário, ou o aporte planejado, ou automática (o que falta ÷ meses até a data limite).
- Progresso real (guardado ÷ alvo) separado da previsão de conclusão pelo ritmo.
- Aporte **não é despesa**: não aparece em despesas, categorias, orçamento nem histórico.

---

## 10. Planejamento e dívidas

### Planejamento (`app/planning.tsx`)

- Projeção de **3, 6, 12, 24 ou 36 meses**: entradas, saídas, saldo final, guardado em metas e livre, por mês.
- Gráfico de barras do resultado mensal com a linha do saldo acumulado e gráfico de área do saldo devedor (react-native-svg, funciona em Android, iOS e Web).
- Resumo (menor saldo, meses negativos e deficitários) e **alertas**: saldo negativo previsto, meses deficitários, fatura alta, limite do cartão, orçamento estourado, saldo desatualizado, consignado sem término, parcelamento possivelmente duplicado, fim de dívidas, meta atrasada ou superalocada.
- Regras para não contar duas vezes: compra no cartão só pela fatura; orçamento variável só o que falta usar; recorrência lançada conta pela despesa; desconto em folha só reduz o líquido; vale e receitas restritas fora do fluxo; aporte em meta reduz o livre, não o saldo.

### Parcelas e dívidas (`app/debts.tsx`)

- Parcelamentos, recorrências com término (empréstimos) e consignados, com restante, parcela mensal e **valor liberado** quando cada um termina.
- "Encerrar" uma dívida (dois toques) ajusta o término.

---

## 11. Simulador "Posso comprar?"

Tela `app/simulator.tsx`.

- Informa descrição, categoria, valor, parcelas (1 a 120), conta ou cartão, juros ao mês (tabela Price) e a competência da 1ª parcela.
- Mostra o **veredito** (ok, apertado ou negativo), a parcela e o total, a primeira fatura, "o que muda" e o gráfico do saldo com e sem a compra, com os alertas novos (limite do cartão, orçamento, meta atrasada).
- Simular **não grava nada**. "Confirmar compra" grava exatamente o que foi simulado, uma vez só (idempotente).

---

## 12. Assistente financeiro (IA)

Aba `app/(tabs)/assistant.tsx`.

- Chat em português com sugestões rápidas, indicador "Consultando seus dados...", "Nova conversa" e aviso de que as respostas são geradas por IA. Na web, Enter envia (Shift+Enter quebra a linha).
- O modelo usa **ferramentas somente leitura** no servidor (resumo do mês, despesas por categoria, orçamento e limite seguro, faturas, dívidas, metas, projeção, alertas, simulação). O usuário vem sempre da sessão; o modelo não escolhe de quem são os dados.
- Pedidos de lançamento voltam como **sugestão** validada pelo servidor; nada é gravado até o usuário tocar em confirmar.
- Limites: 6 mensagens por minuto e 30 por hora por usuário; até 5 rodadas de ferramentas por mensagem.
- Provedor configurável por variável de ambiente (`ASSISTANT_*` ou `BUILT_IN_FORGE_*`). Sem chave, a aba mostra que o assistente está indisponível.

---

## 13. Devedores

Tela `app/(tabs)/debtors.tsx`, para pessoas que devem dinheiro ao usuário.

- Total a receber no cabeçalho; novo devedor (nome e valor inicial); adicionar, pagamento (não fica negativo), renomear e excluir. As alterações são atômicas no servidor.
- Uma despesa pode ser vinculada a um devedor (etiqueta 👤). O vínculo **não altera** o total devido; o saldo do devedor é ajustado à mão.

---

## 14. Histórico e exportação

**Histórico** (`app/(tabs)/history.tsx`)
- **Modo pessoal:** seletor de ano, saldo do ano, meses com registro, renda (com o valor específico do mês, quando existe) e despesas; gráfico por mês e cards mensais com a lista de despesas.
- **Modo Uber:** lucro líquido do ano, ganhos e gastos, gráfico e cards mensais.

**Exportação** (Home → Exportar e tela Uber)
- **CSV** (web: download; celular: compartilhar) e **PDF** (só na web, pela impressão do navegador).

---

## 15. Módulo Uber

Opcional, ligado na pergunta inicial ou nas Configurações. Tela `app/(tabs)/uber-earnings.tsx`: lucro líquido do mês, ganhos (Corrida, Uber Eats, Bônus, Outro) e gastos (Combustível, Manutenção, Pedágio, Lavagem, Seguro, Outro), filtros e exportação. Os ganhos Uber **não entram** na projeção.

---

## 16. Configurações

Tela `app/(tabs)/settings.tsx`:

1. **Premium:** assinar ou restaurar.
2. **Conta:** nome, modo escuro, módulo Uber, sair.
3. **Renda:** resumo e atalho para a tela de renda.
4. **Orçamento:** padrão e ajuste do mês (seção 8).
5. **Categorias:** criar, editar e excluir.
6. **Devedores:** atalho.
7. **Administração:** painel do banco (tabelas, linhas, SQL). Só aparece para `role = admin` (o dono, `OWNER_OPEN_ID`), e o servidor também exige o papel.
8. **Excluir conta:** apaga **todos** os dados do usuário (inclusive bancos, devedores, categorias, renda, faturas, metas e recorrências) e encerra a sessão.

---

## 17. Limitações e problemas conhecidos

Os problemas de segurança da versão anterior (admin aberto a qualquer usuário, DDL via `migration.applyMigrations`, IDOR em `bank.getById`, reset de senha sem limite e com `Math.random`, CORS aberto, código de reset no log) foram corrigidos na Fase 0. Também foram resolvidos: saldo ajustado só na tela do banco, "Gerar parcelas" duplicando, aviso falso em "Mandar para o próximo mês", exclusão de conta incompleta, transferência e devedores sem transação, histórico sem o valor do mês, vírgula decimal, saldo negativo, erros silenciosos, anúncio de abertura para Premium e alertas/confirmações que não funcionavam na web.

### Dados e consistência

- **Devedores:** vincular uma despesa a um devedor não altera o total devido (comportamento mantido).
- **"Mandar para o próximo mês"** continua criando uma cópia (a original fica no mês atual).
- **Exclusões sem cascata:** excluir um devedor ou uma categoria mantém a referência nas despesas (bancos já são desvinculados).
- **Pausa de desconto no modo líquido** não altera o líquido (seria preciso guardar quando a pausa começou).
- **Ganhos Uber** fora da projeção; receitas não recebidas de meses passados não entram.
- **Fatura do mês vencida sem pagamento registrado** conta como saída na projeção (conservador).
- Limites do assistente ficam em memória (reiniciam com o servidor e não são compartilhados entre instâncias).

### Interface

- **Modo escuro e modo Uber:** a escolha não é salva entre sessões.
- **Redirecionamento do modo Uber:** a aba Início deveria levar à tela Uber no modo Uber, mas a tab bar customizada ignora o `tabBarButton`.
- **Nome do app inconsistente:** "Controle de Gastos" no onboarding, no mode-select e no PDF Uber; "Orgenyx" no login.
- **PDF de relatório** só na web.

### Qualidade de código (pré-existente)

- `pnpm check` tem 7 erros de tipo antigos (`app.config.ts` `edgeToEdgeEnabled`, tipos de `@react-navigation` em `app/(tabs)/_layout.tsx` e `components/haptic-tab.tsx`, `placeholder={{ color }}` do `expo-image` na Home e no detalhe do banco).
- `pnpm lint` tem 12 erros das regras do React Compiler (`react-hooks/refs`, `react-hooks/set-state-in-effect`) em telas antigas (Home, toast, modais de despesa, categoria e Uber).

---

## 18. Monetização: anúncios e Premium

| Recurso | Comportamento |
|---|---|
| Banner AdMob | Home (2 posições) e Categorias, para quem não é Premium. Não aparece na web |
| Anúncio de abertura | Ao abrir o app e ao voltar do segundo plano, **só para quem não é Premium** |
| Premium (RevenueCat) | Assinatura mensal (`premium`). Estado em cache único do React Query; remove os anúncios |

---

## 19. Recursos que existem só no código

| Recurso | Situação |
|---|---|
| **Integração bancária Pluggy** | Backend pronto (`createConnectToken`, `syncAndSave`), sem tela |
| **Captura de notificações Nubank** | Desativada (stub) |
| **Seleção de banco** (`app/bank-select.tsx`) | Rota registrada, sem tela que leve até ela |
| **Checklist de onboarding** | Componente sem uso |
| **Tela Uber legada** (`app/uber-earnings.tsx`) | Duplicata antiga da tela das abas |
| **Login OAuth (Manus)** | Rotas e callback existem, nenhuma tela inicia o fluxo |
| `server/storage.ts`, `voiceTranscription`, `imageGeneration`, `dataApi`, `export-expenses.ts` | Sobras do template |
| `app/dev/theme-lab.tsx` | Tela de testes de tema em `/dev/theme-lab` |
| `scripts/seed-dados-pessoais.ts` | Script de carga dos dados pessoais pela API (ver `docs/SEED-DADOS-PESSOAIS.md`) |

---

## 20. Backend e API

### Procedures tRPC (`server/routers.ts`)

Todas as procedures de dados usam `protectedProcedure` e filtram por `ctx.user.id`; nenhuma aceita `userId` do app (há teste que verifica todos os inputs). Valores novos trafegam em **centavos** (`...Cents`).

| Router | Procedures |
|---|---|
| `expense` | `getByMonth`, `getByYear`, `getByBank`, `create` (+parcelas), `update`/`delete` (+escopo), `generateInstallments`, `copyToNextMonth`, `bulkCreate` |
| `recurrence` | `list`, `create`, `update`, `delete` |
| `bank` | `getAll`, `getById`, `create`, `delete`, `reorder`, `updateLimits` (+fechamento/vencimento), `transfer` |
| `card` | `getSummaries`, `getInvoice`, `listInvoices`, `payInvoice`, `deletePayment`, `addCredit`, `deleteCredit`, `importPreview`, `importConfirm` |
| `income` | `get`, `update`, `updateProfile`, `getSummary`, `listDeductions`, `upsertDeduction`, `deleteDeduction`, `listRevenues`, `upsertRevenue`, `deleteRevenue`, `markReceived`, `unmarkReceived` |
| `budget` | `get`, `getStatus`, `getDefaults`, `updateDefaults`, `updateMonth`, `updateTotal`, `updateIncomeOverride`, `updateCategories` |
| `goal` | `list`, `get`, `upsert`, `delete`, `contribute`, `deleteContribution`, `setMonthlyTarget` |
| `planning` | `getMonthSummary`, `getProjection`, `getAlerts`, `getDebts` |
| `simulation` | `run` (não grava), `confirmPurchase` |
| `assistant` | `status`, `chat` |
| `category` | `getAll`, `create`, `update`, `delete` |
| `debtor` | `getAll`, `create`, `update`, `delete` |
| `history` | `getSummaries` |
| `uberEarnings` | `getByMonth`, `getByYear`, `create`, `update`, `delete` |
| `profile` | `updateName`, `deleteAccount` |
| `migration` | `status`, `importAll` (dados do AsyncStorage antigo) |
| `admin` | `getTables`, `getTableData`, `executeSQL` (só `role = admin`) |
| `pluggy` | `createConnectToken`, `syncTransactions`, `syncAndSave` (sem tela) |
| `auth` | `me`, `logout` |

### Rotas REST

| Rota | Função |
|---|---|
| `POST /api/auth/register`, `/login`, `/forgot-password`, `/reset-password` | Autenticação (com rate limit) |
| `GET /api/auth/me`, `POST /api/auth/logout` | Sessão |
| `GET /api/health` | Health check |
| `/api/oauth/*` | Fluxo OAuth (não usado) |
| `public/delete-account.html`, `public/app-ads.txt` | Arquivos estáticos |

O tRPC recusa requisições que não são JSON (proteção contra CSRF por formulário de outro site).

### Banco de dados (PostgreSQL)

**Tabelas originais:** `users`, `expenses`, `incomes`, `budgets`, `category_budgets`, `user_categories`, `banks`, `debtors`, `uber_earnings`, `password_reset_tokens`.

**Tabelas novas:** `app_migrations` (backfills já executados), `payroll_deductions`, `revenues`, `revenue_receipts`, `expense_recurrences`, `expense_recurrence_skips`, `credit_card_invoices`, `credit_card_payments`, `card_credits`, `budget_defaults`, `category_budget_defaults`, `financial_goals`, `goal_contributions`, `goal_monthly_targets`.

**Colunas novas** (todas aditivas): `expenses` (`balanceApplied`, `bankId`, `installmentGroupId`, `installmentNumber`, `installmentTotal`, `installmentEndMonth`, `recurrenceId`, `paidWithBenefit`, `invoiceMonth`), `banks` (`closingDay`, `dueDay`, `balanceUpdatedAt`), `incomes` (`grossSalary`, `salaryMode`, `netReferenceMonth`, `salaryDay`, `salaryBankId`, `benefitDay`), `budgets` (`variableBudget`), `password_reset_tokens` (`codeHash`, `attempts`).

**Como o schema funciona:**
- Aplicado na inicialização do servidor por `server/db-migrate.ts`, com SQL idempotente (`IF NOT EXISTS`). Backfills de dados rodam **uma vez**, registrados em `app_migrations`. Nada é apagado nem renomeado.
- `drizzle/schema.ts` serve para os tipos e as queries; um teste confere que toda coluna dele existe no banco.
- Não há chaves estrangeiras. As despesas guardam o nome do banco (`bank`) e, desde a Fase 3, também o id (`bankId`).

---

## 21. Infraestrutura, deploy e testes

**API: Render** (`render.yaml`): build com esbuild (`dist/index.mjs`), health check em `/api/health`. Variáveis novas: `CORS_ORIGINS`, `RESEND_API_KEY`/`RESEND_FROM`, `ASSISTANT_*` (ver `README.md` e `.env.example`).

**Keep-warm** (`.github/workflows/keep-warm.yml`): ping a cada 10 minutos.

**Builds do app: EAS** (`eas.json`): perfis `development`, `preview` e `production`, OTA via EAS Update.

**Testes** (Vitest, `pnpm test`): 430 testes em 37 arquivos. Unitários das funções puras (`tests/finance`, `tests/shared`, `tests/assistant`) e integração contra um **Postgres local em Docker** (`pnpm test:db` + `TEST_DATABASE_URL`), incluindo a atualização de um banco no formato antigo (`tests/integration/legacy-upgrade.int.test.ts`). Sem `TEST_DATABASE_URL`, as suítes de integração são puladas. Os testes nunca usam o `DATABASE_URL` do `.env`.
