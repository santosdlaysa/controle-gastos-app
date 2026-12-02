import { z } from "zod";

/**
 * Competência = mês de referência no formato "YYYY-MM" (mesmo formato de
 * expenses.month). Funções puras: quem precisa de "hoje" recebe a data como
 * parâmetro; só routers/loaders chamam todayISO().
 */
export type Competence = string;

export const COMPETENCE_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const zCompetence = z.string().regex(COMPETENCE_RE, "Competência inválida (use AAAA-MM)");

export const ISO_DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const zISODate = z.string().regex(ISO_DATE_RE, "Data inválida (use AAAA-MM-DD)");

export { addMonths } from "./expense-utils";

function parse(c: Competence): { y: number; m: number } {
  const [y, m] = c.split("-").map((v) => parseInt(v, 10));
  return { y, m };
}

/** Quantos meses de `from` até `to` (negativo se `to` for anterior). */
export function monthDiff(from: Competence, to: Competence): number {
  const a = parse(from);
  const b = parse(to);
  return (b.y - a.y) * 12 + (b.m - a.m);
}

/** `count` competências consecutivas a partir de `from` (inclusive). */
export function monthRange(from: Competence, count: number): Competence[] {
  const { y, m } = parse(from);
  const start = y * 12 + (m - 1);
  return Array.from({ length: Math.max(0, count) }, (_, i) => {
    const idx = start + i;
    const yy = Math.floor(idx / 12);
    return `${yy}-${String(idx - yy * 12 + 1).padStart(2, "0")}`;
  });
}

export function daysInMonth(c: Competence): number {
  const { y, m } = parse(c);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** "YYYY-MM-DD" com o dia limitado ao último dia do mês (31 em fevereiro → 28/29). */
export function clampDay(c: Competence, day: number): string {
  const d = Math.min(Math.max(1, Math.trunc(day)), daysInMonth(c));
  return `${c}-${String(d).padStart(2, "0")}`;
}

/** Data de hoje "YYYY-MM-DD" no fuso informado (padrão: Brasília). */
export function todayISO(tz = "America/Sao_Paulo", now: Date = new Date()): string {
  // en-CA formata como YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Competência de uma data ISO. Com `tz`, converte o instante para o fuso antes. */
export function competenceOfDate(isoDate: string, tz?: string): Competence {
  if (!tz || ISO_DATE_RE.test(isoDate)) return isoDate.slice(0, 7);
  return todayISO(tz, new Date(isoDate)).slice(0, 7);
}

const SHORT_MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/** Rótulo curto da competência: "2027-03" → "mar/2027". */
export function competenceLabel(c: Competence): string {
  const { y, m } = parse(c);
  return `${SHORT_MONTHS[m - 1]}/${y}`;
}

/** Soma `days` dias a uma data "YYYY-MM-DD" (aritmética em UTC, sem fuso). */
export function addDaysISO(date: string, days: number): string {
  const [y, m, d] = date.split("-").map((v) => parseInt(v, 10));
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
