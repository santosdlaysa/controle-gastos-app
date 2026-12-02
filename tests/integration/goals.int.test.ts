import { sql } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { User } from "../../drizzle/schema";
import { getDb } from "../../server/db";
import { addMonths, todayISO } from "../../shared/competence";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

const TODAY = todayISO();
const NOW = TODAY.slice(0, 7);

let reqSeq = 0;
const req = () => `req-${Date.now()}-${++reqSeq}`;

describeDb("metas financeiras (router goal)", () => {
  setupTestDb();

  let user: User;
  let api: ReturnType<typeof callerFor>;

  beforeEach(async () => {
    user = await createTestUser();
    api = callerFor(user);
  });

  const balanceOf = async (id: number) => {
    const b = await api.bank.getById({ id });
    return b?.debitBalance == null ? null : Math.round(Number(b.debitBalance) * 100);
  };

  it("cria meta com valor inicial, aporte planejado e data limite; progresso e projeção vêm do servidor", async () => {
    const bank = await api.bank.create({ name: "Conta", debitBalance: 5000 });
    const { id } = await api.goal.upsert({
      name: "Carro",
      kind: "car",
      icon: "directions-car",
      targetAmountCents: 1_000_000,
      initialAmountCents: 200_000,
      plannedMonthlyCents: 100_000,
      targetMonth: addMonths(NOW, 11),
      bankId: bank.id,
    });
    await api.goal.contribute({ goalId: id, amountCents: 50_000, date: TODAY, clientRequestId: req() });

    const { goals, allocation } = await api.goal.list();
    expect(goals).toHaveLength(1);
    const g = goals[0];
    expect(g).toMatchObject({ name: "Carro", kind: "car", icon: "directions-car", bankName: "Conta", status: "active" });
    expect(g.progress).toMatchObject({
      savedCents: 250_000,
      remainingCents: 750_000,
      percent: 25,
      monthTargetCents: 100_000,
      monthTargetSource: "planned",
      monthContributedCents: 50_000,
      monthPendingCents: 50_000,
    });
    // 50.000 que faltam no mês + 7 meses de 100.000 → conclui 7 meses depois
    expect(g.progress.projection).toMatchObject({ basis: "planned", projectedMonth: addMonths(NOW, 7), meetsDeadline: true });
    expect(allocation).toMatchObject({ availableCents: 500_000, reservedCents: 250_000, freeCents: 250_000, overallocated: false });

    const detail = await api.goal.get({ id });
    expect(detail.contributions).toHaveLength(1);
    expect(detail.schedule).toHaveLength(6);
    // Reserva na mesma conta não move saldo
    expect(await balanceOf(bank.id)).toBe(500_000);
  });

  it("aporte acima do saldo livre é rejeitado", async () => {
    const bank = await api.bank.create({ name: "Conta", debitBalance: 1000 });
    const { id } = await api.goal.upsert({ name: "Viagem", kind: "travel", targetAmountCents: 500_000, bankId: bank.id });
    await api.goal.contribute({ goalId: id, amountCents: 80_000, date: TODAY, clientRequestId: req() });
    await expect(api.goal.contribute({ goalId: id, amountCents: 20_001, date: TODAY, clientRequestId: req() })).rejects.toThrow(
      /Conta não tem saldo livre suficiente: R\$ 200,00/,
    );
    await api.goal.contribute({ goalId: id, amountCents: 20_000, date: TODAY, clientRequestId: req() });
    // Valor inicial também conta como reserva
    await expect(api.goal.upsert({ name: "Outra", targetAmountCents: 10_000, initialAmountCents: 1 })).rejects.toThrow(/Saldo livre insuficiente/);
  });

  it("o mesmo saldo não pode ser contado em duas metas", async () => {
    const bank = await api.bank.create({ name: "Conta", debitBalance: 1000 });
    const a = await api.goal.upsert({ name: "Reserva", kind: "emergency", targetAmountCents: 100_000, bankId: bank.id });
    const b = await api.goal.upsert({ name: "Viagem", kind: "travel", targetAmountCents: 100_000, bankId: bank.id });
    const c = await api.goal.upsert({ name: "Sem conta", targetAmountCents: 100_000 });
    await api.goal.contribute({ goalId: a.id, amountCents: 100_000, date: TODAY, clientRequestId: req() });
    await expect(api.goal.contribute({ goalId: b.id, amountCents: 1, date: TODAY, clientRequestId: req() })).rejects.toThrow(/saldo livre/);
    await expect(api.goal.contribute({ goalId: c.id, amountCents: 1, date: TODAY, clientRequestId: req() })).rejects.toThrow(/Saldo livre insuficiente/);

    // Em paralelo: só cabe um dos dois aportes de 600
    await api.goal.contribute({ goalId: a.id, amountCents: -100_000, date: TODAY, clientRequestId: req() });
    const results = await Promise.allSettled([
      api.goal.contribute({ goalId: a.id, amountCents: 60_000, date: TODAY, clientRequestId: req() }),
      api.goal.contribute({ goalId: b.id, amountCents: 60_000, date: TODAY, clientRequestId: req() }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await api.goal.list()).allocation.reservedCents).toBe(60_000);
  });

  it("resgate não passa do guardado; concluir a meta libera a reserva", async () => {
    const bank = await api.bank.create({ name: "Conta", debitBalance: 1000 });
    const goal = { name: "Celular", targetAmountCents: 50_000, bankId: bank.id };
    const { id } = await api.goal.upsert(goal);
    await api.goal.contribute({ goalId: id, amountCents: 50_000, date: TODAY, clientRequestId: req() });
    await expect(api.goal.contribute({ goalId: id, amountCents: -50_001, date: TODAY, clientRequestId: req() })).rejects.toThrow(/maior que o valor guardado/);

    await api.goal.upsert({ id, ...goal, status: "done" });
    expect((await api.goal.list()).allocation.reservedCents).toBe(0);
    await expect(api.goal.contribute({ goalId: id, amountCents: 1, date: TODAY, clientRequestId: req() })).rejects.toThrow(/não recebe aportes/);
    // Reativar volta a reservar e é validado
    const other = await api.goal.upsert({ name: "Outra", targetAmountCents: 100_000, bankId: bank.id });
    await api.goal.contribute({ goalId: other.id, amountCents: 60_000, date: TODAY, clientRequestId: req() });
    await expect(api.goal.upsert({ id, ...goal, status: "active" })).rejects.toThrow(/saldo livre/);
  });

  it("aporte de outra conta move o saldo em transação; excluir desfaz", async () => {
    const corrente = await api.bank.create({ name: "Corrente", debitBalance: 1000 });
    const poupanca = await api.bank.create({ name: "Poupança", debitBalance: 0 });
    const { id } = await api.goal.upsert({ name: "Reserva", kind: "emergency", targetAmountCents: 600_000, bankId: poupanca.id });

    const r = await api.goal.contribute({ goalId: id, amountCents: 40_000, date: TODAY, fromBankId: corrente.id, clientRequestId: req() });
    expect(r).toMatchObject({ moved: true, duplicate: false });
    expect(await balanceOf(corrente.id)).toBe(60_000);
    expect(await balanceOf(poupanca.id)).toBe(40_000);

    await expect(
      api.goal.contribute({ goalId: id, amountCents: 60_001, date: TODAY, fromBankId: corrente.id, clientRequestId: req() }),
    ).rejects.toThrow(/Saldo insuficiente na conta Corrente/);

    // Resgate para a corrente devolve o saldo
    const back = await api.goal.contribute({ goalId: id, amountCents: -10_000, date: TODAY, toBankId: corrente.id, clientRequestId: req() });
    expect(back.moved).toBe(true);
    expect(await balanceOf(corrente.id)).toBe(70_000);
    expect(await balanceOf(poupanca.id)).toBe(30_000);

    await api.goal.deleteContribution({ id: back.id });
    await api.goal.deleteContribution({ id: r.id });
    expect(await balanceOf(corrente.id)).toBe(100_000);
    expect(await balanceOf(poupanca.id)).toBe(0);
    expect((await api.goal.get({ id })).goal.progress.savedCents).toBe(0);
  });

  it("resgate ou exclusão em meta concluída não move saldo reservado para outra meta", async () => {
    const corrente = await api.bank.create({ name: "Corrente", debitBalance: 1000 });
    const poupanca = await api.bank.create({ name: "Poupança", debitBalance: 0 });
    const old = { name: "Celular", targetAmountCents: 50_000, bankId: poupanca.id };
    const { id } = await api.goal.upsert(old);
    const dep = await api.goal.contribute({ goalId: id, amountCents: 50_000, date: TODAY, fromBankId: corrente.id, clientRequestId: req() });
    expect(dep.moved).toBe(true);
    await api.goal.upsert({ id, ...old, status: "done" });

    // A meta concluída liberou a reserva: outra meta usa os mesmos 500 da poupança
    const next = await api.goal.upsert({ name: "Viagem", targetAmountCents: 100_000, bankId: poupanca.id });
    await api.goal.contribute({ goalId: next.id, amountCents: 50_000, date: TODAY, clientRequestId: req() });

    // Tirar esses 500 da poupança (resgate com transferência ou desfazer o aporte) invadiria a reserva da Viagem
    await expect(
      api.goal.contribute({ goalId: id, amountCents: -50_000, date: TODAY, toBankId: corrente.id, clientRequestId: req() }),
    ).rejects.toThrow(/Poupança não tem saldo livre suficiente/);
    await expect(api.goal.deleteContribution({ id: dep.id })).rejects.toThrow(/Poupança não tem saldo livre suficiente/);
    expect(await balanceOf(poupanca.id)).toBe(50_000);
    expect(await balanceOf(corrente.id)).toBe(50_000);

    // Resgate sem mover saldo continua permitido
    await api.goal.contribute({ goalId: id, amountCents: -50_000, date: TODAY, clientRequestId: req() });
    expect(await balanceOf(poupanca.id)).toBe(50_000);
  });

  it("excluir aporte transferido de/para conta excluída não cria nem some com dinheiro", async () => {
    const corrente = await api.bank.create({ name: "Corrente", debitBalance: 1000 });
    const poupanca = await api.bank.create({ name: "Poupança", debitBalance: 0 });
    const caixinha = await api.bank.create({ name: "Caixinha", debitBalance: 0 });
    const a = await api.goal.upsert({ name: "Reserva", targetAmountCents: 100_000, bankId: poupanca.id });
    const b = await api.goal.upsert({ name: "Viagem", targetAmountCents: 100_000, bankId: caixinha.id });
    const toPoupanca = await api.goal.contribute({ goalId: a.id, amountCents: 30_000, date: TODAY, fromBankId: corrente.id, clientRequestId: req() });
    const toCaixinha = await api.goal.contribute({ goalId: b.id, amountCents: 20_000, date: TODAY, fromBankId: corrente.id, clientRequestId: req() });
    expect(await balanceOf(corrente.id)).toBe(50_000);

    // Conta de destino excluída: desfazer não devolve à corrente um dinheiro que não saiu de lugar nenhum
    await api.bank.delete({ id: caixinha.id });
    await api.goal.deleteContribution({ id: toCaixinha.id });
    expect(await balanceOf(corrente.id)).toBe(50_000);

    // Conta de origem excluída: o dinheiro continua na poupança
    await api.bank.delete({ id: corrente.id });
    await api.goal.deleteContribution({ id: toPoupanca.id });
    expect(await balanceOf(poupanca.id)).toBe(30_000);
    expect((await api.goal.get({ id: a.id })).goal.progress.savedCents).toBe(0);
  });

  it("clientRequestId repetido não duplica o aporte nem move saldo duas vezes", async () => {
    const corrente = await api.bank.create({ name: "Corrente", debitBalance: 1000 });
    const poupanca = await api.bank.create({ name: "Poupança", debitBalance: 0 });
    const { id } = await api.goal.upsert({ name: "Reserva", targetAmountCents: 600_000, bankId: poupanca.id });
    const input = { goalId: id, amountCents: 10_000, date: TODAY, fromBankId: corrente.id, clientRequestId: req() };
    const [a, b] = await Promise.all([api.goal.contribute(input), api.goal.contribute(input)]);
    expect(a.id).toBe(b.id);
    expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]);
    expect(await balanceOf(corrente.id)).toBe(90_000);
    expect((await api.goal.get({ id })).contributions).toHaveLength(1);
  });

  it("aporte não é despesa: não aparece em despesas, categorias, orçamento nem histórico", async () => {
    const bank = await api.bank.create({ name: "Conta", debitBalance: 1000 });
    const { id } = await api.goal.upsert({ name: "Viagem", targetAmountCents: 100_000, bankId: bank.id });
    await api.goal.contribute({ goalId: id, amountCents: 30_000, date: TODAY, clientRequestId: req() });

    expect(await api.expense.getByMonth({ month: NOW })).toHaveLength(0);
    const status = await api.budget.getStatus({ month: NOW });
    expect(status.totalSpentCents).toBe(0);
    expect(status.categories).toEqual([]);
    const db = (await getDb())!;
    const [{ n }] = (await db.execute(sql`SELECT count(*)::int AS n FROM expenses WHERE "userId" = ${user.id}`)) as unknown as { n: number }[];
    expect(n).toBe(0);
  });

  it("limite seguro desconta o guardado em metas e o aporte que falta no mês", async () => {
    await api.bank.create({ name: "Conta", debitBalance: 3000 });
    const { id } = await api.goal.upsert({ name: "Viagem", targetAmountCents: 500_000, plannedMonthlyCents: 50_000 });
    await api.goal.contribute({ goalId: id, amountCents: 20_000, date: TODAY, clientRequestId: req() });
    const s = await api.budget.getStatus({ month: NOW });
    expect(s.cash).toMatchObject({ realBalanceCents: 300_000, reservedGoalsCents: 20_000, plannedGoalsCents: 30_000 });
    expect(s.cashAvailableCents).toBe(250_000);
  });

  it("meta mensal por competência: definir e voltar para a automática", async () => {
    const { id } = await api.goal.upsert({ name: "Carro", targetAmountCents: 120_000, targetMonth: addMonths(NOW, 11) });
    let g = (await api.goal.get({ id })).goal;
    expect(g.progress).toMatchObject({ monthTargetCents: 10_000, monthTargetSource: "auto" });

    await api.goal.setMonthlyTarget({ goalId: id, competence: NOW, amountCents: 25_000 });
    const detail = await api.goal.get({ id });
    expect(detail.goal.progress).toMatchObject({ monthTargetCents: 25_000, monthTargetSource: "month" });
    expect(detail.monthlyTargets).toEqual([{ goalId: id, competence: NOW, amountCents: 25_000 }]);

    await api.goal.setMonthlyTarget({ goalId: id, competence: NOW, amountCents: null });
    g = (await api.goal.get({ id })).goal;
    expect(g.progress.monthTargetSource).toBe("auto");
  });

  it("excluir: sem aportes apaga; com aportes cancela e libera a reserva", async () => {
    const bank = await api.bank.create({ name: "Conta", debitBalance: 1000 });
    const empty = await api.goal.upsert({ name: "Vazia", targetAmountCents: 1_000 });
    expect(await api.goal.delete({ id: empty.id })).toEqual({ deleted: true, cancelled: false });

    const used = await api.goal.upsert({ name: "Usada", targetAmountCents: 100_000, bankId: bank.id });
    await api.goal.contribute({ goalId: used.id, amountCents: 10_000, date: TODAY, clientRequestId: req() });
    expect(await api.goal.delete({ id: used.id })).toEqual({ deleted: false, cancelled: true });
    const { goals, allocation } = await api.goal.list();
    expect(goals.map((g) => [g.name, g.status])).toEqual([["Usada", "cancelled"]]);
    expect(allocation.reservedCents).toBe(0);
  });

  it("saldo que cai abaixo do reservado não bloqueia a edição do saldo: vira alerta de superalocação", async () => {
    const bank = await api.bank.create({ name: "Conta", debitBalance: 1000 });
    const { id } = await api.goal.upsert({ name: "Reserva", targetAmountCents: 100_000, bankId: bank.id });
    await api.goal.contribute({ goalId: id, amountCents: 80_000, date: TODAY, clientRequestId: req() });
    await api.bank.updateLimits({ id: bank.id, debitBalance: 500 });
    const { allocation } = await api.goal.list();
    expect(allocation.overallocated).toBe(true);
    expect(allocation.accounts[0]).toMatchObject({ reservedCents: 80_000, freeCents: -30_000, overallocated: true });
    // Resgatar continua permitido
    await api.goal.contribute({ goalId: id, amountCents: -30_000, date: TODAY, clientRequestId: req() });
  });

  it("valida a entrada e a conta da meta (cartão e conta de outro usuário)", async () => {
    const card = await api.bank.create({ name: "Cartão", isCredit: true });
    await expect(api.goal.upsert({ name: "X", targetAmountCents: 0 })).rejects.toThrow();
    await expect(api.goal.upsert({ name: "X", targetAmountCents: 1.5 })).rejects.toThrow();
    await expect(api.goal.upsert({ name: "X", targetAmountCents: 100, targetMonth: "2026-13" })).rejects.toThrow();
    await expect(api.goal.upsert({ name: "X", targetAmountCents: 100, bankId: card.id })).rejects.toThrow(/cartão de crédito/);

    const other = callerFor(await createTestUser());
    const otherBank = await other.bank.create({ name: "Dele", debitBalance: 1000 });
    await expect(api.goal.upsert({ name: "X", targetAmountCents: 100, bankId: otherBank.id })).rejects.toThrow(/Conta não encontrada/);
  });

  it("isolamento: outro usuário não vê nem mexe nas metas", async () => {
    const bank = await api.bank.create({ name: "Conta", debitBalance: 1000 });
    const { id } = await api.goal.upsert({ name: "Minha", targetAmountCents: 100_000, bankId: bank.id });
    const c = await api.goal.contribute({ goalId: id, amountCents: 1_000, date: TODAY, clientRequestId: req() });

    const other = callerFor(await createTestUser());
    expect((await other.goal.list()).goals).toEqual([]);
    await expect(other.goal.get({ id })).rejects.toThrow(/Meta não encontrada/);
    await expect(other.goal.upsert({ id, name: "Hack", targetAmountCents: 1 })).rejects.toThrow(/Meta não encontrada/);
    await expect(other.goal.contribute({ goalId: id, amountCents: 1, date: TODAY, clientRequestId: req() })).rejects.toThrow(/Meta não encontrada/);
    await expect(other.goal.deleteContribution({ id: c.id })).rejects.toThrow(/Aporte não encontrado/);
    await expect(other.goal.setMonthlyTarget({ goalId: id, competence: NOW, amountCents: 1 })).rejects.toThrow(/Meta não encontrada/);
    await expect(other.goal.delete({ id })).rejects.toThrow(/Meta não encontrada/);
    expect((await api.goal.get({ id })).goal).toMatchObject({ name: "Minha", status: "active" });
  });

  it("excluir a conta da meta mantém a meta, sem vínculo", async () => {
    const bank = await api.bank.create({ name: "Conta", debitBalance: 1000 });
    await api.bank.create({ name: "Outra", debitBalance: 1000 });
    const { id } = await api.goal.upsert({ name: "Reserva", targetAmountCents: 100_000, bankId: bank.id });
    await api.bank.delete({ id: bank.id });
    expect((await api.goal.get({ id })).goal).toMatchObject({ bankId: null, bankName: null });
  });
});
