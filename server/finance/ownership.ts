import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Db, DbTx } from "../db";

type OwnedTable = PgTable & { id: AnyPgColumn; userId: AnyPgColumn };

/**
 * Confirma que o registro `id` de `table` pertence ao usuário. IDs vindos do
 * cliente (bankId, revenueId...) passam por aqui antes de serem usados.
 * Registro de outro usuário responde igual a inexistente (NOT_FOUND).
 */
export async function assertOwned(
  db: Db | DbTx,
  table: OwnedTable,
  id: number,
  userId: number,
  notFoundMessage = "Registro não encontrado",
): Promise<void> {
  const rows = await (db as Db)
    .select({ id: table.id })
    .from(table as PgTable)
    .where(and(eq(table.id, id), eq(table.userId, userId)))
    .limit(1);
  if (rows.length === 0) throw new TRPCError({ code: "NOT_FOUND", message: notFoundMessage });
}
