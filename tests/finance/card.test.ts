import { describe, expect, it } from "vitest";
import {
  availableLimit,
  computeInvoiceMonths,
  cycleDates,
  invoiceCompetence,
  invoiceDates,
  invoiceStatus,
  purchaseDateOf,
} from "../../server/finance/card";
import { recurrenceForecast } from "../../server/finance/materialize";
import type { Recurrence } from "../../server/finance/types";

describe("invoiceCompetence (competência = mês do vencimento)", () => {
  // Fecha dia 5, vence dia 12 (mesmo mês do fechamento)
  it("compra antes do fechamento cai na fatura que fecha no mesmo mês", () => {
    expect(invoiceCompetence("2026-03-04", 5, 12)).toBe("2026-03");
  });

  it("compra no dia do fechamento já vai para a fatura seguinte", () => {
    expect(invoiceCompetence("2026-03-05", 5, 12)).toBe("2026-04");
  });

  it("compra depois do fechamento vai para a fatura seguinte", () => {
    expect(invoiceCompetence("2026-03-20", 5, 12)).toBe("2026-04");
  });

  it("vencimento antes do fechamento (dueDay < closingDay) vence no mês seguinte ao fechamento", () => {
    // Fecha dia 28, vence dia 5 do mês seguinte
    expect(invoiceCompetence("2026-03-27", 28, 5)).toBe("2026-04");
    expect(invoiceCompetence("2026-03-28", 28, 5)).toBe("2026-05");
  });

  it("fechamento dia 31 em fevereiro é limitado ao último dia do mês", () => {
    expect(invoiceCompetence("2026-02-27", 31, 10)).toBe("2026-03");
    expect(invoiceCompetence("2026-02-28", 31, 10)).toBe("2026-04");
    // Ano bissexto: 29/02 é o fechamento
    expect(invoiceCompetence("2028-02-28", 31, 10)).toBe("2028-03");
    expect(invoiceCompetence("2028-02-29", 31, 10)).toBe("2028-04");
  });

  it("virada de ano", () => {
    expect(invoiceCompetence("2026-12-20", 15, 25)).toBe("2027-01");
    expect(invoiceCompetence("2026-12-20", 15, 2)).toBe("2027-02");
  });
});

describe("invoiceDates / cycleDates", () => {
  it("vencimento depois do fechamento: os dois no mês da competência", () => {
    expect(invoiceDates("2026-04", 5, 12)).toEqual({ closingDate: "2026-04-05", dueDate: "2026-04-12" });
  });

  it("vencimento antes do fechamento: fecha no mês anterior", () => {
    expect(invoiceDates("2026-04", 28, 5)).toEqual({ closingDate: "2026-03-28", dueDate: "2026-04-05" });
  });

  it("dia 31 limitado ao fim do mês", () => {
    expect(invoiceDates("2026-03", 31, 10)).toEqual({ closingDate: "2026-02-28", dueDate: "2026-03-10" });
  });

  it("cartão sem ciclo (legado): fecha no último dia do mês, sem vencimento", () => {
    expect(cycleDates("2026-02", { closingDay: null, dueDay: null })).toEqual({ closingDate: "2026-02-28", dueDate: null });
  });

  it("toda compra cai na fatura cujo fechamento ainda não passou", () => {
    for (const date of ["2026-03-04", "2026-03-05", "2026-03-31", "2026-02-28"]) {
      const c = invoiceCompetence(date, 5, 12);
      const { closingDate } = invoiceDates(c, 5, 12);
      expect(date < closingDate).toBe(true);
    }
  });
});

describe("invoiceStatus", () => {
  it("aberta antes do fechamento e fechada a partir dele", () => {
    expect(invoiceStatus(10000, 0, "2026-04-05", "2026-04-04")).toBe("open");
    expect(invoiceStatus(10000, 0, "2026-04-05", "2026-04-05")).toBe("closed");
  });

  it("parcial e paga", () => {
    expect(invoiceStatus(10000, 4000, "2026-04-05", "2026-04-10")).toBe("partial");
    expect(invoiceStatus(10000, 10000, "2026-04-05", "2026-04-10")).toBe("paid");
  });

  it("estorno depois do pagamento total continua paga; compra nova volta a parcial", () => {
    expect(invoiceStatus(8000, 10000, "2026-04-05", "2026-04-10")).toBe("paid");
    expect(invoiceStatus(12000, 10000, "2026-04-05", "2026-04-10")).toBe("partial");
  });
});

