/**
 * Condição da BIKE ao encerrar o contrato (2026-11-29).
 *
 * A dona, com print do "Encerrar contrato": *"aparece essa tela com a opção de
 * descrever o estado dos acessórios devolvidos.. Mas não tem da bike.. Não tem
 * mesmo ou eu que não vi?"*. O Matheus: *"era pra ter sim (...) se tivesse algo
 * era pra entrar em manutenção"*.
 *
 * Tinha, mas só no "Devolver" de cada bike: OK ou danificada, com descrição, e a
 * danificada ia para manutenção. O "Encerrar", que é o caminho que ela usa,
 * marcava todas as bikes como devolvidas sem perguntar nada. Uma bike que
 * voltou quebrada continuava disponível para o próximo cliente.
 *
 * O que este arquivo protege:
 *  1. encerrar com a bike danificada manda a unidade para manutenção com a
 *     descrição, igual ao "Devolver";
 *  2. danificada sem descrição é recusada ANTES de qualquer gravação;
 *  3. encerrar sem informar a condição (tela antiga em cache) continua como era:
 *     devolve, sem inventar um "OK" que ninguém conferiu;
 *  4. o "Devolver" de cada bike, que passou a usar a mesma regra, segue igual.
 *
 * ⚠️ O `db.ts` é o de verdade (DEV_PGLITE + `./dev-db` mockado): o encerramento
 * passa pelo `updateRental` dele. Por isso UM banco para o arquivo todo: o
 * `getDb` guarda o primeiro que recebe, e um banco novo por teste deixaria os
 * testes seguintes gravando num e lendo de outro. Cada teste cria o seu contrato.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import * as schema from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";
import { createTestDb, seedBasics } from "./test-helpers/pglite-db";

vi.setConfig({ testTimeout: 30_000 });

const alvo = vi.hoisted(() => {
  process.env.JWT_SECRET = "segredo-de-teste-com-mais-de-32-caracteres-aqui";
  const antes = process.env.DEV_PGLITE;
  process.env.DEV_PGLITE = "1";
  return { db: null as any, antes };
});

vi.mock("./dev-db", () => ({ getDevDb: async () => alvo.db }));

const { appRouter } = await import("./routers");

function contextoAdmin(): TrpcContext {
  return {
    user: {
      id: 1, openId: "admin-teste", email: "admin@teste.local", name: "Admin Teste",
      loginMethod: "manus", role: "admin",
      createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    },
    req: { protocol: "https", headers: {}, cookies: {} } as unknown as TrpcContext["req"],
    res: { clearCookie: () => {} } as unknown as TrpcContext["res"],
  } as TrpcContext;
}
const comoAdmin = () => appRouter.createCaller(contextoAdmin());

afterAll(() => {
  if (alvo.antes === undefined) delete process.env.DEV_PGLITE;
  else process.env.DEV_PGLITE = alvo.antes;
});

/** Contrato ATIVO com uma bike na rua, ligada à unidade física GRV-SPT-812. */
async function contratoComBikeNaRua() {
  const base = await seedBasics(alvo.db);
  const [c] = await alvo.db.insert(schema.contracts)
    .values({ clientId: base.clientId, valorTotal: "300.00", status: "ativo" })
    .returning({ id: schema.contracts.id });
  const [r] = await alvo.db.insert(schema.rentals).values({
    clientId: base.clientId, bikeId: base.bikeId, bikeSizeId: base.bikeSizeId,
    quantity: 1, startDate: "2026-11-28", endDate: "2026-11-29",
    dailyRate: "150.00", totalAmount: "300.00", notes: "entregar na pousada",
    status: "active", paymentStatus: "paid", contractId: c.id,
  }).returning({ id: schema.rentals.id });
  const [u] = await alvo.db.insert(schema.bikeUnits)
    .values({ bikeSizeId: base.bikeSizeId, numeroSistema: "GRV-SPT-812", status: "disponivel" })
    .returning({ id: schema.bikeUnits.id });
  await alvo.db.insert(schema.rentalBikeUnits).values({ rentalId: r.id, bikeUnitId: u.id });
  return { contractId: c.id, rentalId: r.id, unitId: u.id };
}

