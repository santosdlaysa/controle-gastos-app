# Orgenyx: o que ainda falta

> Situação em 02/12/2026, ao fim da Fase 10. O detalhamento de cada fase, os testes e o roteiro de teste manual completo estão em `docs/RELATORIO-EVOLUCAO.md`.
>
> **Validação final:** `pnpm test` com 430 testes passando e 0 falhas; `pnpm build` OK; bundles web, Android e iOS gerados.
> As três branches foram enviadas ao GitHub, **sem merge e sem deploy**.

## 1. Andamento das fases

| Fase | Situação | Commits (branch `feat/planejamento-financeiro`) |
|---|---|---|
| 0: Segurança e consistência (app + server) | Concluída e revisada | `781ae5e`, `a27a1e6`, `e48ec4a`, `945fc7f`, `b181f89`, `ebf2eff` |
| 0: Painel web admin | Concluída | Repositório web, branch `fix/seguranca-admin`: `477ec5d`, `9027fae`, `d8c557b` |
| 0: Repositório Java (credenciais) | Concluída | Repositório Java, branch `fix/remover-credenciais`: `376a9de` |
| Plano técnico (`docs/PLANO-EVOLUCAO.md`) | Concluído | `277ae81` |
| 2: Renda detalhada | Concluída e revisada | `a18ed02`, `d7cac2f`, `411b236`, `ee29dc7` |
| 3: Despesas recorrentes e parceladas | Concluída e revisada | `8b800ce`, `19d4a25`, `132c4e9`, `e3054c9` |
| 4: Cartões de crédito e faturas | Concluída e revisada | `6b3909b`, `6f7b335`, `1d8cf5e`, `85833f7`, `b7925ca` |
| 6: Orçamento inteligente | Concluída e revisada | `415ac2d`, `08760d1`, `aa0fe39`, `6ccd299`, `9011537`, `8b85980` |
| 7: Metas financeiras | Concluída e revisada | `4ad3ced`, `a5dfd8a`, `2ff8658`, `2565032`, `fe4253d`, `e10cf15` |
| 5: Planejamento financeiro | Concluída e revisada | `d1e4d97`, `a9294d2`, `6858292`, `e89a91c`, `ea8d5b5`, `60a884c`, `03831a1` |
| 8: Simulador "Posso comprar?" | Concluída e revisada | `9bf6da4`, `38f8e0b`, `52037ee`, `bc49c05`, `3f59291` |
| 1: Home | Concluída e revisada | `0b0cf47`, `9f0e533`, `685486a`, `bc080e9` |
| 9: Assistente financeiro IA | Concluída e revisada | `7813c9c`, `bce9e14`, `4497e90`, `a98702e` |
| 10: Validação, documentação e relatório | Concluída | `de3b80f`, `8b0d67c`, `28253d1` e o commit de documentação |
| Script dos dados pessoais (`--dry-run`) | Concluído | `dfea779` (ver `docs/SEED-DADOS-PESSOAIS.md`) |

As fases rodam em sequência e cada uma passa por um agente que implementa e outro que revisa. A ordem não é numérica: Planejamento (5) depende de Cartões, Orçamento e Metas, e a Home (1) usa o resultado de todas as outras.

---

## 2. Ações urgentes (só você pode fazer)

- [ ] **Trocar a senha do PostgreSQL no Render.** A senha está no commit `b8cd971` do repositório `controle-gastos-backend`, que já foi enviado ao GitHub. O commit `376a9de` tira a senha do arquivo, mas ela continua no histórico do git.
- [ ] **Tirar o painel web do ar** se ele estiver publicado, até o deploy da branch `fix/seguranca-admin`. Na versão publicada, qualquer pessoa consegue entrar criando o cookie `admin_session=authenticated` e, a partir daí, executar SQL em produção.
- [ ] **Verificar `credentials.json` e `orgenyx-495316-6475f292411c.json`**, que estão versionados no repositório do app. Se forem chaves de service account do Google, revogue-as no Google Cloud e remova os arquivos do repositório.
- [ ] Confirmar se os repositórios no GitHub são privados. Não consegui conferir porque o `gh` está sem autenticação.

