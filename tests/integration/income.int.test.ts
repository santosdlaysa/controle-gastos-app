import { sql } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { User } from "../../drizzle/schema";
import { getDb } from "../../server/db";
import { addMonths, todayISO } from "../../shared/competence";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

const NOW = todayISO().slice(0, 7);

async function countRows(table: string, userId: number) {
  const db = (await getDb())!;
  const rows = await db.execute(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE "userId" = ${userId}`);
  return (rows as unknown as { n: number }[])[0].n;
}

describeDb("renda detalhada (router income)", () => {
  setupTestDb();

  let user: User;
  let api: ReturnType<typeof callerFor>;
  let bankId: number;
  const balance = async () => (await api.bank.getAll()).find((b) => b.id === bankId)?.debitBalance;

  beforeEach(async () => {
    user = await createTestUser();
    api = callerFor(user);
    await api.bank.create({ name: "Conta", debitBalance: 1000 });
    bankId = (await api.bank.getAll())[0].id;
  });

  it("income.update (compatível) grava o mês de referência do líquido", async () => {
    await api.income.update({ salary: 3500.5, vale: 600, other: 0 });
    const row = await api.income.get();
    expect(row).toMatchObject({ salary: "3500.50", salaryMode: "net", netReferenceMonth: NOW });
  });

  it("modo bruto: líquido calculado = bruto − descontos, sem criar despesa", async () => {
    await api.income.updateProfile({ salaryMode: "gross", grossSalaryCents: 700_000, valeCents: 80_000, salaryDay: 5, salaryBankId: bankId });
    await api.income.upsertDeduction({ description: "INSS", nature: "inss", amountCents: 77_000, startMonth: "2020-01" });
    const consig = await api.income.upsertDeduction({ description: "Consignado", nature: "consignado", amountCents: 50_050, startMonth: NOW });
    expect(consig.endPending).toBe(true);

    const s = await api.income.getSummary({ month: NOW });
    expect(s.netSalaryCents).toBe(572_950);
    expect(s.deductionsCents).toBe(127_050);
    expect(s.restrictedBenefitCents).toBe(80_000);
    expect(s.endPendingDeductionIds).toEqual([consig.id]);
    // incomes.salary acompanha o líquido do mês atual (telas antigas)
    expect((await api.income.get())?.salary).toBe("5729.50");
    // desconto em folha nunca vira despesa
    expect(await countRows("expenses", user.id)).toBe(0);
    expect(await balance()).toBe("1000.00");

    await api.income.deleteDeduction({ id: consig.id });
    expect((await api.income.get())?.salary).toBe("6230.00");
  });

  it("modo bruto exige o salário bruto", async () => {
    await expect(api.income.updateProfile({ salaryMode: "gross" })).rejects.toThrow(/bruto/);
  });

  it("consignado com parcelas calcula o término; encerrar sem data grava o mês passado", async () => {
    const d = await api.income.upsertDeduction({ description: "Consignado", nature: "consignado", amountCents: 1000, startMonth: "2026-11", installmentTotal: 24 });
    expect(d.endMonth).toBe("2028-10");
    expect(d.endPending).toBe(false);
    const ended = await api.income.upsertDeduction({ id: d.id, description: "Consignado", nature: "consignado", amountCents: 1000, startMonth: "2020-01", status: "ended" });
    expect(ended.endMonth).not.toBeNull();
    expect(ended.endMonth! < NOW).toBe(true);
    await expect(
      api.income.upsertDeduction({ description: "X", nature: "outro", amountCents: 1, startMonth: "2026-05", endMonth: "2026-04" }),
    ).rejects.toThrow(/término/);
    expect(await api.income.listDeductions()).toHaveLength(1);
  });

  it("receita extra: prevista → recebida soma ao saldo; desfazer estorna", async () => {
    const r = await api.income.upsertRevenue({ description: "Freela", kind: "extra", amountCents: 150_000, bankId, expectedDate: `${NOW}-01` });
    expect(r.competence).toBe(NOW);
    let s = await api.income.getSummary({ month: NOW });
    expect(s.revenues[0]).toMatchObject({ status: "confirmado", received: false });
    expect(s.revenuesPendingCents).toBe(150_000);

    const res = await api.income.markReceived({ revenueId: r.id, receivedDate: `${NOW}-02`, amountCents: 140_050, adjustBalance: true });
    expect(res.balanceApplied).toBe(true);
    expect(await balance()).toBe("2400.50");
    s = await api.income.getSummary({ month: NOW });
    expect(s.revenues[0]).toMatchObject({ status: "efetivo", amountCents: 140_050, expectedCents: 150_000 });
    expect(s.revenuesReceivedCents).toBe(140_050);

    await expect(
      api.income.markReceived({ revenueId: r.id, receivedDate: `${NOW}-02`, amountCents: 1, adjustBalance: true }),
    ).rejects.toThrow(/já foi marcada/);

    await api.income.unmarkReceived({ revenueId: r.id });
    expect(await balance()).toBe("1000.00");
    expect((await api.income.getSummary({ month: NOW })).revenues[0].status).toBe("confirmado");
  });

  it("estorno vai para a conta em que o valor entrou, mesmo se a receita mudar de conta", async () => {
    await api.bank.create({ name: "Outra", debitBalance: 0 });
    const otherId = (await api.bank.getAll()).find((b) => b.name === "Outra")!.id;
    const r = await api.income.upsertRevenue({ description: "Venda", kind: "extraordinary", amountCents: 10_000, bankId, competence: NOW });
    await api.income.markReceived({ revenueId: r.id, receivedDate: `${NOW}-03`, amountCents: 10_000, adjustBalance: true });
    await api.income.upsertRevenue({ id: r.id, description: "Venda", kind: "extraordinary", amountCents: 10_000, bankId: otherId, competence: NOW });
    await api.income.deleteRevenue({ id: r.id });
    expect(await balance()).toBe("1000.00");
    expect((await api.bank.getAll()).find((b) => b.id === otherId)?.debitBalance).toBe("0.00");
  });

  it("receita recorrente: recebimento por competência; benefício restrito não mexe no saldo", async () => {
    const r = await api.income.upsertRevenue({ description: "Aluguel", kind: "recurring", amountCents: 120_000, bankId, startMonth: "2026-01", dayOfMonth: 10 });
    const va = await api.income.upsertRevenue({ description: "VA extra", kind: "recurring", amountCents: 30_000, bankId, isRestricted: true, startMonth: "2026-01" });

    await api.income.markReceived({ revenueId: r.id, competence: NOW, receivedDate: `${NOW}-10`, amountCents: 120_000, adjustBalance: true });
    const vaRes = await api.income.markReceived({ revenueId: va.id, competence: NOW, receivedDate: `${NOW}-10`, amountCents: 30_000, adjustBalance: true });
    expect(vaRes.balanceApplied).toBe(false);
    expect(await balance()).toBe("2200.00");

    await expect(
      api.income.markReceived({ revenueId: r.id, competence: NOW, receivedDate: `${NOW}-11`, amountCents: 1, adjustBalance: false }),
    ).rejects.toThrow(/já foi marcada/);
    await expect(
      api.income.markReceived({ revenueId: r.id, competence: "2025-12", receivedDate: "2025-12-10", amountCents: 1, adjustBalance: false }),
    ).rejects.toThrow(/vigente/);

    const s = await api.income.getSummary({ month: NOW });
    expect(s.revenuesReceivedCents).toBe(120_000);
    expect(s.restrictedBenefitCents).toBe(30_000);
    const list = await api.income.listRevenues({ from: NOW, to: NOW });
    expect(list.find((x) => x.id === r.id)?.receipts).toHaveLength(1);

    await api.income.unmarkReceived({ revenueId: r.id, competence: NOW });
    expect(await balance()).toBe("1000.00");
    await expect(api.income.unmarkReceived({ revenueId: r.id, competence: NOW })).rejects.toThrow(/não encontrado/);
  });

  it("não troca receita recorrente por avulsa", async () => {
    const r = await api.income.upsertRevenue({ description: "Aluguel", kind: "recurring", amountCents: 100, startMonth: NOW });
    await expect(api.income.upsertRevenue({ id: r.id, description: "Aluguel", kind: "extra", amountCents: 100, competence: NOW })).rejects.toThrow(
      /recorrente/,
    );
  });

  it("isolamento: B não lê nem altera renda, descontos e receitas de A", async () => {
    await api.income.updateProfile({ netCents: 500_000 });
    const d = await api.income.upsertDeduction({ description: "Plano", nature: "plano", amountCents: 100, startMonth: NOW });
    const r = await api.income.upsertRevenue({ description: "Freela", kind: "extra", amountCents: 100, competence: NOW, bankId });

    const other = await createTestUser();
    const b = callerFor(other);
    expect(await b.income.get()).toBeNull();
    expect(await b.income.listDeductions()).toEqual([]);
    expect(await b.income.listRevenues()).toEqual([]);
    expect((await b.income.getSummary({ month: NOW })).netSalaryCents).toBe(0);

    await expect(b.income.upsertDeduction({ id: d.id, description: "x", nature: "outro", amountCents: 1, startMonth: NOW })).rejects.toThrow(/não encontrado/);
    await expect(b.income.deleteDeduction({ id: d.id })).rejects.toThrow(/não encontrado/);
    await expect(b.income.upsertRevenue({ id: r.id, description: "x", kind: "extra", amountCents: 1, competence: NOW })).rejects.toThrow(/não encontrada/);
    await expect(b.income.deleteRevenue({ id: r.id })).rejects.toThrow(/não encontrada/);
    await expect(
      b.income.markReceived({ revenueId: r.id, receivedDate: `${NOW}-01`, amountCents: 1, adjustBalance: true }),
    ).rejects.toThrow(/não encontrada/);
    // conta de A não pode ser usada por B
    await expect(b.income.upsertRevenue({ description: "x", kind: "extra", amountCents: 1, competence: NOW, bankId })).rejects.toThrow(/Conta/);
    await expect(b.income.updateProfile({ salaryBankId: bankId })).rejects.toThrow(/Conta/);

    expect(await api.income.listDeductions()).toHaveLength(1);
    expect((await api.income.listRevenues())[0].receivedDate).toBeNull();
    expect(await balance()).toBe("1000.00");
  });

  it("cartão de crédito não pode receber receita", async () => {
    await api.bank.create({ name: "Cartão", isCredit: true });
    const cardId = (await api.bank.getAll()).find((x) => x.name === "Cartão")!.id;
    await expect(api.income.upsertRevenue({ description: "x", kind: "extra", amountCents: 1, competence: NOW, bankId: cardId })).rejects.toThrow(
      /cartão/,
    );
  });
  it("encerrar consignado parcelado antes do fim (quitação) tira o desconto dos meses seguintes", async () => {
    await api.income.updateProfile({ salaryMode: "gross", grossSalaryCents: 500_000 });
    const start = addMonths(NOW, -3);
    const d = await api.income.upsertDeduction({ description: "Consignado", nature: "consignado", amountCents: 40_000, startMonth: start, installmentTotal: 48 });
    expect((await api.income.getSummary({ month: NOW })).netSalaryCents).toBe(460_000);

    const input = { id: d.id, description: "Consignado", nature: "consignado" as const, amountCents: 40_000, startMonth: start, installmentTotal: 48, status: "ended" as const };
    const ended = await api.income.upsertDeduction(input);
    const last = addMonths(NOW, -1);
    expect(ended.endMonth).toBe(last);
    expect((await api.income.getSummary({ month: NOW })).netSalaryCents).toBe(500_000);
    expect((await api.income.getSummary({ month: last })).netSalaryCents).toBe(460_000);
    expect((await api.income.get())?.salary).toBe("5000.00");
    // salvar de novo (mesmas parcelas) não estende o término já gravado
    expect((await api.income.upsertDeduction(input)).endMonth).toBe(last);
  });

  it("dois recebimentos simultâneos da mesma receita extra somam ao saldo uma vez só", async () => {
    const r = await api.income.upsertRevenue({ description: "Freela", kind: "extra", amountCents: 50_000, bankId, competence: NOW });
    const mark = () => api.income.markReceived({ revenueId: r.id, receivedDate: `${NOW}-05`, amountCents: 50_000, adjustBalance: true });
    const results = await Promise.allSettled([mark(), mark(), mark()]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await balance()).toBe("1500.00");

    const undo = () => api.income.unmarkReceived({ revenueId: r.id });
    const undone = await Promise.allSettled([undo(), undo()]);
    expect(undone.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await balance()).toBe("1000.00");
  });

  it("conta que virou cartão de crédito não recebe o valor", async () => {
    const r = await api.income.upsertRevenue({ description: "Freela", kind: "extra", amountCents: 10_000, bankId, competence: NOW });
    await api.bank.updateLimits({ id: bankId, isCredit: true });
    const res = await api.income.markReceived({ revenueId: r.id, receivedDate: `${NOW}-05`, amountCents: 10_000, adjustBalance: true });
    expect(res.balanceApplied).toBe(false);
    expect(await balance()).toBe("1000.00");
  });

  it("excluir a conta limpa a conta do salário e das receitas", async () => {
    await api.income.updateProfile({ netCents: 300_000, salaryBankId: bankId });
    const r = await api.income.upsertRevenue({ description: "Aluguel", kind: "recurring", amountCents: 100, startMonth: NOW, bankId });
    await api.bank.delete({ id: bankId });
    expect((await api.income.get())?.salaryBankId).toBeNull();
    expect((await api.income.listRevenues()).find((x) => x.id === r.id)?.bankId).toBeNull();
    await api.income.updateProfile({ netCents: 310_000, salaryDay: 5 });
    await expect(api.income.updateProfile({ salaryBankId: bankId })).rejects.toThrow("Conta não encontrada");
  });

  it("não muda a vigência de receita recorrente deixando recebimentos de fora", async () => {
    const base = { description: "Aluguel", kind: "recurring" as const, amountCents: 100_000, bankId };
    const r = await api.income.upsertRevenue({ ...base, startMonth: addMonths(NOW, -2) });
    await api.income.markReceived({ revenueId: r.id, competence: NOW, receivedDate: `${NOW}-10`, amountCents: 100_000, adjustBalance: true });
    await expect(api.income.upsertRevenue({ id: r.id, ...base, startMonth: addMonths(NOW, 1) })).rejects.toThrow(/fora do novo período/);
    await expect(api.income.upsertRevenue({ id: r.id, ...base, startMonth: addMonths(NOW, -2), endMonth: addMonths(NOW, -1) })).rejects.toThrow(
      /fora do novo período/,
    );
    await api.income.upsertRevenue({ id: r.id, ...base, startMonth: NOW, endMonth: NOW });
    expect(await balance()).toBe("2000.00");
  });
});