describe("availableLimit", () => {
  it("desconta faturas atuais e futuras (parcelas) e respeita estornos e pagamentos", () => {
    const invoices = [
      { competence: "2026-04", totalCents: 50000, paidCents: 20000 },
      { competence: "2026-05", totalCents: 30000, paidCents: 0 },
      { competence: "2026-06", totalCents: 30000, paidCents: 0 },
      // Estorno maior que as compras não aumenta o limite
      { competence: "2026-07", totalCents: -5000, paidCents: 0 },
    ];
    expect(availableLimit(200000, invoices, "2026-04")).toBe(200000 - 30000 - 30000 - 30000);
  });

  it("faturas passadas sem pagamento no app não comprometem o limite; parciais sim", () => {
    const invoices = [
      { competence: "2026-01", totalCents: 90000, paidCents: 0 },
      { competence: "2026-02", totalCents: 10000, paidCents: 4000 },
    ];
    expect(availableLimit(100000, invoices, "2026-04")).toBe(94000);
  });

  it("sem limite informado devolve null", () => {
    expect(availableLimit(null, [], "2026-04")).toBeNull();
  });
});

describe("purchaseDateOf", () => {
  it("converte o horário UTC para o dia em Brasília", () => {
    expect(purchaseDateOf("2026-03-05T12:00:00.000Z")).toBe("2026-03-05");
    expect(purchaseDateOf("2026-03-05T02:00:00.000Z")).toBe("2026-03-04");
    expect(purchaseDateOf("2026-03-05")).toBe("2026-03-05");
    expect(purchaseDateOf("lixo")).toBeNull();
  });
});

describe("computeInvoiceMonths", () => {
  const card = { closingDay: 5, dueDay: 12 };
  const row = (id: number, date: string, extra: Partial<Parameters<typeof computeInvoiceMonths>[0][number]> = {}) => ({
    id,
    date,
    paymentType: "credit",
    installmentGroupId: null,
    installmentNumber: null,
    ...extra,
  });

  it("parcela k cai na fatura da 1ª + k − 1, mesmo com dia limitado no mês curto", () => {
    // 1ª parcela 31/01 (depois do fechamento 5 → fatura de fevereiro); 2ª com data 28/02
    const rows = [
      row(1, "2026-01-31T12:00:00.000Z", { installmentGroupId: "g", installmentNumber: 1 }),
      row(2, "2026-02-28T12:00:00.000Z", { installmentGroupId: "g", installmentNumber: 2 }),
      row(3, "2026-03-31T12:00:00.000Z", { installmentGroupId: "g", installmentNumber: 3 }),
    ];
    const out = computeInvoiceMonths(rows, card);
    expect([out.get(1), out.get(2), out.get(3)]).toEqual(["2026-02", "2026-03", "2026-04"]);
  });

  it("usa a âncora do grupo quando a parcela anterior já tem fatura", () => {
    const rows = [row(9, "2026-06-30T12:00:00.000Z", { installmentGroupId: "g", installmentNumber: 4 })];
    const out = computeInvoiceMonths(rows, card, new Map([["g", { installmentNumber: 1, invoiceMonth: "2026-04" }]]));
    expect(out.get(9)).toBe("2026-07");
  });

  it("débito, sem tipo ou cartão sem ciclo ficam sem invoiceMonth", () => {
    expect(computeInvoiceMonths([row(1, "2026-03-01", { paymentType: "debit" })], card).get(1)).toBeNull();
    expect(computeInvoiceMonths([row(1, "2026-03-01")], { closingDay: null, dueDay: null }).get(1)).toBeNull();
    expect(computeInvoiceMonths([row(1, "2026-03-01")], null).get(1)).toBeNull();
  });

  it("mantém a fatura escolhida mesmo quando o ciclo muda ou fica sem datas", () => {
    const rows = [
      row(1, "2026-12-10", { invoiceMonthOverride: "2027-01" }),
      row(2, "2027-01-10", { invoiceMonthOverride: "2027-02" }),
    ];
    for (const cycle of [card, { closingDay: 25, dueDay: 28 }, { closingDay: null, dueDay: null }]) {
      expect([...computeInvoiceMonths(rows, cycle).values()]).toEqual(["2027-01", "2027-02"]);
    }
  });
});

describe("recurrenceForecast", () => {
  const rule: Recurrence = {
    id: 7,
    name: "Streaming",
    category: "lazer",
    amountCents: 3990,
    amountIsEstimate: false,
    dayOfMonth: 20,
    startMonth: "2026-01",
    endMonth: null,
    paymentType: "credit",
    paidWithBenefit: false,
    bankId: 1,
    expenseType: "fixed",
    active: true,
  };

  it("soma as ocorrências não lançadas na fatura certa e ignora as lançadas e puladas", () => {
    // Dia 20, fecha 5 e vence 12: a ocorrência de m cai na fatura de m + 1
    const out = recurrenceForecast(
      [rule],
      { closingDay: 5, dueDay: 12 },
      ["2026-05", "2026-06", "2026-07"],
      new Set(["7|2026-04"]),
      new Set(["7|2026-06"]),
    );
    expect(out.get("2026-05")).toBe(0); // abril já lançado
    expect(out.get("2026-06")).toBe(3990); // maio
    expect(out.get("2026-07")).toBe(0); // junho pulado
  });
});