---

## 3. Antes do deploy

### Ordem recomendada
1. **Backend (Render)** primeiro. As migrations são aditivas e rodam sozinhas no boot.
2. **Painel web**, logo depois. Com o backend novo, `admin.*` passa a exigir `role = admin`. Por isso o `API_TOKEN` do painel precisa ser um JWT do `OWNER_OPEN_ID`, gerado com `scripts/generate-token.mjs`.
3. **App:** build EAS. Os testes manuais estão na seção 4.

### Variáveis de ambiente novas ou que precisam ser revistas

| Onde | Variável | Para quê |
|---|---|---|
| Render (API) | `CORS_ORIGINS` | Lista de origens permitidas, separadas por vírgula. Inclua o domínio do app web e o do painel |
| Render (API) | `RESEND_API_KEY`, `RESEND_FROM` | Sem elas a recuperação de senha não envia e-mail. O remetente atual, `onboarding@resend.dev`, só entrega para o dono da conta Resend |
| Render (API) | `ASSISTANT_API_KEY` (opcionais: `ASSISTANT_API_URL`, `ASSISTANT_MODEL`) | Assistente IA (Fase 9). Sem a chave, a tela mostra "indisponível" |
| Render (API) | `OWNER_OPEN_ID` | Define qual usuário é admin |
| Painel web | `ADMIN_SESSION_SECRET` | Nova. Usada para assinar a sessão do painel |
| Painel web | `API_TOKEN` | Gerar de novo com o `OWNER_OPEN_ID` |
| Repositório Java | `DB_URL`, `DB_USERNAME`, `DB_PASSWORD` | Só se o projeto legado ainda for usado (não é usado pelo app) |

### Outros pontos antes do deploy
- [ ] Revisar o `docs/RELATORIO-EVOLUCAO.md` e o diff de cada branch.
- [ ] Fazer o merge (ou abrir PR) de `feat/planejamento-financeiro` em `newapp`/`main`, de `fix/seguranca-admin` no painel web e de `fix/remover-credenciais` no Java. As três branches **já estão no GitHub**; nenhum merge foi feito.
- [ ] Atualizar a versão. O `app.config.ts` está em 2.1.2 e o `package.json` em 2.0.0. Por mudar o schema e as telas, isto deve ser pelo menos uma 2.2.0.
- [ ] Mudanças nativas, como `expo-document-picker` para a importação de PDF, exigem um build novo. Um EAS Update (OTA) não basta: o `runtimeVersion` segue a versão do app.

---

## 4. Validação que não dá para automatizar aqui

O ambiente consegue rodar typecheck, lint, testes (com Postgres em Docker), o build do servidor e o bundle Web. **Não consegue rodar Android nem iOS.** Antes de publicar, teste no aparelho:

- [ ] Login, cadastro e recuperação de senha, incluindo o bloqueio por excesso de tentativas.
- [ ] Home: troca de competência, marcar como pago, cards de saldo real, saldo previsto e limite de cartão.
- [ ] Cadastrar despesas parceladas e recorrentes; gerar parcelas tocando duas vezes (não pode duplicar).
- [ ] Editar "só esta ocorrência" e "esta e as futuras".
- [ ] Cartão: fechamento e vencimento, fatura, pagamento parcial, estorno e importação de PDF no Android e no iOS (seletor de arquivos).
- [ ] Renda: salário bruto e líquido, consignado sem data de término, marcar receita como recebida.
- [ ] Orçamento variável e limite seguro.
- [ ] Metas: criar, fazer aportes e tentar usar o mesmo saldo em duas metas (deve ser bloqueado).
- [ ] Planejamento de 1 a 36 meses e gráfico; "Posso comprar?" sem gravar até a confirmação.
- [ ] Assistente IA, com e sem chave configurada.
- [ ] Anúncios: usuário Premium não pode ver nem o banner nem o anúncio de abertura.
- [ ] Excluir conta (todos os dados devem sumir).
- [ ] Modo escuro nas telas novas.

