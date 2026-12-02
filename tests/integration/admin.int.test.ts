import { afterEach, expect, it } from "vitest";
import { ENV } from "../../server/_core/env";
import { ensureOwnerRole, getUserByOpenId } from "../../server/db";
import { appRouter } from "../../server/routers";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

describeDb("autorização admin", () => {
  setupTestDb();
  const originalOwner = ENV.ownerOpenId;
  afterEach(() => {
    ENV.ownerOpenId = originalOwner;
  });

  it("usuário comum recebe FORBIDDEN em admin.*", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    await expect(api.admin.getTables()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api.admin.getTableData({ table: "users" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api.admin.executeSQL({ query: "SELECT 1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api.system.notifyOwner({ title: "t", content: "c" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("sem login recebe FORBIDDEN em admin.*", async () => {
    await expect(callerFor(null).admin.getTables()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("admin acessa as ferramentas de banco", async () => {
    const admin = await createTestUser({ role: "admin" });
    const api = callerFor(admin);
    expect(await api.admin.getTables()).toContain("expenses");
    const result = await api.admin.executeSQL({ query: "SELECT 1 AS um" });
    expect(result.error).toBeNull();
    expect(result.rows[0]).toMatchObject({ um: 1 });
  });

  it("migration.applyMigrations não existe mais", () => {
    const procedures = Object.keys(appRouter._def.procedures);
    expect(procedures).toContain("migration.importAll");
    expect(procedures).not.toContain("migration.applyMigrations");
  });

  it("o dono (OWNER_OPEN_ID) é promovido a admin, inclusive no banco", async () => {
    const owner = await createTestUser();
    expect(owner.role).toBe("user");
    ENV.ownerOpenId = owner.openId;

    const promoted = await ensureOwnerRole(owner);
    expect(promoted.role).toBe("admin");
    expect((await getUserByOpenId(owner.openId))?.role).toBe("admin");
    expect(await callerFor(promoted).admin.getTables()).toContain("users");

    const other = await createTestUser();
    expect((await ensureOwnerRole(other)).role).toBe("user");
  });
});
