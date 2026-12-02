/**
 * Utilidades de dinheiro compartilhadas entre app e servidor.
 *
 * Regra: todo cálculo (soma, subtração, divisão em parcelas) é feito em
 * CENTAVOS inteiros. `number` em reais só aparece na borda (entrada do
 * usuário, exibição e coluna numeric(10,2) do banco).
 */

/**
 * Converte o texto digitado pelo usuário em reais.
 * Aceita "1500", "1500,5", "1.500,50", "1500.50", "R$ 1.500,50", "-20,00".
 * Retorna null para texto vazio ou inválido.
 *
 * Desambiguação do ponto quando não há vírgula: "1.500" (exatamente três
 * dígitos após um único ponto, ou vários pontos) é milhar; "1500.5" é decimal.
 */
export function parseBRL(input: string | null | undefined): number | null {
  const cents = parseBRLCents(input);
  return cents == null ? null : fromCents(cents);
}

/** Mesmo que parseBRL, mas devolve centavos inteiros (exato, sem float). */
export function parseBRLCents(input: string | null | undefined): number | null {
  if (input == null) return null;
  let s = String(input).trim().replace(/^R\$\s*/i, "").replace(/\s+/g, "");
  if (!s) return null;

  let negative = false;
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  }
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;

  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  let intPart: string;
  let decPart = "";

  if (lastComma >= 0 && lastDot >= 0) {
    // Os dois separadores: o último é o decimal.
    const decSep = lastComma > lastDot ? "," : ".";
    const thouSep = decSep === "," ? "." : ",";
    const idx = s.lastIndexOf(decSep);
    intPart = s.slice(0, idx);
    decPart = s.slice(idx + 1);
    if (intPart.includes(decSep)) return null;
    if (!isValidThousands(intPart, thouSep)) return null;
    intPart = intPart.split(thouSep).join("");
  } else if (lastComma >= 0) {
    const parts = s.split(",");
    if (parts.length === 2) {
      [intPart, decPart] = parts;
    } else {
      if (!isValidThousands(s, ",")) return null;
      intPart = parts.join("");
    }
  } else if (lastDot >= 0) {
    const parts = s.split(".");
    if (parts.length === 2 && parts[1].length !== 3) {
      [intPart, decPart] = parts;
    } else {
      if (!isValidThousands(s, ".")) return null;
      intPart = parts.join("");
    }
  } else {
    intPart = s;
  }

  if (decPart.length > 2) return null;
  if (!/^\d*$/.test(intPart) || !/^\d*$/.test(decPart)) return null;
  if (!intPart && !decPart) return null;

  const cents =
    parseInt(intPart || "0", 10) * 100 + parseInt((decPart + "00").slice(0, 2), 10);
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}

function isValidThousands(s: string, sep: string): boolean {
  if (!s.includes(sep)) return /^\d+$/.test(s);
  const groups = s.split(sep);
  if (!/^\d{1,3}$/.test(groups[0])) return false;
  return groups.slice(1).every((g) => /^\d{3}$/.test(g));
}

/** Reais (number ou string decimal do banco) → centavos inteiros. */
export function toCents(value: number | string | null | undefined): number {
  if (value == null || value === "") return 0;
  if (typeof value === "string") {
    const m = value.trim().match(/^(-)?(\d*)(?:\.(\d*))?$/);
    if (m) {
      const cents = parseInt(m[2] || "0", 10) * 100 + parseInt(((m[3] ?? "") + "00").slice(0, 2), 10);
      // Arredonda o terceiro dígito decimal, se houver
      const third = (m[3] ?? "")[2];
      const rounded = third && parseInt(third, 10) >= 5 ? cents + 1 : cents;
      return m[1] ? -rounded : rounded;
    }
    value = Number(value);
  }
  if (!Number.isFinite(value)) return 0;
  // toFixed(4) remove o ruído binário (ex.: 1.005 * 100 = 100.4999…);
  // arredonda meio centavo para longe do zero, como na string.
  const cents = Math.round(Math.abs(Number((value * 100).toFixed(4))));
  return value < 0 && cents !== 0 ? -cents : cents;
}

/** Centavos inteiros → reais. */
export function fromCents(cents: number): number {
  return cents / 100;
}

/** Centavos inteiros → string decimal "1234.50" (formato da coluna numeric). */
export function centsToDecimal(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const str = `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
  return negative ? `-${str}` : str;
}

/** Reais → string decimal "1234.50" (arredondando via centavos), para gravar no banco. */
export function toDecimal(value: number): string {
  return centsToDecimal(toCents(value));
}

/** Reais → "R$ 1.500,50" (ou "1.500,50" com `symbol: false`). */
export function formatBRL(value: number | string, opts: { symbol?: boolean } = {}): string {
  const cents = toCents(value);
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const int = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const body = `${int},${String(abs % 100).padStart(2, "0")}`;
  const withSymbol = opts.symbol === false ? body : `R$ ${body}`;
  return negative ? `-${withSymbol}` : withSymbol;
}

/** Reais → texto para preencher um campo de entrada ("1500,50"; vazio se 0). */
export function toMoneyInput(value: number | null | undefined): string {
  if (value == null || toCents(value) === 0) return "";
  return centsToDecimal(toCents(value)).replace(".", ",");
}

/**
 * Divide um total em `count` parcelas de centavos inteiros.
 * A diferença de arredondamento vai para a última parcela, então a soma das
 * parcelas é sempre exatamente o total.
 */
export function splitInstallments(totalCents: number, count: number): number[] {
  if (!Number.isInteger(totalCents)) throw new Error("totalCents deve ser inteiro");
  if (!Number.isInteger(count) || count < 1) throw new Error("count deve ser inteiro >= 1");
  const base = Math.trunc(totalCents / count);
  const parts = Array.from({ length: count }, () => base);
  parts[count - 1] = totalCents - base * (count - 1);
  return parts;
}