---

## 5. Seus dados pessoais

O script `scripts/seed-dados-pessoais.ts` está pronto (`docs/SEED-DADOS-PESSOAIS.md`). Ele roda em **dry-run** por padrão e só grava com `--execute`. Antes de executar, confirme:

- [ ] **PS5:** a parcela de dezembro é mesmo a **3/6**? Foi deduzida do término em mar/27.
- [ ] **Empréstimo:** a parcela de dezembro é mesmo a **1/2**? Também foi deduzida do término.
- [ ] **GTA 6:** total de R$ 449,90 em 4 parcelas. O script mostra como os centavos ficam distribuídos.
- [ ] **Cartão BB:** quais são os **dias de fechamento e de vencimento**? Sem eles, a competência das faturas não é calculada.
- [ ] Quais parcelamentos e contas fixas são pagos **no cartão BB**? Por padrão, nenhum é vinculado ao cartão (flag `--cartao-bb`).
- [ ] O vale de R$ 991,00 entra como benefício de uso restrito, com status **estimado**: não soma ao saldo bancário.
- [ ] O limite de R$ 600,00 é o orçamento **só das despesas variáveis**, não o limite total.

---

## 6. Fora do escopo desta evolução (continua pendente)

Itens do inventário (`docs/FUNCIONALIDADES.md`) que não fazem parte das fases 0 a 10:

### Código morto ou legado a remover
- `app/uber-earnings.tsx`, duplicata da tela que fica nas abas.
- `app/bank-select.tsx` e `lib/selected-bank.ts`: a tela não é acessível e o `LimitsModal` tem um bug.
- `components/onboarding-checklist.tsx`.
- `hooks/use-nubank-listener.ts`, `lib/nubank-notification-parser.ts`, `lib/notification-expense-storage.ts` e `lib/notification-settings.ts`.
- `app/oauth/callback.tsx` e as rotas OAuth/Manus.
- Arquivos do template sem uso: `server/storage.ts`, `voiceTranscription.ts`, `imageGeneration.ts`, `dataApi.ts` e `export-expenses.ts`.
- `app/dev/theme-lab.tsx`, que hoje está acessível em produção.

### Integrações
- **Pluggy:** o backend existe, mas não há tela. Falta decidir se a integração será ativada ou removida.
- **Nubank por notificação:** está desativado. O mesmo vale: ativar ou remover.

### Experiência de uso
- O modo escuro não fica salvo entre sessões e não segue o tema do sistema.
- O modo Uber também não fica salvo, e o redirecionamento da aba Início não funciona com a tab bar customizada.
- O nome do app aparece de dois jeitos: "Controle de Gastos" no onboarding, no mode-select e no PDF Uber, e "Orgenyx" no resto.
- O PDF dos relatórios só funciona na Web.
- Excluir um devedor deixa o `debtorId` órfão nas despesas, e vincular uma despesa a um devedor não altera o total devido.
- O cadastro não tem confirmação de senha nem validação do formato do e-mail.

### Dados e infraestrutura
- O banco não tem chaves estrangeiras, então a integridade depende do código.
- O `openId` é um `varchar(64)` no formato `email:<email>`, o que faz o cadastro falhar com e-mails longos.
- A tabela `password_reset_tokens` nunca é limpa.
- A API roda no plano gratuito do Render, com cold start de cerca de 80 s. O workflow `keep-warm` só reduz o problema.
- Existe divergência de enums entre `drizzle/schema.ts` e `db-migrate.ts` (`payment_type`).
- `pnpm check` (7 erros de tipo) e `pnpm lint` (12 erros do React Compiler) têm erros antigos, anteriores à evolução. Detalhes em `docs/RELATORIO-EVOLUCAO.md`, seção 7.