const aluguel = async (id: number) =>
  (await alvo.db.select().from(schema.rentals).where(eq(schema.rentals.id, id)))[0];
const unidade = async (id: number) =>
  (await alvo.db.select().from(schema.bikeUnits).where(eq(schema.bikeUnits.id, id)))[0];

beforeAll(async () => {
  alvo.db = await createTestDb();
});

describe("encerrar contrato: condição da bike", () => {
  it("bike danificada vai para manutenção com a descrição", async () => {
    const ct = await contratoComBikeNaRua();
    await comoAdmin().contracts.close({
      id: ct.contractId, recalculate: false,
      bikes: [{ rentalId: ct.rentalId, condicao: "damaged", observacao: "  Câmbio torto  " }],
    });

    const r = await aluguel(ct.rentalId);
    expect(r).toMatchObject({ status: "returned", returnCondition: "damaged", notes: "Câmbio torto" });
    expect(await unidade(ct.unitId)).toMatchObject({ status: "manutencao", observacao: "Câmbio torto" });
  });

  it("bike OK fica registrada como OK e a unidade segue disponível", async () => {
    const ct = await contratoComBikeNaRua();
    await comoAdmin().contracts.close({
      id: ct.contractId, recalculate: false,
      bikes: [{ rentalId: ct.rentalId, condicao: "ok" }],
    });

    const r = await aluguel(ct.rentalId);
    expect(r).toMatchObject({ status: "returned", returnCondition: "ok", notes: "entregar na pousada" });
    expect((await unidade(ct.unitId)).status).toBe("disponivel");
  });

  it("danificada sem descrição é recusada e nada é gravado", async () => {
    const ct = await contratoComBikeNaRua();
    await expect(comoAdmin().contracts.close({
      id: ct.contractId, recalculate: false,
      bikes: [{ rentalId: ct.rentalId, condicao: "damaged", observacao: "   " }],
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect((await aluguel(ct.rentalId)).status).toBe("active");
    expect((await unidade(ct.unitId)).status).toBe("disponivel");
  });

  it("sem informar a condição continua como era: devolve sem marcar OK", async () => {
    const ct = await contratoComBikeNaRua();
    await comoAdmin().contracts.close({ id: ct.contractId, recalculate: false });

    const r = await aluguel(ct.rentalId);
    expect(r.status).toBe("returned");
    expect(r.returnCondition).toBeNull();
  });

  it("fica na Auditoria a devolução de cada bike com a condição", async () => {
    const ct = await contratoComBikeNaRua();
    await comoAdmin().contracts.close({
      id: ct.contractId, recalculate: false,
      bikes: [{ rentalId: ct.rentalId, condicao: "damaged", observacao: "Pneu furado" }],
    });
    const [log] = await alvo.db.select().from(schema.auditLogs)
      .where(and(eq(schema.auditLogs.acao, "devolveu_bike"), eq(schema.auditLogs.registroId, ct.rentalId)));
    expect(log).toMatchObject({ registroId: ct.rentalId, dadosDepois: { condicao: "damaged" } });
  });
});

describe("devolver uma bike (o botão de cada bike, agora com a mesma regra)", () => {
  it("danificada vai para manutenção com a descrição", async () => {
    const ct = await contratoComBikeNaRua();
    await comoAdmin().rentals.returnRental({ id: ct.rentalId, bikeCondition: "damaged", returnNotes: "Freio" });
    expect(await aluguel(ct.rentalId)).toMatchObject({ status: "returned", returnCondition: "damaged" });
    expect(await unidade(ct.unitId)).toMatchObject({ status: "manutencao", observacao: "Freio" });
  });

  it("OK não mexe na unidade", async () => {
    const ct = await contratoComBikeNaRua();
    await comoAdmin().rentals.returnRental({ id: ct.rentalId, bikeCondition: "ok" });
    expect(await aluguel(ct.rentalId)).toMatchObject({ status: "returned", returnCondition: "ok" });
    expect((await unidade(ct.unitId)).status).toBe("disponivel");
  });
});
