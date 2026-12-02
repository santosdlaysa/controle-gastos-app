/** Parse "current/total" quantity string */
export function parseQuantity(quantity: string | null | undefined): {
  installmentCurrent: number;
  installmentTotal: number;
} | null {
  if (!quantity) return null;
  const match = quantity.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (!match) return null;
  const current = parseInt(match[1], 10);
  const total = parseInt(match[2], 10);
  if (isNaN(current) || isNaN(total)) return null;
  return { installmentCurrent: current, installmentTotal: total };
}

/** Derive expense source from clientId prefix */
export function detectSource(clientId: string | null | undefined): "manual" | "pluggy" | "nubank" {
  if (!clientId) return "manual";
  if (clientId.startsWith("pluggy_")) return "pluggy";
  if (clientId.startsWith("nubank_")) return "nubank";
  return "manual";
}

/** Soma `delta` meses a "YYYY-MM" (delta pode ser negativo). */
export function addMonths(monthStr: string, delta: number): string {
  const [year, month] = monthStr.split("-").map((v) => parseInt(v, 10));
  const index = year * 12 + (month - 1) + delta;
  const y = Math.floor(index / 12);
  const m = index - y * 12 + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}

/** Get next month string in "YYYY-MM" format */
export function getNextMonth(monthStr: string): string {
  return addMonths(monthStr, 1);
}
