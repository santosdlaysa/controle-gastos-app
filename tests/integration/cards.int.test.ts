import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { expenses, type User } from "../../drizzle/schema";
import { addMonths, todayISO } from "../../shared/competence";
import { getDb } from "../../server/db";
import { makeTextPdf } from "../helpers/pdf";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

const at = (date: string) => `${date}T15:00:00.000Z`; // meio-dia em Brasília

async function count(table: string, userId: number): Promise<number> {
  const db = (await getDb())!;
  const rows = await db.execute(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE "userId" = ${userId}`);
  return (rows as unknown as { n: number }[])[0].n;
}

describeDb("cartões de crédito e faturas", () => {
  setupTestDb();

  let user: User;
  let api: ReturnType<typeof callerFor>;
  let cardId: number;
  let accountId: number;

  const balance = async () => (await api.bank.getById({ id: accountId }))?.debitBalance;
  const buy = (name: string, value: number, date: string, over: Record<string, unknown> = {}) =>
    api.expense.create({ name, category: "outro", value, date: at(date), month: date.slice(0, 7), bank: "Cartão", paymentType: "credit", ...over });
  const invoice = (competence: string) => api.card.getInvoice({ bankId: cardId, competence });

  beforeEach(async () => {
    user = await createTestUser();
    api = callerFor(user);
    accountId = (await api.bank.create({ name: "Conta", debitBalance: 1000 })).id;
    // Fecha dia 5, vence dia 12
    cardId = (await api.bank.create({ name: "Cartão", isCredit: true, creditLimit: 5000, closingDay: 5, dueDay: 12 })).id;
  });

  describe("competência da fatura", () => {
    it("compra antes do fechamento fica na fatura do mês; no dia do fechamento, na seguinte", async () => {
      await buy("Antes", 10, "2026-03-04");
      await buy("No dia", 20, "2026-03-05");
      await buy("Depois", 30, "2026-03-20");

      const march = await invoice("2026-03");
      const april = await invoice("2026-04");
      expect(march.items.map((i) => i.name)).toEqual(["Antes"]);
      expect(april.items.map((i) => i.name).sort()).toEqual(["Depois", "No dia"]);
      expect(april.totalCents).toBe(5000);
      expect(april.closingDate).toBe("2026-04-05");
      expect(april.dueDate).toBe("2026-04-12");
      // expenses.month continua sendo o mês do lançamento
      expect((await api.expense.getByMonth({ month: "2026-03" })).map((e) => e.invoiceMonth).sort()).toEqual([
        "2026-03",
        "2026-04",
        "2026-04",
      ]);
    });

    it("parcelas caem em faturas consecutivas a partir da fatura da 1ª", async () => {
      await buy("Sofá", 300, "2026-01-31", { installments: { total: 3, amountMode: "total" } });
      for (const [c, n] of [["2026-02", 1], ["2026-03", 2], ["2026-04", 3]] as const) {
        const inv = await invoice(c);
        expect(inv.items.map((i) => i.installmentNumber)).toEqual([n]);
        expect(inv.totalCents).toBe(10000);
      }
    });

    it("prévia do próximo mês usa a fatura no crédito sem mover nem duplicar despesas", async () => {
      const december = "2026-12";
      const january = "2027-01";
      const february = "2027-02";
      const tv = await buy("TV", 232.90, `${december}-04`, { invoice: { cardId, month: january } });
      const inJanuary = await buy("Compra em janeiro", 50, `${january}-03`);
      const laterInvoice = await buy("Compra para fevereiro", 30, `${january}-10`);
      const cash = await api.expense.create({
        name: "Ônibus", category: "outro", value: 10, date: at(`${january}-11`), month: january,
      });
      const otherUser = callerFor(await createTestUser());
      await otherUser.expense.create({
        name: "Outra pessoa", category: "outro", value: 99, date: at(`${january}-11`), month: january,
      });

      const byInvoice = await api.expense.getByMonth({ month: january, byInvoice: true });
      expect(byInvoice.map(e => e.id).sort()).toEqual([tv.id, inJanuary.id, cash.id].sort());
      expect(byInvoice.find(e => e.id === tv.id)).toMatchObject({ month: december, date: at(`${december}-04`), invoiceMonth: january });
      expect((await api.expense.getByMonth({ month: january })).map(e => e.id).sort()).toEqual([inJanuary.id, laterInvoice.id, cash.id].sort());
      expect((await api.expense.getByMonth({ month: february, byInvoice: true })).map(e => e.id)).toEqual([laterInvoice.id]);
    });

    it("trocar a data move a compra de fatura; despesa antiga só com o nome do cartão entra pela competência do mês", async () => {
      const { id } = await buy("Mercado", 40, "2026-03-04");
      await api.expense.update({ id, date: at("2026-03-06") });
      expect((await invoice("2026-03")).items).toHaveLength(0);
      expect((await invoice("2026-04")).items.map((i) => i.id)).toEqual([id]);

      // Legado: sem bankId nem invoiceMonth
      const db = (await getDb())!;
      await db.insert(expenses).values({
        userId: user.id, name: "Antiga", category: "outro", value: "15.00", date: at("2026-03-28"), month: "2026-03",
        bank: "Cartão", paymentType: "credit",
      });
      expect((await invoice("2026-03")).items.map((i) => i.name)).toEqual(["Antiga"]);
      expect((await api.expense.getByBank({ bankId: cardId, paymentType: "credit" })).map((e) => e.name).sort()).toEqual([
        "Antiga",
        "Mercado",
      ]);
    });

    it("mudar o fechamento recalcula as compras não pagas do mês atual em diante", async () => {
      const now = todayISO().slice(0, 7);
      const past = addMonths(now, -2);
      await buy("Passada", 10, `${past}-10`);
      await buy("Atual", 10, `${now}-10`);
      // Dia 10 >= fechamento 5: fatura seguinte
      expect((await invoice(addMonths(now, 1))).items.map((i) => i.name)).toEqual(["Atual"]);

      await api.bank.updateLimits({ id: cardId, closingDay: 15, dueDay: 25 });
      expect((await invoice(now)).items.map((i) => i.name)).toEqual(["Atual"]);
      // A passada fica onde estava
      expect((await invoice(addMonths(past, 1))).items.map((i) => i.name)).toEqual(["Passada"]);
      expect((await api.bank.getById({ id: cardId }))?.closingDay).toBe(15);
    });

    it("fechamento e vencimento são informados juntos", async () => {
      await expect(api.bank.updateLimits({ id: cardId, closingDay: 10 })).rejects.toThrow("fechamento");
    });
  });

  describe("pagamento", () => {
    beforeEach(async () => {
      await buy("Mercado", 100, "2026-03-10");
      await buy("Farmácia", 150, "2026-03-12");
    });

    it("pagamento parcial e depois total: debita a conta escolhida sem duplicar despesas", async () => {
      const before = await count("expenses", user.id);
      const monthTotal = async () =>
        (await api.expense.getByMonth({ month: "2026-03" })).reduce((s, e) => s + Math.round(Number(e.value) * 100), 0);
      const totalBefore = await monthTotal();

      const partial = await api.card.payInvoice({
        bankId: cardId, competence: "2026-04", amountCents: 10000, paymentBankId: accountId, paidAt: "2026-04-10", clientRequestId: "req-parcial-1",
      });
      expect(partial).toMatchObject({ status: "partial", totalCents: 25000, paidCents: 10000, remainingCents: 15000, duplicate: false });
      expect(await balance()).toBe("900.00");

      const full = await api.card.payInvoice({
        bankId: cardId, competence: "2026-04", amountCents: 15000, paymentBankId: accountId, paidAt: "2026-04-12", clientRequestId: "req-total-1",
      });
      expect(full).toMatchObject({ status: "paid", paidCents: 25000, remainingCents: 0 });
      expect(await balance()).toBe("750.00");

      // Nenhuma despesa nova e o total do mês não muda (sem contagem dupla)
      expect(await count("expenses", user.id)).toBe(before);
      expect(await monthTotal()).toBe(totalBefore);
      const inv = await invoice("2026-04");
      expect(inv.items.every((i) => i.paid)).toBe(true);
      expect(inv.payments.map((p) => p.amountCents)).toEqual([10000, 15000]);
      expect(inv.payments[0].paymentBankName).toBe("Conta");
    });

    it("mesmo clientRequestId não paga duas vezes", async () => {
      const input = { bankId: cardId, competence: "2026-04", amountCents: 5000, paymentBankId: accountId, paidAt: "2026-04-10", clientRequestId: "req-repetido" };
      const first = await api.card.payInvoice(input);
      const again = await api.card.payInvoice(input);
      expect(again.duplicate).toBe(true);
      expect(again.paymentId).toBe(first.paymentId);
      expect(await count("credit_card_payments", user.id)).toBe(1);
      expect(await balance()).toBe("950.00");
    });

    it("mesmo pagamento total enviado duas vezes em paralelo: um registro e um desconto", async () => {
      const input = { bankId: cardId, competence: "2026-04", amountCents: 25000, paymentBankId: accountId, paidAt: "2026-04-10", clientRequestId: "req-paralelo" };
      const results = await Promise.all([api.card.payInvoice(input), api.card.payInvoice(input)]);
      expect(results.map((r) => r.status)).toEqual(["paid", "paid"]);
      expect(results[0].paymentId).toBe(results[1].paymentId);
      expect(await count("credit_card_payments", user.id)).toBe(1);
      expect(await balance()).toBe("750.00");
    });

    it("compra lançada numa fatura já paga: pagar o restante marca também a compra nova", async () => {
      await api.card.payInvoice({ bankId: cardId, competence: "2026-04", amountCents: 25000, paidAt: "2026-04-10", clientRequestId: "req-antes" });
      const { id } = await buy("Esquecida", 30, "2026-03-20");
      expect(await invoice("2026-04")).toMatchObject({ status: "partial", remainingCents: 3000 });

      await api.card.payInvoice({ bankId: cardId, competence: "2026-04", amountCents: 3000, paidAt: "2026-04-11", clientRequestId: "req-resto" });
      const inv = await invoice("2026-04");
      expect(inv.status).toBe("paid");
      expect(inv.items.find((i) => i.id === id)?.paid).toBe(true);
      expect(inv.items.every((i) => i.paid)).toBe(true);
    });

    it("valor acima do restante é recusado; pago por fora não mexe em saldo", async () => {
      await expect(
        api.card.payInvoice({ bankId: cardId, competence: "2026-04", amountCents: 25001, paidAt: "2026-04-10", clientRequestId: "req-acima" }),
      ).rejects.toThrow("restante");
      await api.card.payInvoice({ bankId: cardId, competence: "2026-04", amountCents: 25000, paidAt: "2026-04-10", clientRequestId: "req-fora" });
      expect(await balance()).toBe("1000.00");
      await expect(
        api.card.payInvoice({ bankId: cardId, competence: "2026-04", amountCents: 1, paidAt: "2026-04-10", clientRequestId: "req-paga" }),
      ).rejects.toThrow("não tem valor a pagar");
    });

    it("excluir o pagamento devolve o saldo e reabre a fatura", async () => {
      const paid = await api.card.payInvoice({
        bankId: cardId, competence: "2026-04", amountCents: 25000, paymentBankId: accountId, paidAt: "2026-04-10", clientRequestId: "req-desfazer",
      });
      expect(await balance()).toBe("750.00");
      await api.card.deletePayment({ paymentId: paid.paymentId });
      expect(await balance()).toBe("1000.00");
      const inv = await invoice("2026-04");
      expect(inv.status).toBe("closed");
      expect(inv.items.some((i) => i.paid)).toBe(false);
    });

    it("conta sem saldo definido: o pagamento não desconta e a exclusão não devolve", async () => {
      const semSaldo = (await api.bank.create({ name: "SemSaldo" })).id;
      const paid = await api.card.payInvoice({
        bankId: cardId, competence: "2026-04", amountCents: 1000, paymentBankId: semSaldo, paidAt: "2026-04-10", clientRequestId: "req-sem-saldo",
      });
      await api.bank.updateLimits({ id: semSaldo, debitBalance: 50 });
      await api.card.deletePayment({ paymentId: paid.paymentId });
      expect((await api.bank.getById({ id: semSaldo }))?.debitBalance).toBe("50.00");
    });
  });

  describe("estornos, créditos e ajustes", () => {
    it("estorno abate a fatura sem virar despesa negativa", async () => {
      const { id } = await buy("Tênis", 200, "2026-03-10");
      const { id: creditId } = await api.card.addCredit({
        bankId: cardId, competence: "2026-04", kind: "refund", amountCents: 5000, description: "Estorno Tênis", relatedExpenseId: id,
      });
      await api.card.addCredit({ bankId: cardId, competence: "2026-04", kind: "adjustment", amountCents: 1000, description: "Ajuste" });

      const inv = await invoice("2026-04");
      expect(inv).toMatchObject({ purchasesCents: 20000, creditsCents: -4000, totalCents: 16000 });
      expect(inv.credits.map((c) => [c.kind, c.amountCents])).toEqual([["refund", -5000], ["adjustment", 1000]]);
      // Histórico e listas continuam somando só as despesas
      expect((await api.expense.getByMonth({ month: "2026-03" })).map((e) => e.value)).toEqual(["200.00"]);

      // Pagar o total já com o estorno
      await api.card.payInvoice({ bankId: cardId, competence: "2026-04", amountCents: 16000, paidAt: "2026-04-10", clientRequestId: "req-estorno" });
      expect((await invoice("2026-04")).status).toBe("paid");
      // Sem o estorno a fatura volta a ter saldo
      await api.card.deleteCredit({ creditId });
      expect(await invoice("2026-04")).toMatchObject({ status: "partial", remainingCents: 5000 });
    });

    it("estorno exige valor positivo; despesa relacionada precisa ser do usuário", async () => {
      await expect(
        api.card.addCredit({ bankId: cardId, competence: "2026-04", kind: "refund", amountCents: -10, description: "x" }),
      ).rejects.toThrow();
      const other = callerFor(await createTestUser());
      const { id } = await other.expense.create({ name: "Dele", category: "outro", value: 1, date: at("2026-03-01"), month: "2026-03" });
      await expect(
        api.card.addCredit({ bankId: cardId, competence: "2026-04", kind: "refund", amountCents: 10, description: "x", relatedExpenseId: id }),
      ).rejects.toThrow("não encontrada");
    });
  });

  describe("limite e previsão", () => {
    it("limite disponível considera parcelas futuras, estornos e pagamentos", async () => {
      const now = todayISO().slice(0, 7);
      await buy("Parcelado", 1200, `${now}-01`, { installments: { total: 6, amountMode: "total" } });
      const [summary] = await api.card.getSummaries({ month: now });
      expect(summary.creditLimitCents).toBe(500000);
      expect(summary.availableLimitCents).toBe(500000 - 120000);
    });

    it("lista as próximas faturas com a previsão das recorrências ainda não lançadas", async () => {
      const now = todayISO().slice(0, 7);
      await api.recurrence.create({
        name: "Streaming", category: "lazer", amountCents: 3990, dayOfMonth: 20, startMonth: now, paymentType: "credit", bankId: cardId,
      });
      const list = await api.card.listInvoices({ bankId: cardId, from: addMonths(now, 1), count: 4 });
      expect(list).toHaveLength(4);
      // Meses ainda não lançados aparecem como previsão (dia 20: fatura seguinte)
      expect(list[3].forecastCents).toBe(3990);
      // Materializar o mês atual tira a previsão e põe o valor na fatura
      await api.expense.getByMonth({ month: now });
      const after = await api.card.listInvoices({ bankId: cardId, from: addMonths(now, 1), count: 1 });
      expect(after[0]).toMatchObject({ purchasesCents: 3990, forecastCents: 0 });
    });
  });

  describe("isolamento", () => {
    it("outro usuário não vê nem paga a fatura, nem usa a conta de outro", async () => {
      await buy("Mercado", 100, "2026-03-10");
      const other = callerFor(await createTestUser());
      await expect(other.card.getInvoice({ bankId: cardId, competence: "2026-04" })).rejects.toThrow("Cartão não encontrado");
      await expect(
        other.card.payInvoice({ bankId: cardId, competence: "2026-04", amountCents: 100, paidAt: "2026-04-10", clientRequestId: "req-intruso" }),
      ).rejects.toThrow("Cartão não encontrado");
      expect(await other.bank.getById({ id: cardId })).toBeNull();
      const otherCard = (await other.bank.create({ name: "Meu cartão", isCredit: true })).id;
      await expect(
        other.card.payInvoice({ bankId: otherCard, competence: "2026-04", amountCents: 100, paymentBankId: accountId, paidAt: "2026-04-10", clientRequestId: "req-conta-alheia" }),
      ).rejects.toThrow("Conta de pagamento não encontrada");
      expect(await balance()).toBe("1000.00");
    });
  });

  describe("migração bank → bankId", () => {
    it("conta recriada com o mesmo nome volta a ligar as despesas antigas", async () => {
      await buy("Mercado", 100, "2026-03-10");
      await api.bank.delete({ id: cardId });
      const [orphan] = await api.expense.getByMonth({ month: "2026-03" });
      expect(orphan).toMatchObject({ bank: "Cartão", bankId: null });

      const recreated = await api.bank.create({ name: "Cartão", isCredit: true, closingDay: 5, dueDay: 12 });
      const [relinked] = await api.expense.getByMonth({ month: "2026-03" });
      expect(relinked).toMatchObject({ bankId: recreated.id, invoiceMonth: "2026-04" });
    });
  });

  describe("importação de fatura em PDF", () => {
    const pdf = makeTextPdf([
      "Fatura do cartao - Banco Exemplo",
      "Vencimento: 12/04/2026",
      "Total a pagar R$ 359,90",
      "06/03 Mercado Bom Preco 150,00",
      "06/03 Mercado Bom Preco 150,00",
      "10/03 Loja de Moveis Parcela 2/10 99,90",
      "15/03 Estorno Loja X -40,00",
    ]).toString("base64");

    it("prévia não grava nada e mostra a diferença para o que já foi lançado", async () => {
      await buy("Mercado lançado à mão", 150, "2026-03-06");
      const before = await Promise.all(["expenses", "card_credits", "credit_card_invoices"].map((t) => count(t, user.id)));

      const preview = await api.card.importPreview({ bankId: cardId, fileBase64: pdf });
      expect(await Promise.all(["expenses", "card_credits", "credit_card_invoices"].map((t) => count(t, user.id)))).toEqual(before);

      expect(preview.competence).toBe("2026-04");
      expect(preview.statedTotalCents).toBe(35990);
      expect(preview.importedTotalCents).toBe(15000 + 15000 + 9990 - 4000);
      expect(preview.existingTotalCents).toBe(15000);
      expect(preview.differenceCents).toBe(35990 - 15000);
      // O lançamento feito à mão (mesma data e valor) aparece como duplicado de um dos dois
      expect(preview.items.map((i) => i.duplicateOf?.kind ?? null)).toEqual(["expense", null, null, null]);
    });

    it("confirmar duas vezes não duplica; nova prévia marca tudo como já importado", async () => {
      const preview = await api.card.importPreview({ bankId: cardId, fileBase64: pdf });
      const items = preview.items.map(({ duplicateOf: _d, ...item }) => item);
      const first = await api.card.importConfirm({ bankId: cardId, competence: preview.competence, items });
      expect(first).toEqual({ createdExpenses: 3, createdCredits: 1, skipped: 0 });
      const second = await api.card.importConfirm({ bankId: cardId, competence: preview.competence, items });
      expect(second).toEqual({ createdExpenses: 0, createdCredits: 0, skipped: 4 });

      const inv = await invoice("2026-04");
      expect(inv.totalCents).toBe(35990);
      expect(inv.items).toHaveLength(3);
      const parcel = inv.items.find((i) => i.installmentNumber === 2)!;
      expect(parcel).toMatchObject({ installmentTotal: 10, month: "2026-04", source: "import", invoiceMonth: "2026-04" });
      // Importação não mexe em saldo
      expect(await balance()).toBe("1000.00");

      const again = await api.card.importPreview({ bankId: cardId, fileBase64: pdf });
      expect(again.items.every((i) => i.duplicateOf)).toBe(true);
      expect(again.differenceCents).toBe(0);
    });

    it("arquivo inválido devolve erro genérico", async () => {
      await expect(
        api.card.importPreview({ bankId: cardId, fileBase64: Buffer.from("nada").toString("base64") }),
      ).rejects.toThrow("não é um PDF");
    });
  });
});
