/**
 * Dois relatos de 2026-12-07.
 *
 * 1. A dona: *"quando crio o contrato e salvo com uma observação interna, não
 *    está salvando"*. O texto ia para o aluguel; a tela lê o contrato.
 * 2. Nacionalidade por país: o /reservar já mandava o país e o servidor jogava
 *    fora. O que se protege: o país é gravado e a regra CPF x passaporte segue.
 *
 * ⚠️ Mesmo arranjo do encerrar-condicao-bike.test.ts: um banco para o arquivo.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import * as schema from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";
import { createTestDb, seedBasics } from "./test-helpers/pglite-db";
import { paisDaNacionalidade } from "./nacionalidade";

vi.setConfig({ testTimeout: 30_000 });

const alvo = vi.hoisted(() => {
  process.env.JWT_SECRET = "segredo-de-teste-com-mais-de-32-caracteres-aqui";
  const antes = process.env.DEV_PGLITE;
  process.env.DEV_PGLITE = "1";
  return { db: null as any, antes };
});

vi.mock("./dev-db", () => ({ getDevDb: async () => alvo.db }));

const { appRouter } = await import("./routers");

const admin = () => appRouter.createCaller({
  user: {
    id: 1, openId: "admin-teste", email: "admin@teste.local", name: "Admin Teste",
    loginMethod: "manus", role: "admin",
    createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
  },
  req: { protocol: "https", headers: {}, cookies: {} } as unknown as TrpcContext["req"],
  res: { clearCookie: () => {} } as unknown as TrpcContext["res"],
} as TrpcContext);

let base: Awaited<ReturnType<typeof seedBasics>>;
beforeAll(async () => {
  alvo.db = await createTestDb();
  base = await seedBasics(alvo.db);
  await alvo.db.update(schema.clients).set({ status: "verified" }).where(eq(schema.clients.id, base.clientId));
}, 60_000);

afterAll(() => {
  if (alvo.antes === undefined) delete process.env.DEV_PGLITE;
  else process.env.DEV_PGLITE = alvo.antes;
});

const criar = (inicio: string, notes?: string) => admin().contracts.createManual({
  clientId: base.clientId,
  bikes: [{ bikeId: base.bikeId, bikeSizeId: base.bikeSizeId, startDate: inicio, endDate: inicio, quantity: 1 }],
  notes,
});
const contrato = async (id: number) =>
  (await alvo.db.select().from(schema.contracts).where(eq(schema.contracts.id, id)))[0];

describe("observação interna na criação do contrato", () => {
  it("fica no contrato, que é o que a tela lê", async () => {
    const { id } = await criar("2027-01-10", "  Entregar na pousada  ");
    expect((await contrato(id)).observacoesInternas).toBe("Entregar na pousada");
    expect((await admin().contracts.getById({ id }) as any).observacoesInternas).toBe("Entregar na pousada");
  });

  it("não vai para o aluguel, que guarda a anotação da devolução", async () => {
    const { id } = await criar("2027-05-10", "só no contrato");
    const [r] = await alvo.db.select().from(schema.rentals).where(eq(schema.rentals.contractId, id));
    expect(r.notes).toBeNull();
  });

  it("o script recupera o texto antigo e não sobrescreve nem pega dano", async () => {
    const antigo = (await criar("2027-02-10", "combinado antigo")).id;
    const comDano = (await criar("2027-03-10", "aro torto")).id;
    const jaTem = (await criar("2027-04-10", "texto da criação")).id;
    // Como era antes da correção: o texto só no aluguel.
    for (const [cid, texto] of [[antigo, "combinado antigo"], [comDano, "aro torto"], [jaTem, "texto da criação"]] as const) {
      await alvo.db.update(schema.rentals).set({ notes: texto }).where(eq(schema.rentals.contractId, cid));
    }
    await alvo.db.update(schema.contracts).set({ observacoesInternas: null }).where(eq(schema.contracts.id, antigo));
    await alvo.db.update(schema.contracts).set({ observacoesInternas: null }).where(eq(schema.contracts.id, comDano));
    await alvo.db.update(schema.contracts).set({ observacoesInternas: "editado depois" }).where(eq(schema.contracts.id, jaTem));
    await alvo.db.update(schema.rentals).set({ returnCondition: "damaged" }).where(eq(schema.rentals.contractId, comDano));

    const script = readFileSync(path.resolve(import.meta.dirname, "../scripts/recuperar-observacoes-contrato.sql"), "utf8");
    await alvo.db.execute(sql.raw(script));

    expect((await contrato(antigo)).observacoesInternas).toBe("combinado antigo");
    expect((await contrato(comDano)).observacoesInternas).toBeNull();
    expect((await contrato(jaTem)).observacoesInternas).toBe("editado depois");
  });
});

describe("país da nacionalidade", () => {
  const cliente = async (id: number) =>
    (await alvo.db.select().from(schema.clients).where(eq(schema.clients.id, id)))[0];

  it("lê a opção do formulário", () => {
    expect(paisDaNacionalidade("Alemanha (+49)")).toBe("Alemanha");
    expect(paisDaNacionalidade("Outro")).toBe("Outro");
    expect(paisDaNacionalidade("")).toBeNull();
  });

  it("/reservar grava o país, e segue estrangeiro com passaporte", async () => {
    const r = await admin().publicApi.submitPreRegistration({
      name: "Hans Teste", email: "hans@x.com", docOrigin: "Alemanha (+49)",
      nacionalidade: "estrangeiro", passport: "c1234567", height: "180", weight: "75", country: "Alemanha", zipCode: "10115",
    });
    expect(await cliente(r.clientId)).toMatchObject({
      paisNacionalidade: "Alemanha", nacionalidade: "estrangeiro", numeroPassaporte: "C1234567", zipCode: "10115",
    });
  });

  it("cadastro manual grava e a edição troca o país", async () => {
    const { id } = await admin().clients.create({
      name: "Miguel Teste", email: "miguel@x.com", nacionalidade: "estrangeiro",
      paisNacionalidade: "Portugal", numeroPassaporte: "P1234567", tipoDocumento: "passaporte",
    });
    expect((await cliente(id)).paisNacionalidade).toBe("Portugal");
    await admin().clients.update({ id, paisNacionalidade: "Espanha" });
    expect((await cliente(id)).paisNacionalidade).toBe("Espanha");
  });
});
