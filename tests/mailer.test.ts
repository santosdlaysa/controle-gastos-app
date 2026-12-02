import { afterEach, describe, it, expect, vi } from "vitest";
import { sendPasswordResetEmail } from "../server/_core/mailer";
import { ENV } from "../server/_core/env";

const TEST_EMAIL = process.env.TEST_EMAIL;

describe("sendPasswordResetEmail", () => {
  const originalKey = ENV.resendApiKey;
  afterEach(() => {
    ENV.resendApiKey = originalKey;
    vi.restoreAllMocks();
  });

  it("envia email de reset com código de 6 dígitos", { timeout: 15000 }, async () => {
    if (!TEST_EMAIL || !ENV.resendApiKey) {
      console.warn("TEST_EMAIL ou RESEND_API_KEY não definidos — pulando envio real.");
      return;
    }

    const result = await sendPasswordResetEmail(TEST_EMAIL, "123456");
    expect(result).toBe(true);
  });

  it("sem RESEND_API_KEY retorna false e não grava o código no log", async () => {
    ENV.resendApiKey = "";
    const logs: unknown[] = [];
    for (const method of ["log", "warn", "error", "info"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logs.push(...args);
      });
    }

    const result = await sendPasswordResetEmail("qualquer@email.com", "987654");

    expect(result).toBe(false);
    expect(logs.join(" ")).toContain("E-mail não configurado");
    expect(logs.join(" ")).not.toContain("987654");
    expect(logs.join(" ")).not.toContain("qualquer@email.com");
  });
});
