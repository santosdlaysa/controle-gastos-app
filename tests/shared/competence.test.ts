import { describe, expect, it } from "vitest";
import {
  addDaysISO,
  addMonths,
  clampDay,
  competenceLabel,
  competenceOfDate,
  daysInMonth,
  monthDiff,
  monthRange,
  todayISO,
  zCompetence,
} from "../../shared/competence";

describe("competência", () => {
  it("addMonths atravessa o ano", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2027-01", -1)).toBe("2026-12");
  });

  it("monthDiff e monthRange", () => {
    expect(monthDiff("2026-11", "2027-02")).toBe(3);
    expect(monthDiff("2027-02", "2026-11")).toBe(-3);
    expect(monthRange("2026-11", 3)).toEqual(["2026-11", "2026-12", "2027-01"]);
    expect(monthRange("2026-11", 0)).toEqual([]);
  });

  it("clampDay limita ao fim do mês", () => {
    expect(daysInMonth("2028-02")).toBe(29);
    expect(clampDay("2027-02", 31)).toBe("2027-02-28");
    expect(clampDay("2027-03", 5)).toBe("2027-03-05");
  });

  it("todayISO usa o fuso de Brasília", () => {
    // 02:00 UTC de 1º de janeiro ainda é 31 de dezembro em São Paulo
    expect(todayISO("America/Sao_Paulo", new Date("2027-01-01T02:00:00Z"))).toBe("2026-12-31");
    expect(competenceOfDate("2027-01-01T02:00:00Z", "America/Sao_Paulo")).toBe("2026-12");
    expect(competenceOfDate("2027-01-15")).toBe("2027-01");
  });

  it("zCompetence valida o formato", () => {
    expect(zCompetence.safeParse("2026-12").success).toBe(true);
    expect(zCompetence.safeParse("2026-13").success).toBe(false);
    expect(zCompetence.safeParse("26-12").success).toBe(false);
  });
});

describe("competenceLabel e addDaysISO", () => {
  it("rótulo curto em português", () => {
    expect(competenceLabel("2027-03")).toBe("mar/2027");
    expect(competenceLabel("2026-12")).toBe("dez/2026");
  });
  it("soma dias atravessando mês, ano e fevereiro bissexto", () => {
    expect(addDaysISO("2026-12-30", 5)).toBe("2027-01-04");
    expect(addDaysISO("2028-02-27", 2)).toBe("2028-02-29");
    expect(addDaysISO("2027-01-10", -30)).toBe("2026-12-11");
  });
});
