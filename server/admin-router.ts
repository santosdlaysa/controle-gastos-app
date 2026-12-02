import { z } from "zod";
import { router, adminProcedure } from "./_core/trpc";
import { getDb } from "./db";
import { sql } from "drizzle-orm";

/**
 * Ferramentas de banco para o dono do app (painel em Configurações e o painel
 * web separado). Exigem users.role = 'admin'; o usuário de OWNER_OPEN_ID é
 * promovido a admin automaticamente (ver ensureOwnerRole).
 */
export const adminRouter = router({
  getTables: adminProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("Database not available");
    const result = await db.execute(sql`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_type = 'BASE TABLE'
      ORDER BY table_name
    `);
    return (result as any[]).map((r: any) => r.table_name as string);
  }),

  getTableData: adminProcedure
    .input(z.object({ table: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");
      const result = await db.execute(sql.raw(`SELECT * FROM "${input.table}" LIMIT 100`));
      return result as any[];
    }),

  executeSQL: adminProcedure
    .input(z.object({ query: z.string().min(1) }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");
      try {
        const result = await db.execute(sql.raw(input.query));
        return { rows: result as any[], error: null };
      } catch (err) {
        return { rows: [], error: err instanceof Error ? err.message : String(err) };
      }
    }),
});
