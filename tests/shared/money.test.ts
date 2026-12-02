import { describe, expect, it } from "vitest";
import {
  centsToDecimal,
  formatBRL,
  fromCents,
  parseBRL,
  splitInstallments,
  toCents,
  toDecimal,
  toMoneyInput,
} from "../../shared/money";
import { addMonths } from "../../shared/expense-utils";

describe("parseBRL", () => {
  it.each([
    ["1500", 1500],
    ["1500,5", 1500.5],
    ["1500,50", 1500.5],
    ["1.500,50", 1500.5],
    ["1.234.567,89", 1234567.89],
    ["R$ 1.500,50", 1500.5],
    ["r$1500,50", 1500.5],
    ["  20,00 ", 20],
    ["0,99", 0.99],
    [",5", 0.5],
    ["1500.50", 1500.5],
    ["1500.5", 1500.5],
    ["1.500", 1500],
    ["1,500.25", 1500.25],
    ["-20,50", -20.5],
    ["-1.000,00", -1000],
  ])("%s → %d", (input, expected) => {
    expect(parseBRL(input)).toBe(expected);
  });

  it.each([[""], ["   "], ["abc"], ["1,2,3,4"], ["12,345"], ["1.50.0"], ["1,500,5"], ["--5"], ["1,234,56"], [null], [undefined], ["R$"]])(
    "rejeita %j",
    (input) => {
      expect(parseBRL(input as string)).toBeNull();
    },
  );

  it("não perde centavos por ponto flutuante", () => {
    expect(toCents(parseBRL("0,10")!) + toCents(parseBRL("0,20")!)).toBe(30);
    expect(parseBRL("19,99")).toBe(19.99);
  });
});

describe("toCents / fromCents / centsToDecimal / toDecimal", () => {
  it("converte números com ruído binário corretamente", () => {
    expect(toCents(1.005)).toBe(101);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(19.99)).toBe(1999);
    expect(toCents(-12.345)).toBe(-1235);
  });

  it("converte strings numeric do banco sem passar por float", () => {
    expect(toCents("1234.50")).toBe(123450);
    expect(toCents("0.07")).toBe(7);
    expect(toCents("-3.10")).toBe(-310);
    expect(toCents("10")).toBe(1000);
    expect(toCents(null)).toBe(0);
    expect(toCents("")).toBe(0);
  });

  it("formata decimal do banco", () => {
    expect(centsToDecimal(123450)).toBe("1234.50");
    expect(centsToDecimal(7)).toBe("0.07");
    expect(centsToDecimal(-310)).toBe("-3.10");
    expect(toDecimal(0.1 + 0.2)).toBe("0.30");
    expect(fromCents(1999)).toBe(19.99);
  });
});

describe("formatBRL / toMoneyInput", () => {
  it("formata em reais", () => {
    expect(formatBRL(1500.5)).toBe("R$ 1.500,50");
    expect(formatBRL(0)).toBe("R$ 0,00");
    expect(formatBRL(-1234567.8)).toBe("-R$ 1.234.567,80");
    expect(formatBRL("99.9", { symbol: false })).toBe("99,90");
  });

  it("gera texto de entrada que o parseBRL lê de volta", () => {
    expect(toMoneyInput(1500.5)).toBe("1500,50");
    expect(toMoneyInput(0)).toBe("");
    expect(toMoneyInput(null)).toBe("");
    expect(parseBRL(toMoneyInput(1234.56))).toBe(1234.56);
  });
});

describe("splitInstallments", () => {
  it("divide igualmente quando é exato", () => {
    expect(splitInstallments(30000, 3)).toEqual([10000, 10000, 10000]);
  });

  it("joga a diferença de arredondamento na última parcela", () => {
    expect(splitInstallments(10000, 3)).toEqual([3333, 3333, 3334]);
    expect(splitInstallments(100, 7)).toEqual([14, 14, 14, 14, 14, 14, 16]);
  });

  it("a soma das parcelas é sempre o total", () => {
    for (const total of [1, 99, 1001, 123457, 999999]) {
      for (let n = 1; n <= 24; n++) {
        const parts = splitInstallments(total, n);
        expect(parts).toHaveLength(n);
        expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
        expect(parts.every(Number.isInteger)).toBe(true);
      }
    }
  });

  it("valida a entrada", () => {
    expect(() => splitInstallments(10.5, 2)).toThrow();
    expect(() => splitInstallments(100, 0)).toThrow();
  });
});

describe("addMonths", () => {
  it("avança e recua atravessando anos", () => {
    expect(addMonths("2026-11", 1)).toBe("2026-12");
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2027-01", -1)).toBe("2026-12");
    expect(addMonths("2026-03", -14)).toBe("2025-01");
    expect(addMonths("2026-01", 24)).toBe("2028-01");
  });
});
