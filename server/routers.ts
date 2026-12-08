import { TRPCError } from "@trpc/server";
import crypto from "crypto";
import { z } from "zod";
import { sanitize, sanitizeDate, sanitizeDateString, sanitizeNumeric, sanitizePhone } from "./_core/utils";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { getReturnsDue, todaySaoPaulo } from "./overdue";
import { getAgenda } from "./agenda";
import { globalSearch, nomeTemAsPalavras } from "./search";
import { ordenarPeloNome } from "./ordem-pelo-nome";
import {
  extendRental,
  applyEarlyReturn,
  previewEarlyReturn,
  contractOpenRentalIds,
  type EarlyReturnPreview,
} from "./rental-period";
import {
  // Admin Users
  getAdminUserByEmail,
  getAdminUserById,
  getAllAdminUsers,
  createAdminUser,
  updateAdminUser,
  deleteAdminUser,
  updateAdminUserLastLogin,
  // Clients
  getClients,
  getClientById,
  createClient,
  encontrarClienteDuplicado,
  updateClient,
  deleteClient,
  archiveClient,
  getClientStats,
  getClientDocuments,
  addClientDocument,
  deleteClientDocument,
  // Bikes
  getBikes,
  getBikeById,
  createBike,
  updateBike,
  deleteBike,
  getBikeStats,
  // Bike Discount Rules
  getBikeDiscountRules,
  createBikeDiscountRule,
  deleteBikeDiscountRule,
  deleteAllBikeDiscountRules,
  // Rentals
  getRentals,
  getRentalById,
  createRental,
  updateRental,
  deleteRental,
  archiveRental,
  checkBikeAvailability,
  getRentalStats,
  // Rental Accessories
  getRentalAccessories,
  createRentalAccessory,
  deleteRentalAccessories,
  // Accessories
  getAccessories,
  getAccessoryById,
  createAccessory,
  updateAccessory,
  deleteAccessory,
  // Financial
  getExpenseCategories,
  createExpenseCategory,
  deleteExpenseCategory,
  updateExpenseCategory,
  getRevenueCategories,
  createRevenueCategory,
  deleteRevenueCategory,
  updateRevenueCategory,
  getExpenses,
  createExpense,
  updateExpense,
  deleteExpense,
  getRevenues,
  createRevenue,
  getWeeklyRevenueRows,
  getCategoriaReceitaAluguelId,
  updateRevenue,
  deleteRevenue,
  getFinancialReport,
  getFinancialEntries,
  // Settings
  getSetting,
  setSetting,
  getAllSettings,
  // Audit
  createAuditLog,
} from "./db";
import {
  listarAtualizacoes,
  criarAtualizacao,
  editarAtualizacao,
  apagarAtualizacao,
  contarAtualizacoesNaoLidas,
  marcarAtualizacoesLidas,
} from "./updates";
import { escapeHtml, sendNewLeadEmail, sendOwnerEmail, sendWelcomeEmail } from "./email";
import { enviarEmailDeContrato, sendReceiptEmail } from "./email-contract";
import { IDIOMAS, normalizarIdioma, type Idioma } from "./idioma";
import { documentoDoContrato, documentosDoReservar, paisDaNacionalidade } from "./nacionalidade";
import { carregarAjustesDevolucao } from "./contract-adjustments";
import { COOKIE_NAME } from "@shared/const";
import { enderecoEmLinha } from "@shared/enderecos";
import { rgValido } from "@shared/rg";
import { MAX_PARCELAS, parcelasDoCredito } from "@shared/pagamento";
import { getSessionCookieOptions } from "./_core/cookies";
import { protectedProcedure, publicProcedure, router } from "./_core/trpc";
import { ENV } from "./_core/env";

// ⚠️ SEM fallback. O segredo tem fonte única em `_core/env.ts`, que ABORTA o
// boot em produção se ele não existir. O default hardcoded que vivia aqui
// estava versionado no Git: quem lesse o repositório forjava sessão de admin.
const JWT_SECRET = ENV.cookieSecret;
const ADMIN_COOKIE = "btg_session";

/** Site da loja: destino do "retornar ao site" quando o setting está vazio.
 *  HOME, não a coleção de modelos (decisão do Matheus, 2026-08-04). */
const SITE_PADRAO = "https://biketogofloripa.com.br/";

/**
 * Horário combinado de entrega/busca: "HH:MM" (2026-08-18).
 *
 * Opcional aqui de propósito — os contratos criados antes da migração 0022 não
 * têm hora, e a conta deles cai no dia de calendário. Quem exige o preenchimento
 * é o FORMULÁRIO, porque a Cassiana sempre sabe o horário ("eu sempre pergunto
 * na hora da reserva.. e se não tiver, eu coloco um que acho ideal").
 */
const HORA_SCHEMA = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Horário inválido. Use HH:MM.")
  .optional()
  .nullable();

// ─── Validações de documento ─────────────────────────────────────────────────
function validarCPF(cpf: string): boolean {
  const digits = cpf.replace(/\D/g, "");
  if (digits.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(digits)) return false; // sequências iguais
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += parseInt(digits[i]) * (10 - i);
  let r = (sum * 10) % 11;
  if (r === 10 || r === 11) r = 0;
  if (r !== parseInt(digits[9])) return false;
  sum = 0;
  for (let i = 0; i < 10; i++) sum += parseInt(digits[i]) * (11 - i);
  r = (sum * 10) % 11;
  if (r === 10 || r === 11) r = 0;
  return r === parseInt(digits[10]);
}

// RG de qualquer estado, com letra (MG) ou 10 dígitos (RS): `shared/rg.ts`.
const validarRG = rgValido;
const MSG_RG_INVALIDO = "RG inválido. Confira o número: de 7 a 14 letras e números.";

function validarDocumentoCliente(input: {
  nacionalidade?: string | null;
  cpf?: string | null;
  rg?: string | null;
  tipoDocumento?: string | null;
  numeroPassaporte?: string | null;
}) {
  const { nacionalidade, cpf, rg, tipoDocumento, numeroPassaporte } = input;
  if (!nacionalidade) return; // sem nacionalidade informada, validação opcional

  if (nacionalidade === "brasileiro") {
    if (!cpf || cpf.replace(/\D/g, "").length === 0) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "CPF é obrigatório para brasileiros." });
    }
    if (!validarCPF(cpf)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "CPF inválido. Verifique os dígitos verificadores." });
    }
  }

  if (nacionalidade === "estrangeiro") {
    if (!numeroPassaporte || numeroPassaporte.trim().length === 0) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Número do passaporte é obrigatório para estrangeiros." });
    }
  }

  if (rg && rg.replace(/[.\-\s]/g, "").length > 0) {
    if (!validarRG(rg)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: MSG_RG_INVALIDO });
    }
  }
}

// ─── Helper: sign admin JWT ──────────────────────────────────────────────────
function signAdminToken(userId: number, role: string) {
  return jwt.sign({ userId, role }, JWT_SECRET, { expiresIn: "7d" });
}

// ─── Admin auth procedure ────────────────────────────────────────────────────
const adminAuthProcedure = publicProcedure.use(async ({ ctx, next }) => {
  // Try admin cookie first
  const token = ctx.req.cookies?.[ADMIN_COOKIE];
  if (token) {
    try {
      const decoded = jwt.verify(token, JWT_SECRET) as { userId: number; role: string };
      const user = await getAdminUserById(decoded.userId);
      if (user && user.active) {
        return next({ ctx: { ...ctx, adminUser: user } });
      }
    } catch {}
  }

  // Fallback: try Manus OAuth user with admin role
  if (ctx.user && ctx.user.role === "admin") {
    return next({
      ctx: {
        ...ctx,
        adminUser: {
          id: 0,
          name: ctx.user.name || "Admin",
          email: ctx.user.email || "",
          role: "admin" as const,
          active: true,
        },
      },
    });
  }

  throw new TRPCError({ code: "UNAUTHORIZED", message: "Faça login para acessar o sistema." });
});

const adminOnlyProcedure = adminAuthProcedure.use(({ ctx, next }) => {
  if ((ctx as any).adminUser?.role !== "admin") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Acesso restrito a administradores." });
  }
  return next({ ctx });
});

// ─── Publicador do changelog (login separado, fora de admin_users) ───────────
/**
 * Quem publica em `/atualizacoes` NÃO é um usuário do sistema (2026-08-17):
 * é uma credencial própria, guardada em variável de ambiente, usada só na
 * página escondida `/publicar-atualizacoes`.
 *
 * ⚠️ Cookie e claim SEPARADOS do login normal: o token leva `kind:
 * "publicador"` e mora em `btg_publicador`. Sem isso, um token de sessão comum
 * poderia ser aceito aqui (e o contrário), e o ponto do pedido é justamente que
 * estar logado no sistema — mesmo como admin — não dá direito de publicar.
 */
const PUBLICADOR_COOKIE = "btg_publicador";
const PUBLICADOR_TTL_MS = 12 * 60 * 60 * 1000; // 12h: sessão de publicação é pontual

function publicadorConfigurado() {
  return Boolean(ENV.publicadorUsuario && ENV.publicadorSenhaHash);
}

/** Lê o cookie de publicador. Devolve `false` para qualquer token que não seja dele. */
function ehPublicador(req: { cookies?: Record<string, string> }): boolean {
  const token = req.cookies?.[PUBLICADOR_COOKIE];
  if (!token) return false;
  try {
    const dados = jwt.verify(token, JWT_SECRET) as { kind?: string; usuario?: string };
    // O `kind` é o que impede um token de sessão comum de valer aqui.
    if (dados.kind !== "publicador") return false;
    // Trocar PUBLICADOR_USUARIO invalida as sessões antigas, que é o esperado
    // de uma troca de credencial.
    return Boolean(ENV.publicadorUsuario) && dados.usuario === ENV.publicadorUsuario;
  } catch {
    return false;
  }
}

const publicadorProcedure = publicProcedure.use(({ ctx, next }) => {
  if (!ehPublicador(ctx.req as any)) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Faça login para publicar atualizações.",
    });
  }
  return next({ ctx });
});

// ─── Auth router (custom email + password) ───────────────────────────────────
const authRouter = router({
  me: publicProcedure.query(async (opts) => {
    // Try admin cookie
    const token = opts.ctx.req.cookies?.[ADMIN_COOKIE];
    if (token) {
      try {
        const decoded = jwt.verify(token, JWT_SECRET) as { userId: number; role: string };
        const user = await getAdminUserById(decoded.userId);
        if (user && user.active) {
          return { id: user.id, name: user.name, email: user.email, role: user.role, source: "local" };
        }
      } catch {}
    }
    // Fallback to Manus OAuth
    if (opts.ctx.user) {
      return { ...opts.ctx.user, source: "manus" };
    }
    return null;
  }),

  login: publicProcedure
    // `.max()` porque é rota pública: sem teto, o corpo de 50MB do Express
    // chegava até o bcrypt (que ignora além de 72 bytes de qualquer forma).
    .input(z.object({ email: z.string().email().max(320), password: z.string().min(1).max(200) }))
    .mutation(async ({ input, ctx }) => {
      const user = await getAdminUserByEmail(input.email);
      if (!user || !user.active) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "E-mail ou senha incorretos." });
      }

      const valid = await bcrypt.compare(input.password, user.passwordHash);
      if (!valid) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "E-mail ou senha incorretos." });
      }

      const token = signAdminToken(user.id, user.role);
      await updateAdminUserLastLogin(user.id);

      ctx.res.cookie(ADMIN_COOKIE, token, {
        httpOnly: true,
        secure: ctx.req.secure || ctx.req.headers["x-forwarded-proto"] === "https",
        sameSite: "lax",
        maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
        path: "/",
      });

      return { success: true, user: { id: user.id, name: user.name, email: user.email, role: user.role } };
    }),

  logout: publicProcedure.mutation(({ ctx }) => {
    // Clear admin cookie
    ctx.res.clearCookie(ADMIN_COOKIE, { path: "/" });
    // Clear Manus cookie
    const cookieOptions = getSessionCookieOptions(ctx.req);
    ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
    return { success: true };
  }),

  // Manage admin users
  listUsers: adminOnlyProcedure.query(() => getAllAdminUsers()),

  createUser: adminOnlyProcedure
    .input(z.object({
      name: z.string().min(2),
      email: z.string().email(),
      password: z.string().min(6),
      role: z.enum(["admin", "operator"]).default("operator"),
    }))
    .mutation(async ({ input }) => {
      const existing = await getAdminUserByEmail(input.email);
      if (existing) throw new TRPCError({ code: "CONFLICT", message: "E-mail já cadastrado." });

      const passwordHash = await bcrypt.hash(input.password, 10);
      const id = await createAdminUser({ name: input.name, email: input.email, passwordHash, role: input.role });
      return { id };
    }),

  updateUser: adminOnlyProcedure
    .input(z.object({
      id: z.number(),
      name: z.string().optional(),
      email: z.string().email().optional(),
      password: z.string().min(6).optional(),
      role: z.enum(["admin", "operator"]).optional(),
      active: z.boolean().optional(),
    }))
    .mutation(async ({ input }) => {
      const { id, password, ...data } = input;
      const updateData: any = { ...data };
      if (password) updateData.passwordHash = await bcrypt.hash(password, 10);
      await updateAdminUser(id, updateData);
      return { success: true };
    }),

  deleteUser: adminOnlyProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await deleteAdminUser(input.id);
      return { success: true };
    }),
});

// ─── Clients router ───────────────────────────────────────────────────────────
const clientsRouter = router({
  list: adminAuthProcedure
    .input(z.object({
      search: z.string().optional(),
      status: z.enum(["lead", "verified", "blocked", "recusado"]).optional(),
      page: z.number().min(1).default(1),
      limit: z.number().min(1).max(100).default(20),
    }))
    .query(async ({ input }) => {
      const offset = (input.page - 1) * input.limit;
      const result = await getClients({ ...input, offset });
      const totalPages = Math.ceil(result.total / input.limit);
      return { ...result, page: input.page, totalPages };
    }),

  byId: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const client = await getClientById(input.id);
      if (!client) throw new TRPCError({ code: "NOT_FOUND", message: "Cliente não encontrado." });
      return client;
    }),

  create: adminAuthProcedure
    .input(z.object({
      name: z.string().min(2),
      firstName: z.string().min(2).optional(),
      lastName: z.string().min(2).optional(),
      cpf: z.string().optional(),
      rg: z.string().optional(),
      birthDate: z.string().optional(),
      gender: z.string().optional(),
      height: z.string().optional(),
      weight: z.string().optional(),
      pedalFrequency: z.string().optional(),
      origin: z.string().optional(),
      phone: z.string().optional(),
      email: z.string().email().optional().or(z.literal("")),
      instagram: z.string().optional(),
      accommodation: z.string().optional(),
      zipCode: z.string().optional(),
      street: z.string().optional(),
      number: z.string().optional(),
      neighborhood: z.string().optional(),
      city: z.string().optional(),
      state: z.string().optional(),
      country: z.string().optional(),
      notes: z.string().optional(),
      status: z.enum(["lead", "verified", "blocked", "recusado"]).default("lead"),
      // Bloco B — nacionalidade e documento
      nacionalidade: z.enum(["brasileiro", "estrangeiro"]).optional(),
      tipoDocumento: z.enum(["cnh", "rg", "passaporte"]).optional(),
      numeroPassaporte: z.string().max(50).optional(),
      complement: z.string().optional(),
      lgpdConsent: z.boolean().optional(),
      lgpdConsentAt: z.string().optional(),
      paisNacionalidade: z.string().max(50).optional(),
      // Idioma dos e-mails, do PDF e da página do contrato (2026-10-15)
      idioma: z.enum(IDIOMAS).optional(),
    }))
    .mutation(async ({ input }) => {
      validarDocumentoCliente({
        nacionalidade: input.nacionalidade,
        cpf: input.cpf,
        rg: input.rg,
        tipoDocumento: input.tipoDocumento,
        numeroPassaporte: input.numeroPassaporte,
      });

      // Cadastro repetido (pedido da dona, 2026-08-04). Aqui quem cadastra é a
      // LOJA, então a mensagem diz de quem é o cadastro: sem o nome ela não sabe
      // se achou a pessoa certa nem consegue ir até o registro existente.
      {
        const dup = await encontrarClienteDuplicado({
          cpf: input.cpf, email: input.email, passaporte: input.numeroPassaporte,
        });
        if (dup) {
          const porQue = dup.campo === "email" ? "e-mail" : dup.campo === "cpf" ? "CPF" : "passaporte";
          throw new TRPCError({
            code: "CONFLICT",
            message: `${dup.name} já está cadastrado com este ${porQue} (cliente #${dup.id}). Abra o cadastro existente em vez de criar outro.`,
          });
        }
      }

      const id = await createClient({
        ...input,
        source: "manual",
        firstName: sanitize(input.firstName) as string | null,
        lastName: sanitize(input.lastName) as string | null,
        cpf: sanitize(input.cpf) as string | null,
        rg: sanitize(input.rg) as string | null,
        birthDate: sanitize(input.birthDate) as string | null,
        gender: sanitize(input.gender) as string | null,
        height: sanitize(input.height) as string | null,
        weight: sanitize(input.weight) as string | null,
        pedalFrequency: sanitize(input.pedalFrequency) as string | null,
        origin: sanitize(input.origin) as string | null,
        phone: sanitize(input.phone) as string | null,
        email: sanitize(input.email) as string | null,
        instagram: sanitize(input.instagram) as string | null,
        accommodation: sanitize(input.accommodation) as string | null,
        zipCode: sanitize(input.zipCode) as string | null,
        street: sanitize(input.street) as string | null,
        number: sanitize(input.number) as string | null,
        neighborhood: sanitize(input.neighborhood) as string | null,
        city: sanitize(input.city) as string | null,
        state: sanitize(input.state) as string | null,
         country: sanitize(input.country) as string | null || "Brasil",
        notes: sanitize(input.notes) as string | null,
        nacionalidade: sanitize(input.nacionalidade) as "brasileiro" | "estrangeiro" | null,
        paisNacionalidade: sanitize(input.paisNacionalidade) as string | null,
        tipoDocumento: sanitize(input.tipoDocumento) as "cpf" | "passaporte" | null,
        numeroPassaporte: sanitize(input.numeroPassaporte) as string | null,
        complement: sanitize(input.complement) as string | null,
        lgpdConsent: input.lgpdConsent ?? false,
        lgpdConsentAt: input.lgpdConsent ? new Date() : null,
        idioma: input.idioma ?? "pt",
      });
      // Boas-vindas pro cliente cadastrado na mão pela Cassiana (2026-07-30).
      // Silencioso quando o cadastro veio sem e-mail, que é comum aqui.
      await sendWelcomeEmail({ nome: input.name, email: input.email, origem: "manual", idioma: input.idioma });
      return { id };
    }),
  update: adminAuthProcedure
    .input(z.object({
      id: z.number(),
      name: z.string().min(2).optional(),
      cpf: z.string().optional(),
      rg: z.string().optional(),
      birthDate: z.string().optional(),
      gender: z.string().optional(),
      height: z.string().optional(),
      weight: z.string().optional(),
      pedalFrequency: z.string().optional(),
      origin: z.string().optional(),
      phone: z.string().optional(),
      email: z.string().optional(),
      instagram: z.string().optional(),
      accommodation: z.string().optional(),
      zipCode: z.string().optional(),
      street: z.string().optional(),
      number: z.string().optional(),
      neighborhood: z.string().optional(),
      city: z.string().optional(),
      state: z.string().optional(),
      country: z.string().optional(),
      notes: z.string().optional(),
      status: z.enum(["lead", "verified", "blocked", "recusado"]).optional(),
      receiveEmail: z.boolean().optional(),
      blocked: z.boolean().optional(),
      // Bloco B — nacionalidade e documento
      nacionalidade: z.enum(["brasileiro", "estrangeiro"]).optional(),
      tipoDocumento: z.enum(["cnh", "rg", "passaporte"]).optional(),
      numeroPassaporte: z.string().max(50).optional(),
      complement: z.string().optional(),
      lgpdConsent: z.boolean().optional(),
      idioma: z.enum(IDIOMAS).optional(),
      paisNacionalidade: z.string().max(50).optional(),
    }))
    .mutation(async ({ input }) => {
      const { id, ...data } = input;

      // Validar documento SO quando campos de documento foram enviados
      const tocaDoc = data.nacionalidade !== undefined || data.cpf !== undefined
        || data.rg !== undefined || data.tipoDocumento !== undefined
        || data.numeroPassaporte !== undefined;
      if (tocaDoc) {
        validarDocumentoCliente({
          nacionalidade: data.nacionalidade,
          cpf: data.cpf,
          rg: data.rg,
          tipoDocumento: data.tipoDocumento,
          numeroPassaporte: data.numeroPassaporte,
        });
      }

      // Gravar APENAS os campos realmente enviados.
      // sanitize() só transforma "" -> null (limpeza intencional de campo enviado).
      // Campos undefined não entram no objeto, preservando o que já está no banco.
      const sanitized: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(data)) {
        if (value === undefined) continue;
        sanitized[key] = sanitize(value);
      }
      if (data.lgpdConsent !== undefined) {
        sanitized.lgpdConsent = data.lgpdConsent;
        sanitized.lgpdConsentAt = data.lgpdConsent ? new Date() : null;
      }

      await updateClient(id, sanitized);
      return { success: true };
    }),

  validate: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await updateClient(input.id, { status: "verified" });
      return { success: true };
    }),

  reject: adminAuthProcedure
    .input(z.object({ id: z.number(), motivo: z.string().min(1) }))
    .mutation(async ({ input }) => {
      await updateClient(input.id, { status: "recusado", motivoRecusa: input.motivo });
      return { success: true };
    }),

  delete: adminOnlyProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await archiveClient(input.id);
      await createAuditLog({ adminId: (ctx as any).adminUser?.id ?? null, acao: "arquivou_cliente", tabela: "clients", registroId: input.id });
      return { success: true };
    }),
  stats: adminAuthProcedure.query(() => getClientStats()),
  listArchived: adminAuthProcedure
    .input(z.object({
      page: z.number().min(1).default(1),
      limit: z.number().min(1).max(100).default(20),
    }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return { items: [], total: 0, totalPages: 0 };
      const { clients: clientsTable } = await import("../drizzle/schema");
      const { isNotNull, desc: descOp, sql: sqlOp } = await import("drizzle-orm");
      const offset = (input.page - 1) * input.limit;
      const where = isNotNull(clientsTable.deletedAt);
      const [items, countResult] = await Promise.all([
        db.select().from(clientsTable).where(where).orderBy(descOp(clientsTable.deletedAt)).limit(input.limit).offset(offset),
        db.select({ count: sqlOp<number>`count(*)` }).from(clientsTable).where(where),
      ]);
      const total = Number(countResult[0]?.count ?? 0);
      return { items, total, totalPages: Math.ceil(total / input.limit) };
    }),
  restore: adminOnlyProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { clients: clientsTable } = await import("../drizzle/schema");
      const { eq: eqOp } = await import("drizzle-orm");
      await db.update(clientsTable).set({ deletedAt: null }).where(eqOp(clientsTable.id, input.id));
      await createAuditLog({ adminId: (ctx as any).adminUser?.id ?? null, acao: "restaurou_cliente", tabela: "clients", registroId: input.id });
      const adminName = (ctx as any).adminUser?.name ?? (ctx as any).user?.name ?? "Admin";
      await sendOwnerEmail(
        `Cliente #${input.id} restaurado`,
        `<p>O registro do cliente #${input.id} foi restaurado do arquivo por ${escapeHtml(adminName)}.</p>`,
      );
      return { success: true };
    }),

  documents: adminAuthProcedure
    .input(z.object({ clientId: z.number() }))
    .query(({ input }) => getClientDocuments(input.clientId)),

  addDocument: adminAuthProcedure
    .input(z.object({
      clientId: z.number(),
      type: z.enum(["rg_front", "rg_back", "other"]),
      url: z.string().url(),
      cloudinaryPublicId: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const id = await addClientDocument(input);
      return { id };
    }),

  deleteDocument: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await deleteClientDocument(input.id);
      return { success: true };
    }),

  // SEC-1: admin obtains a short-lived upload token for a given clientId
  getUploadToken: adminAuthProcedure
    .input(z.object({ clientId: z.number() }))
    .mutation(({ input }) => {
      // Escopo `admin`: a loja pode REGRAVAR o documento (corrigir foto ruim).
      return { uploadToken: signUploadToken(input.clientId, "admin") };
    }),
});

// ─── Bikes router ─────────────────────────────────────────────────────────────
const bikesRouter = router({
  list: adminAuthProcedure
    .input(z.object({
      // LOTE-2: status removed — availability derived from bike_units
      search: z.string().nullish(),
      category: z.string().nullish(),
      page: z.number().min(1).default(1),
      limit: z.number().min(1).max(100).default(20),
    }))
    .query(async ({ input }) => {
      const { page, limit, ...rawFilters } = input;
      const filters = {
        search: rawFilters.search ?? undefined,
        category: rawFilters.category ?? undefined,
      };
      const allBikes = await getBikes(filters);
      const total = allBikes.length;
      const totalPages = Math.ceil(total / limit);
      const offset = (page - 1) * limit;
      const pageBikes = allBikes.slice(offset, offset + limit);

      // Derivar disponibilidade agregada por bike (soma dos tamanhos) — batch para eliminar N+1
      const { getDb, getSizeBreakdowns } = await import("./db");
      const db = await getDb();
      const { bikeSizes: bsTable } = await import("../drizzle/schema");
      const { inArray } = await import("drizzle-orm");

      const pageBikeIds = pageBikes.map(b => b.id);
      // todos os tamanhos das bikes da página numa única query
      const allSizes = (db && pageBikeIds.length)
        ? await db.select({ id: bsTable.id, bikeId: bsTable.bikeId })
            .from(bsTable).where(inArray(bsTable.bikeId, pageBikeIds))
        : [];
      const sizeIds = allSizes.map(s => s.id);
      const bdMap = await getSizeBreakdowns(sizeIds);   // UMA chamada batch

      // agrupar os tamanhos por bike
      const sizesByBike = new Map<number, number[]>();
      for (const s of allSizes) {
        const arr = sizesByBike.get(s.bikeId) ?? [];
        arr.push(s.id);
        sizesByBike.set(s.bikeId, arr);
      }

      const data = pageBikes.map(bike => {
        const ids = sizesByBike.get(bike.id) ?? [];
        let disponivelTotal = 0, qtdTotal = 0;
        for (const id of ids) {
          const bd = bdMap.get(id);
          if (bd) { disponivelTotal += bd.disponivel; qtdTotal += bd.total; }
        }
        return { ...bike, disponivelTotal, qtdTotal };
      });

      return { data, total, totalPages, page };
    }),

  byId: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const bike = await getBikeById(input.id);
      if (!bike) throw new TRPCError({ code: "NOT_FOUND", message: "Bicicleta não encontrada." });
      return bike;
    }),

  create: adminAuthProcedure
    .input(z.object({
      // Nº de série removido do formulário (Cassiana 2026-07-24): a bike é
      // identificada por modelo + unidades físicas (bike_units.numeroSistema).
      // A coluna é notNull+unique, então auto-preenchemos um valor interno
      // (nunca exibido) quando não vier. Vira coluna inerte na prática.
      serialNumber: z.string().optional(),
      model: z.string().min(1),
      brand: z.string().optional(),
      category: z.enum(["mtb", "speed", "gravel"]).optional(),
      size: z.string().optional(),
      sizes: z.string().optional(),
      color: z.string().optional(),
      description: z.string().optional(),
      weight: z.string().optional(),
      weightLimit: z.string().optional(),
      dailyRate: z.string().optional(),
      photoUrl: z.string().optional(),
      quantity: z.number().min(1).default(1),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const serialNumber = input.serialNumber?.trim()
        || `BTG-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const id = await createBike({ ...input, serialNumber } as any);
      return { id };
    }),

  update: adminAuthProcedure
    .input(z.object({
      id: z.number(),
      serialNumber: z.string().optional(),
      model: z.string().optional(),
      brand: z.string().optional(),
      category: z.enum(["mtb", "speed", "gravel"]).optional(),
      size: z.string().optional(),
      sizes: z.string().optional(),
      color: z.string().optional(),
      description: z.string().optional(),
      weight: z.string().optional(),
      weightLimit: z.string().optional(),
      dailyRate: z.string().optional(),
      photoUrl: z.string().optional(),
      quantity: z.number().optional(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      await updateBike(id, data as any);
      return { success: true };
    }),

  delete: adminOnlyProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await deleteBike(input.id);
      return { success: true };
    }),

  // LOTE-2: bikes.stats endpoint removed (zero front consumers; dashboard.summary calls getBikeStats directly)

  // Discount rules
  discountRules: adminAuthProcedure
    .input(z.object({ bikeId: z.number() }))
    .query(({ input }) => getBikeDiscountRules(input.bikeId)),

  // Q8: regras de N bikes numa query só (duplicar contrato precisa de todas
  // as bikes do contrato original pra recalcular o desconto no período novo).
  discountRulesBatch: adminAuthProcedure
    .input(z.object({ bikeIds: z.array(z.number()).max(50) }))
    .query(async ({ input }) => {
      const { getBikeDiscountRulesBatch } = await import("./db");
      const db = await getDb();
      return getBikeDiscountRulesBatch(db, input.bikeIds);
    }),

  addDiscountRule: adminAuthProcedure
    .input(z.object({
      bikeId: z.number(),
      minDays: z.number().min(1),
      discountPercent: z.string(),
    }))
    .mutation(async ({ input }) => {
      const id = await createBikeDiscountRule(input);
      return { id };
    }),

  deleteDiscountRule: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await deleteBikeDiscountRule(input.id);
      return { success: true };
    }),

  setDiscountRules: adminAuthProcedure
    .input(z.object({
      bikeId: z.number(),
      rules: z.array(z.object({ minDays: z.number().min(1), discountPercent: z.string() })),
    }))
    .mutation(async ({ input }) => {
      await deleteAllBikeDiscountRules(input.bikeId);
      for (const rule of input.rules) {
        await createBikeDiscountRule({ bikeId: input.bikeId, ...rule });
      }
      return { success: true };
    }),

  // ─── Bike Sizes ──────────────────────────────────────────────────────────────
  listSizes: adminAuthProcedure
    .input(z.object({
      bikeId: z.number(),
      // Com período: breakdown POR DATA (fluxo "datas primeiro" do contrato).
      // Sem período: disponibilidade de agora (comportamento antigo).
      startDate: z.string().optional(),
      endDate: z.string().optional(),
      excludeContractId: z.number().optional(), // edição: não se auto-contar
    }))
    .query(async ({ input }) => {
      const { getDb, getSizeBreakdowns } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { bikeSizes } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const rows = await db.select().from(bikeSizes).where(eq(bikeSizes.bikeId, input.bikeId));
      const sizeIds = rows.map(r => r.id);
      const breakdownMap = await getSizeBreakdowns(
        sizeIds, input.startDate, input.endDate, undefined, input.excludeContractId,
      );
      return rows.map((s) => {
        const bd = breakdownMap.get(s.id) ?? { total: 0, alugada: 0, manutencao: 0, disponivel: 0 };
        return { ...s, total: bd.total, disponivel: bd.disponivel,
                 quantidadeDisponivel: bd.disponivel, alugada: bd.alugada, manutencao: bd.manutencao };
      });
    }),
  addSize: adminAuthProcedure
    .input(z.object({
      bikeId: z.number(),
      tamanho: z.string().min(1),
      quantidadeTotal: z.number().min(0).default(0),
      quantidadeDisponivel: z.number().min(0).optional(), // inerte — disponibilidade é derivada
      observacao: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { bikeSizes } = await import("../drizzle/schema");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [row] = await db.insert(bikeSizes).values({
        bikeId: input.bikeId,
        tamanho: input.tamanho,
        quantidadeTotal: input.quantidadeTotal,
        quantidadeDisponivel: input.quantidadeTotal, // espelho do total; valor inerte (disponibilidade é derivada)
        observacao: sanitize(input.observacao) as string | null,
      }).returning();
      return row;
    }),
  updateSize: adminAuthProcedure
    .input(z.object({
      id: z.number(),
      tamanho: z.string().optional(),
      quantidadeTotal: z.number().optional(),
      quantidadeDisponivel: z.number().optional(), // inerte — disponibilidade é derivada
      observacao: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { bikeSizes } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { id, quantidadeDisponivel: _ignored, ...data } = input;
      const updateSet: Record<string, unknown> = {};
      if (data.tamanho !== undefined) updateSet.tamanho = data.tamanho;
      if (data.quantidadeTotal !== undefined) {
        updateSet.quantidadeTotal = data.quantidadeTotal;
        updateSet.quantidadeDisponivel = data.quantidadeTotal; // espelho inerte
      }
      if (data.observacao !== undefined) updateSet.observacao = sanitize(data.observacao);
      if (Object.keys(updateSet).length > 0)
        await db.update(bikeSizes).set(updateSet).where(eq(bikeSizes.id, id));
      return { success: true };
    }),
  deleteSize: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const { bikeSizes, bikeUnits } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Cascade: remove units first (no FK constraint in app layer)
      await db.delete(bikeUnits).where(eq(bikeUnits.bikeSizeId, input.id));
      await db.delete(bikeSizes).where(eq(bikeSizes.id, input.id));
      return { success: true };
    }),
  // ─── Bike Maintenance Logs ───────────────────────────────────────────────
  // LOTE-2: listMaintenance removed (vestigial — zero front consumers after BU-3C-FRONT-2)
  // LOTE-2: addMaintenance removed (was corrupting quantidadeDisponivel and freezing bikes.status — active mine)
  // LOTE-2: updateMaintenance removed (vestigial — was restoring quantidadeDisponivel from stale logs)
  uploadBikePhoto: adminAuthProcedure
    // Limites explícitos (2026-08-11): esta rota não tinha teto nenhum, nem no
    // schema nem no buffer decodificado. Base64 infla ~33%, então 8MB de string
    // comportam os 5MB de arquivo que a tela permite.
    .input(z.object({
      bikeId: z.number(),
      base64: z.string().max(8_000_000),
      mimeType: z.string().max(100).default("image/jpeg"),
    }))
    .mutation(async ({ input }) => {
      const { storagePut } = await import("./storage");
      const { bikes } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      if (!input.mimeType.startsWith("image/")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Envie uma imagem." });
      }
      const base64Data = input.base64.replace(/^data:[^;]+;base64,/, "");
      const buffer = Buffer.from(base64Data, "base64");
      // O tamanho que importa é o do arquivo DECODIFICADO, não o da string.
      if (buffer.byteLength > 5 * 1024 * 1024) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Imagem muito grande. Envie até 5MB." });
      }
      const ext = input.mimeType.split("/")[1] || "jpg";
      const key = `bikes/${input.bikeId}/photo-${Date.now()}.${ext}`;
      const { url } = await storagePut(key, buffer, input.mimeType);
      await db.update(bikes).set({ photoUrl: url }).where(eq(bikes.id, input.bikeId));
      return { url };
    }),
  // LOTE-2B: uploadMaintenancePhoto removed (vestigial model-level maintenance)
  // LOTE-2B: deleteMaintenanceLog removed (vestigial model-level maintenance)
});

// ─── Rentals router ───────────────────────────────────────────────────────────
const rentalsRouter = router({
  list: adminAuthProcedure
    .input(z.object({
      clientId: z.number().optional(),
      bikeId: z.number().optional(),
      status: z.enum(["pending", "active", "returned", "overdue", "cancelled"]).optional(),
      page: z.number().min(1).default(1),
      limit: z.number().min(1).max(100).default(20),
    }))
    .query(async ({ input }) => {
      const offset = (input.page - 1) * input.limit;
      const result = await getRentals({ ...input, offset });
      const totalPages = Math.ceil(result.total / input.limit);
      // Enrich each rental with bikeSize.tamanho (avoids "Não informado" in the UI)
      const sizeIdsSet = new Set<number>();
      for (const r of result.items) { if ((r as any).bikeSizeId) sizeIdsSet.add((r as any).bikeSizeId); }
      const sizeIds = Array.from(sizeIdsSet);
      let sizeMap = new Map<number, string>();
      if (sizeIds.length > 0) {
        const db = await getDb();
        if (db) {
          const { bikeSizes: bsTable } = await import("../drizzle/schema");
          const { inArray: inArrayOp } = await import("drizzle-orm");
          const rows = await db.select({ id: bsTable.id, tamanho: bsTable.tamanho }).from(bsTable).where(inArrayOp(bsTable.id, sizeIds));
          sizeMap = new Map(rows.map(r => [r.id, r.tamanho]));
        }
      }
      const enriched = result.items.map((r: any) => ({
        ...r,
        bikeSize: r.bikeSizeId ? { tamanho: sizeMap.get(r.bikeSizeId) ?? null } : null,
      }));
      return { ...result, items: enriched, page: input.page, totalPages };
    }),

  byId: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const rental = await getRentalById(input.id);
      if (!rental) throw new TRPCError({ code: "NOT_FOUND", message: "Aluguel não encontrado." });
      return rental;
    }),

  create: adminAuthProcedure
    .input(z.object({
      clientId: z.number(),
      bikeId: z.number(),
      startDate: z.string(),
      endDate: z.string().optional(),
      deliveryTime: z.string().optional(),
      dailyRate: z.string().optional(),
      totalAmount: z.string().optional(),
      discountPercent: z.string().optional(),
      depositAmount: z.string().optional(),
      paymentMethod: z.enum(["pix", "credit_card", "debit_card", "cash", "other"]).optional(),
      paymentStatus: z.enum(["pending", "paid", "partial", "refunded"]).default("pending"),
      notes: z.string().optional(),
      accessories: z.array(z.object({
        accessoryId: z.number(),
        quantity: z.number().min(1).default(1),
        dailyRate: z.string().optional(),
      })).optional(),
    }))
    .mutation(async ({ input }) => {
      const { accessories: rentalAccs, ...rentalData } = input;

      const data: any = {
        ...rentalData,
        startDate: sanitizeDateString(rentalData.startDate) as string,
        endDate: sanitizeDateString(rentalData.endDate),
        deliveryTime: sanitize(rentalData.deliveryTime),
        dailyRate: sanitizeNumeric(rentalData.dailyRate),
        totalAmount: sanitizeNumeric(rentalData.totalAmount),
        discountPercent: sanitizeNumeric(rentalData.discountPercent),
        depositAmount: sanitizeNumeric(rentalData.depositAmount),
        notes: sanitize(rentalData.notes),
        status: "active",
        source: "manual",
      };

      const id = await createRental(data);

      // LOTE-2B: updateBike({ status }) removed — availability derived from bike_units
      // Add accessories
      if (rentalAccs && rentalAccs.length > 0) {
        for (const acc of rentalAccs) {
          await createRentalAccessory({ rentalId: id, ...acc });
        }
      }

      return { id };
    }),

  update: adminAuthProcedure
    .input(z.object({
      id: z.number(),
      endDate: z.string().optional(),
      returnedAt: z.date().optional(),
      totalAmount: z.string().optional(),
      depositAmount: z.string().optional(),
      discountPercent: z.string().optional(),
      paymentMethod: z.enum(["pix", "credit_card", "debit_card", "cash", "other"]).optional(),
      paymentStatus: z.enum(["pending", "paid", "partial", "refunded"]).optional(),
      status: z.enum(["pending", "active", "returned", "overdue", "cancelled"]).optional(),
      bikeCondition: z.enum(["ok", "damaged"]).optional(),
      returnNotes: z.string().optional(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { id, ...data } = input;
      const rental = await getRentalById(id);
      if (!rental) throw new TRPCError({ code: "NOT_FOUND" });

      const updateData: any = {
        ...data,
        endDate: data.endDate ? sanitizeDateString(data.endDate) : undefined,
        totalAmount: data.totalAmount !== undefined ? sanitizeNumeric(data.totalAmount) : undefined,
        depositAmount: data.depositAmount !== undefined ? sanitizeNumeric(data.depositAmount) : undefined,
        discountPercent: data.discountPercent !== undefined ? sanitizeNumeric(data.discountPercent) : undefined,
        returnCondition: data.bikeCondition !== undefined ? data.bikeCondition : undefined,
        notes: data.notes !== undefined ? sanitize(data.notes) : (data.returnNotes !== undefined ? sanitize(data.returnNotes) : undefined),
      };

      await updateRental(id, updateData);

      // LOTE-2B: updateBike({ status }) removed — availability derived from bike_units
      return { success: true };
    }),

  // Return / close rental with condition check
  returnRental: adminAuthProcedure
    .input(z.object({
      id: z.number(),
      bikeCondition: z.enum(["ok", "damaged"]),
      returnNotes: z.string().optional(),
      // F10 — devolveu antes do combinado: recalcula o valor pelos dias usados.
      recalculate: z.boolean().optional(),
      returnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const rental = await getRentalById(input.id);
      if (!rental) throw new TRPCError({ code: "NOT_FOUND" });

      let recalc: EarlyReturnPreview | null = null;
      if (input.recalculate) {
        const dbR = await getDb();
        if (dbR) {
          recalc = await recalcEarlyReturn(
            dbR, input.id, input.returnDate ?? todaySaoPaulo(),
            (ctx as any).adminUser?.id ?? null,
          );
        }
      }

      await updateRental(input.id, { status: "returned", returnedAt: new Date() } as any);
      // Condição e manutenção: a mesma regra do "Encerrar" (2026-11-29).
      const dbD = await getDb();
      if (dbD) await registrarCondicaoDaBike(dbD, input.id, input.bikeCondition, input.returnNotes);

      // Status do CONTRATO tem que acompanhar a devolução (2026-07-28): sem isto
      // o contrato continuava "Ativo" com a bike já de volta, e só voltava ao
      // normal se alguém clicasse em "Recalcular status" na mão. O markReturned
      // da Agenda sempre fez isso; aqui faltava.
      const contractIdRet = (rental as any).contractId as number | null;
      if (contractIdRet) await recalcContractStatus(contractIdRet);

      // Valor mudou ⇒ o PDF guardado está desatualizado. Regera com o valor novo.
      if (recalc?.contractId) {
        const dbPdf = await getDb();
        if (dbPdf) await regenerateContractPdf(dbPdf, recalc.contractId, "returnRental");
      }
      await createAuditLog({
        adminId: (ctx as any).adminUser?.id ?? null,
        acao: "devolveu_bike",
        tabela: "rentals",
        registroId: input.id,
        dadosDepois: { condicao: input.bikeCondition, recalculado: !!recalc },
      });
      // ok: nao mexe em status (unidade fica livre porque rental vira 'returned' e sai do overlap)
      return { success: true, recalculated: recalc };
    }),

  /**
   * F10 — prévia do recálculo por devolução antecipada. Aceita 1 aluguel
   * (`rentalId`) ou o contrato inteiro (`contractId`, usado no "Encerrar
   * contrato"). Lista vazia = nada a recalcular (devolução na data combinada
   * ou depois). O servidor é a autoridade do número — a tela só exibe.
   */
  earlyReturnPreview: adminAuthProcedure
    .input(z.object({
      rentalId: z.number().optional(),
      contractId: z.number().optional(),
      returnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const when = input.returnDate ?? todaySaoPaulo();
      const ids = input.rentalId
        ? [input.rentalId]
        : input.contractId
        ? await contractOpenRentalIds(db, input.contractId)
        : [];
      const items: EarlyReturnPreview[] = [];
      for (const id of ids) {
        const pv = await previewEarlyReturn(db, id, when);
        if (pv) items.push(pv);
      }
      return {
        items,
        totalCredit: items.reduce((s, i) => s + parseFloat(i.creditAmount), 0).toFixed(2),
        alreadyPaid: items.some((i) => i.alreadyPaid),
        returnDate: when,
      };
    }),

  // F8 — renovação: estende a devolução mantendo a mesma unidade física.
  // Lógica em server/rental-period.ts (testável isolada).
  extend: adminAuthProcedure
    .input(z.object({
      rentalId: z.number(),
      newEndDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      let result;
      try {
        result = await extendRental(db, input.rentalId, input.newEndDate);
      } catch (err: any) {
        if (err?.message === "NOT_FOUND") {
          throw new TRPCError({ code: "NOT_FOUND", message: "Aluguel não encontrado." });
        }
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: err?.message ?? "Não foi possível renovar." });
      }
      await createAuditLog({
        adminId: (ctx as any).adminUser?.id ?? null,
        acao: "renovou_aluguel",
        tabela: "rentals",
        registroId: input.rentalId,
        dadosDepois: {
          novaDevolucao: result.newEndDate,
          diasAdicionados: result.addedDays,
          valorExtra: result.extraAmount,
          novoTotal: result.newTotal,
        },
      });
      return result;
    }),

  delete: adminOnlyProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const rental = await getRentalById(input.id);
      // LOTE-2B: updateBike({ status }) removed — availability derived from bike_units
      await archiveRental(input.id);
      await createAuditLog({ adminId: (ctx as any).adminUser?.id ?? null, acao: "arquivou_aluguel", tabela: "rentals", registroId: input.id });
      return { success: true };
    }),

  // Accessories for a rental
  accessories: adminAuthProcedure
    .input(z.object({ rentalId: z.number() }))
    .query(({ input }) => getRentalAccessories(input.rentalId)),

  stats: adminAuthProcedure.query(() => getRentalStats()),
  // Confirm all pending rentals in a contract
  confirmAll: adminOnlyProcedure
    .input(z.object({ contractId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { rentals: rentalsTable } = await import("../drizzle/schema");
      const { eq: eqOp, and: andOp, isNull: isNullOp } = await import("drizzle-orm");
      // Get all pending rentals for this contract
      const pendingRentals = await db.select().from(rentalsTable).where(
        andOp(eqOp(rentalsTable.contractId, input.contractId), eqOp(rentalsTable.status, "pending"), isNullOp(rentalsTable.deletedAt))
      );
      if (pendingRentals.length === 0) throw new TRPCError({ code: "NOT_FOUND", message: "Nenhuma reserva pendente encontrada." });
      // Block confirmation if client is not verified
      if (pendingRentals.length > 0) {
        const { contracts: contractsTable2, clients: clientsTable2 } = await import("../drizzle/schema");
        const [contract] = await db.select().from(contractsTable2).where(eqOp(contractsTable2.id, input.contractId));
        if (contract?.clientId) {
          const [client] = await db.select().from(clientsTable2).where(eqOp(clientsTable2.id, contract.clientId));
          if (client && client.status !== "verified") {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: `Cliente "${client.name}" ainda n\u00e3o foi verificado. Verifique o cliente antes de confirmar a reserva.`,
            });
          }
        }
      }
      // Confirm each rental: set status to active
      // LOTE-2B: updateBike({ status }) removed — availability derived from bike_units
      for (const rental of pendingRentals) {
        await updateRental(rental.id, { status: "active" } as any);
      }
      // Contrato passa a ATIVO ao confirmar a reserva — ativar NÃO depende de
      // pagamento (fluxo Cassiana 2026-07-22). Antes o status ficava preso em
      // "pendente" mesmo com os aluguéis ativos.
      {
        const { contracts: cActivate } = await import("../drizzle/schema");
        await db.update(cActivate).set({ status: "ativo" }).where(eqOp(cActivate.id, input.contractId));
      }
      // Receita NÃO entra aqui — só no CONFIRMAR PAGAMENTO (recebimento na
      // devolução). Antes registrava aqui E no pagamento → receita dobrada.
      // Garantir que toda linha de contract_accessories tenha uma unidade ligada.
      // NÃO marcamos mais status 'alugado' — a ocupação virou derivada de data
      // (accessory-availability.ts), então marcar aqui seria mentira p/ reservas
      // futuras sendo confirmadas. O fallback abaixo é dead-in-practice (o
      // createManual já liga a unidade), mas cobre linhas legadas sem unitId.
      try {
        const { contractAccessories: caTable } = await import("../drizzle/schema");
        const { eq: eqOp2 } = await import("drizzle-orm");
        const confirmPeriod = contractPeriodFromBikes(pendingRentals as any[]);
        const caRows = await db.select().from(caTable).where(eqOp2(caTable.contractId, input.contractId));
        const usadas: number[] = caRows.map((c: any) => c.unitId).filter((u: any): u is number => u != null);
        for (const ca of caRows) {
          if (ca.unitId) continue;
          const newUnitId = await reserveOneAccessoryUnit(db, ca.accessoryId, null, { ...confirmPeriod, excludeContractId: input.contractId }, usadas);
          if (newUnitId) { usadas.push(newUnitId); await db.update(caTable).set({ unitId: newUnitId }).where(eqOp2(caTable.id, ca.id)); }
        }
      } catch (err) { console.warn("[confirmAll] Unit linking error:", err); }
      // Ligar unidades físicas de bike para rentals que ainda não têm ligação (BU-3A)
      try {
        const { rentalBikeUnits: rbuTable } = await import("../drizzle/schema");
        const { eq: eqRbu } = await import("drizzle-orm");
        for (const rental of pendingRentals) {
          if (!rental.bikeSizeId) continue;
          const existing = await db.select({ id: rbuTable.id }).from(rbuTable).where(eqRbu(rbuTable.rentalId, rental.id)).limit(1);
          if (existing.length === 0) {
            await assignBikeUnits(db, rental.id, rental.bikeSizeId, rental.quantity ?? 1, rental.startDate, rental.endDate ?? null);
          }
        }
      } catch (err) { console.warn("[confirmAll] Bike unit linkage error:", err); }
      await createAuditLog({ adminId: (ctx as any).adminUser?.id ?? null, acao: "confirmou_reserva", tabela: "contracts", registroId: input.contractId });
      // Generate PDF, upload to S3, save pdfUrl, send email
      let pdfUrl: string | null = null;
      try {
        const { generateContractPdf } = await import("./pdf");
        const { storagePut } = await import("./storage");
        const { contracts: cTable2, clients: clTable2, accessories: accTable2, contractAccessories: caTable3, accessoryUnits: auTable3 } = await import("../drizzle/schema");
        const { eq: eqPdf, and: andPdf, isNull: isNullPdf } = await import("drizzle-orm");
        const [contractRow] = await db.select().from(cTable2).where(eqPdf(cTable2.id, input.contractId));
        const [clientRow] = contractRow?.clientId
          ? await db.select().from(clTable2).where(eqPdf(clTable2.id, contractRow.clientId))
          : [null];
        const data = await buildContractPdfData(db, input.contractId);
        const pdfBuffer = await generateContractPdf(data, data.idioma); // idioma do cliente
        const suffix = Date.now().toString(36);
        const { url } = await storagePut(`contracts/contrato-${input.contractId}-${suffix}.pdf`, pdfBuffer, "application/pdf");
        pdfUrl = url;
        // Save pdfUrl in contracts table
        const { contracts: cTable3 } = await import("../drizzle/schema");
        await db.update(cTable3).set({ pdfUrl: url }).where(eqPdf(cTable3.id, input.contractId));
      } catch (pdfErr) { console.warn("[confirmAll] PDF generation error:", pdfErr); }
      return { success: true, confirmed: pendingRentals.length, pdfUrl };
    }),

  // Reject all pending rentals in a contract
  rejectAll: adminOnlyProcedure
    .input(z.object({ contractId: z.number(), motivo: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { rentals: rentalsTable, contracts: contractsTable } = await import("../drizzle/schema");
      const { eq: eqOp, and: andOp, isNull: isNullOp } = await import("drizzle-orm");
      // Get all pending rentals for this contract
      const pendingRentals = await db.select().from(rentalsTable).where(
        andOp(eqOp(rentalsTable.contractId, input.contractId), eqOp(rentalsTable.status, "pending"), isNullOp(rentalsTable.deletedAt))
      );
      if (pendingRentals.length === 0) throw new TRPCError({ code: "NOT_FOUND", message: "Nenhuma reserva pendente encontrada." });
      // Cancel each rental
      for (const rental of pendingRentals) {
        await updateRental(rental.id, { status: "cancelled", notes: input.motivo || "Reserva recusada pelo admin" } as any);
      }
      // Cancel the contract
      await db.update(contractsTable).set({ status: "cancelado" }).where(eqOp(contractsTable.id, input.contractId));
      await createAuditLog({ adminId: (ctx as any).adminUser?.id ?? null, acao: "recusou_reserva", tabela: "contracts", registroId: input.contractId });
      return { success: true, rejected: pendingRentals.length };
    }),

});
// ─── Accessories routerr ─────────────────────────────────────────────────────
const accessoriesRouter = router({
  list: adminAuthProcedure
    .input(z.object({
      status: z.enum(["available", "rented", "maintenance", "lost"]).nullish(),
      search: z.string().nullish(),
      category: z.string().nullish(),
      page: z.number().min(1).default(1),
      limit: z.number().min(1).max(100).default(20),
    }))
    .query(async ({ input }) => {
      const { page, limit, ...rawFilters } = input;
      const filters = {
        status: rawFilters.status ?? undefined,
        search: rawFilters.search ?? undefined,
        category: rawFilters.category ?? undefined,
      };
      const allItems = await getAccessories(filters);
      const total = allItems.length;
      const totalPages = Math.ceil(total / limit);
      const offset = (page - 1) * limit;
      // Paginar ANTES de enriquecer: breakdown só dos itens da página, em UMA
      // query batch (antes era 1 query por acessório da tabela inteira).
      const pageItems = allItems.slice(offset, offset + limit);
      const ids = pageItems.map((i) => i.id);
      const { getAccessoryBreakdowns } = await import("./db");
      const bdMap = await getAccessoryBreakdowns(ids);

      // ⚠️ Bug achado pela Cassiana (2026-07-29): o estoque da lista vinha do
      // STATUS da unidade, e `alugado` virou INERTE em 2026-07-23 (a ocupação é
      // por DATA). Resultado: reserva de setembro deixava "0 / 2" em julho, e
      // unidade marcada antes daquele fix ficava presa pra sempre. A lista passa
      // a mostrar a disponibilidade de HOJE, derivada do overlap de contratos.
      const hoje = todaySaoPaulo();
      const dbPeriodo = await getDb();
      const { getAccessoryAvailabilityByPeriod } = await import("./accessory-availability");
      const porPeriodo = dbPeriodo
        ? await getAccessoryAvailabilityByPeriod(dbPeriodo, {
            accessoryIds: ids, startDate: hoje, endDate: hoje,
          })
        : [];
      const hojeMap = new Map(porPeriodo.map((p) => [p.accessoryId, p]));

      const data = pageItems.map((item) => {
        const breakdown = bdMap.get(item.id)!;
        const doDia = hojeMap.get(item.id);
        // `breakdown` (status) segue indo pro detalhe: manutenção/perdido/roubado
        // continuam sendo verdade absoluta e a tela mostra no tooltip.
        const emCirculacao = doDia?.total ?? breakdown.total;
        const livresHoje = doDia?.disponivel ?? breakdown.disponivel;
        return {
          ...item,
          quantidadeTotal: emCirculacao > 0 ? emCirculacao : (item.quantidadeTotal ?? item.quantity ?? 0),
          quantidadeDisponivel: livresHoje,
          breakdown: {
            ...breakdown,
            // O que a tela mostra em destaque agora é a foto de HOJE.
            disponivel: livresHoje,
            total: emCirculacao > 0 ? emCirculacao : breakdown.total,
            byVariante: breakdown.byVariante.map((v) => {
              const vHoje = doDia?.byVariante.find((x) => x.variante === v.variante);
              return vHoje
                ? { ...v, disponivel: vHoje.disponivel, total: vHoje.total }
                : v;
            }),
            // Guarda a contagem crua por status, pra quem precisar do detalhe.
            porStatus: { disponivel: breakdown.disponivel, alugado: breakdown.alugado, manutencao: breakdown.manutencao, perdido: breakdown.perdido, roubado: breakdown.roubado },
          },
        };
      });
      return { data, total, totalPages, page, referencia: hoje };
    }),
  listByCategory: adminAuthProcedure
    .query(async () => {
      const items = await getAccessories({});
      const grouped: Record<string, typeof items> = {};
      for (const item of items) {
        const cat = item.category ?? "Sem categoria";
        if (!grouped[cat]) grouped[cat] = [];
        grouped[cat].push(item);
      }
      return Object.entries(grouped).map(([category, accessories]) => ({ category, accessories }));
    }),
  updateQuantity: adminAuthProcedure
    .input(z.object({ id: z.number(), quantidadeTotal: z.number().min(0) }))
    .mutation(async ({ input }) => {
      await updateAccessory(input.id, { quantidadeTotal: input.quantidadeTotal, quantity: input.quantidadeTotal });
      return { success: true };
    }),

  byId: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const item = await getAccessoryById(input.id);
      if (!item) throw new TRPCError({ code: "NOT_FOUND", message: "Acessório não encontrado." });
      return item;
    }),

  create: adminAuthProcedure
    .input(z.object({
      name: z.string().min(1),
      description: z.string().optional(),
      category: z.string().optional(),
      serialNumber: z.string().optional(),
      dailyRate: z.string().optional(),
      purchasePrice: z.string().optional(),
      replacementValue: z.string().optional(),
      status: z.enum(["available", "rented", "maintenance", "lost"]).default("available"),
      obrigatorio: z.boolean().default(false),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const sanitizedAcc: any = {
        ...input,
        quantity: 1, // always start with 1 unit; quantity is managed via accessory_units
        quantidadeTotal: 1,
        quantidadeDisponivel: 1,
        description: sanitize(input.description),
        category: sanitize(input.category),
        serialNumber: sanitize(input.serialNumber),
        dailyRate: sanitizeNumeric(input.dailyRate),
        purchasePrice: sanitizeNumeric(input.purchasePrice),
        replacementValue: sanitizeNumeric(input.replacementValue),
        notes: sanitize(input.notes),
        obrigatorio: input.obrigatorio ?? false,
      };
      const id = await createAccessory(sanitizedAcc);
      // Auto-create 1 initial unit in accessory_units
      const { accessoryUnits } = await import("../drizzle/schema");
      const db = await (await import("./db")).getDb();
      if (db) {
        await db.insert(accessoryUnits).values([{ accessoryId: id, status: "disponivel" as const }]);
      }
      return { id };
    }),

  update: adminAuthProcedure
    .input(z.object({
      id: z.number(),
      name: z.string().optional(),
      description: z.string().optional(),
      category: z.string().optional(),
      serialNumber: z.string().optional(),
      quantity: z.number().optional(),
      dailyRate: z.string().optional(),
      purchasePrice: z.string().optional(),
      replacementValue: z.string().optional(),
      status: z.enum(["available", "rented", "maintenance", "lost"]).optional(),
      obrigatorio: z.boolean().optional(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { id, ...data } = input;
      const sanitizedAcc: any = {
        ...data,
        description: data.description !== undefined ? sanitize(data.description) : undefined,
        category: data.category !== undefined ? sanitize(data.category) : undefined,
        serialNumber: data.serialNumber !== undefined ? sanitize(data.serialNumber) : undefined,
        dailyRate: data.dailyRate !== undefined ? sanitizeNumeric(data.dailyRate) : undefined,
        purchasePrice: data.purchasePrice !== undefined ? sanitizeNumeric(data.purchasePrice) : undefined,
        replacementValue: data.replacementValue !== undefined ? sanitizeNumeric(data.replacementValue) : undefined,
        notes: data.notes !== undefined ? sanitize(data.notes) : undefined,
        obrigatorio: data.obrigatorio,
      };
      await updateAccessory(id, sanitizedAcc);
      // Handle quantidadeTotal change: create additional units or warn on decrease
      if (sanitizedAcc.quantidadeTotal !== undefined || sanitizedAcc.quantity !== undefined) {
        const newTotal = sanitizedAcc.quantidadeTotal ?? sanitizedAcc.quantity;
        if (newTotal !== undefined) {
          const { accessoryUnits } = await import("../drizzle/schema");
          const { eq: eqOp, count: countFn } = await import("drizzle-orm");
          const db = await (await import("./db")).getDb();
          if (db) {
            const [{ value: existingCount }] = await db
              .select({ value: countFn(accessoryUnits.id) })
              .from(accessoryUnits)
              .where(eqOp(accessoryUnits.accessoryId, id));
            const existing = Number(existingCount ?? 0);
            if (newTotal > existing) {
              // Create additional units
              const diff = newTotal - existing;
              const unitRows = Array.from({ length: diff }, () => ({ accessoryId: id, status: "disponivel" as const }));
              await db.insert(accessoryUnits).values(unitRows);
              return { success: true, unitsCreated: diff };
            } else if (newTotal < existing) {
              // Warn but do NOT delete existing units
              return { success: true, warning: `Existem ${existing} unidades cadastradas, mas quantidadeTotal foi definida como ${newTotal}. Nenhuma unidade foi removida.` };
            }
          }
        }
      }
      return { success: true };
    }),

  delete: adminOnlyProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await deleteAccessory(input.id);
      return { success: true };
    }),

  // ─── Unit-level endpoints ─────────────────────────────────────────────────
  getUnits: adminAuthProcedure
    .input(z.object({ accessoryId: z.number() }))
    .query(async ({ input }) => {
      const { accessoryUnits } = await import("../drizzle/schema");
      const { eq, asc } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) return [];
      const units = await db.select().from(accessoryUnits)
        .where(eq(accessoryUnits.accessoryId, input.accessoryId))
        .orderBy(asc(accessoryUnits.id));
      if (units.length === 0) return units;

      // "Não consigo ver onde ele ta alugado" (Cassiana, 2026-07-29). A cadeia
      // existe no banco mas não aparecia em tela nenhuma: unidade → contrato →
      // aluguel → datas. Aqui ela vira `reservas` por unidade, ordenadas.
      const ids = units.map((u) => u.id);
      const { contractAccessories: caT, rentals: rT } = await import("../drizzle/schema");
      const { inArray: inArr2, and: and2, isNull: isNull2, sql: sqlRaw } = await import("drizzle-orm");
      const rows = await db
        .select({
          unitId: caT.unitId,
          contractId: caT.contractId,
          startDate: sqlRaw<string>`min(${rT.startDate})`,
          endDate: sqlRaw<string>`max(${rT.endDate})`,
        })
        .from(caT)
        .innerJoin(rT, eq(rT.contractId, caT.contractId))
        .where(and2(
          inArr2(caT.unitId, ids),
          isNull2(rT.deletedAt),
          sqlRaw`${rT.status} IN ('pending','active','overdue')`,
        ))
        .groupBy(caT.unitId, caT.contractId);

      const porUnidade = new Map<number, Array<{ contractId: number; startDate: string; endDate: string }>>();
      for (const r of rows) {
        if (r.unitId == null) continue;
        const lista = porUnidade.get(r.unitId) ?? [];
        lista.push({ contractId: r.contractId, startDate: r.startDate, endDate: r.endDate });
        porUnidade.set(r.unitId, lista);
      }
      const hoje = todaySaoPaulo();
      return units.map((u) => {
        const reservas = (porUnidade.get(u.id) ?? []).sort((a, b) => a.startDate.localeCompare(b.startDate));
        const emUsoHoje = reservas.find((r) => r.startDate <= hoje && (!r.endDate || r.endDate >= hoje)) ?? null;
        const proxima = reservas.find((r) => r.startDate > hoje) ?? null;
        return { ...u, reservas, emUsoHoje, proxima };
      });
    }),

  availability: adminAuthProcedure
    .input(z.object({
      accessoryIds: z.array(z.number()).min(1),
      // Datas: quando presentes, a disponibilidade é POR PERÍODO (overlap de
      // contratos). Sem datas, cai no breakdown por status (estoque "de agora"),
      // para não quebrar chamadas que não têm período.
      startDate: z.string().optional(),
      endDate: z.string().optional(),
      excludeContractId: z.number().optional(),
    }))
    .query(async ({ input }) => {
      if (input.startDate && input.endDate) {
        const { getAccessoryAvailabilityByPeriod } = await import("./accessory-availability");
        const db = await (await import("./db")).getDb();
        const bds = await getAccessoryAvailabilityByPeriod(db, {
          accessoryIds: input.accessoryIds,
          startDate: input.startDate,
          endDate: input.endDate,
          excludeContractId: input.excludeContractId,
        });
        const byId = new Map(bds.map((b) => [b.accessoryId, b]));
        return input.accessoryIds.map((id) => ({
          accessoryId: id,
          variantes: (byId.get(id)?.byVariante ?? []).map((v) => ({ variante: v.variante, disponivel: v.disponivel })),
        }));
      }
      // UMA query batch em vez de 1 por acessório (fallback sem período)
      const { getAccessoryBreakdowns } = await import("./db");
      const bdMap = await getAccessoryBreakdowns(input.accessoryIds);
      return input.accessoryIds.map((id) => {
        const bd = bdMap.get(id)!;
        return { accessoryId: id, variantes: bd.byVariante.map((v) => ({ variante: v.variante, disponivel: v.disponivel })) };
      });
    }),
  updateUnitStatus: adminAuthProcedure
    .input(z.object({
      unitId: z.number(),
      status: z.enum(["disponivel", "alugado", "perdido", "manutencao", "roubado"]),
      observacao: z.string().optional(),
      variante: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { accessoryUnits } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.update(accessoryUnits).set({
        status: input.status,
        observacao: input.observacao ?? null,
        variante: input.variante ?? null,
      }).where(eq(accessoryUnits.id, input.unitId));
      return { success: true };
    }),

  /**
   * Código (nº de sistema) da unidade, editado pela loja (2026-11-26). O gerador
   * faz "3 letras do nome + sequência", e a dona quis poder trocar.
   *
   * Não repete dentro do MESMO acessório (maiúscula e espaço não contam): dois
   * "CAP-020" no mesmo contrato tornariam impossível conferir a devolução. Entre
   * acessórios diferentes pode, porque o próprio gerador já faz isso (os dois
   * faróis saem FAR-001). O PDF já gerado guarda o código antigo até "Gerar PDF".
   */
  updateUnitCode: adminAuthProcedure
    .input(z.object({
      unitId: z.number(),
      serialNumber: z.string().trim().min(1, "Informe o código.").max(50, "Use no máximo 50 caracteres."),
    }))
    .mutation(async ({ ctx, input }) => {
      const { accessoryUnits } = await import("../drizzle/schema");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [unidade] = await db.select().from(accessoryUnits).where(eq(accessoryUnits.id, input.unitId));
      if (!unidade) throw new TRPCError({ code: "NOT_FOUND", message: "Unidade não encontrada." });

      const [repetida] = await db.select({ id: accessoryUnits.id }).from(accessoryUnits).where(and(
        eq(accessoryUnits.accessoryId, unidade.accessoryId),
        drizzleSql`${accessoryUnits.id} <> ${unidade.id}`,
        drizzleSql`lower(trim(${accessoryUnits.serialNumber})) = lower(${input.serialNumber})`,
      )).limit(1);
      if (repetida) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `Já existe outra unidade deste acessório com o código ${input.serialNumber}.`,
        });
      }

      await db.update(accessoryUnits)
        .set({ serialNumber: input.serialNumber })
        .where(eq(accessoryUnits.id, unidade.id));
      await createAuditLog({
        adminId: (ctx as any).adminUser?.id ?? null,
        acao: "editou_codigo_acessorio",
        tabela: "accessories",
        registroId: unidade.accessoryId,
        dadosAntes: { serialNumber: unidade.serialNumber },
        dadosDepois: { serialNumber: input.serialNumber, unitId: unidade.id },
      });
      return { success: true };
    }),

  deleteUnit: adminAuthProcedure
    .input(z.object({ unitId: z.number() }))
    .mutation(async ({ input }) => {
      const { accessoryUnits, accessories } = await import("../drizzle/schema");
      const { eq, sql } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Check unit exists and is not rented
      const [unit] = await db.select().from(accessoryUnits).where(eq(accessoryUnits.id, input.unitId));
      if (!unit) throw new TRPCError({ code: "NOT_FOUND", message: "Unidade não encontrada." });
      if (unit.status === "alugado") throw new TRPCError({ code: "BAD_REQUEST", message: "Não é possível excluir unidade alugada." });
      const accessoryId = unit.accessoryId;
      await db.delete(accessoryUnits).where(eq(accessoryUnits.id, input.unitId));
      // Recalculate quantidadeTotal from real count of remaining units
      await db.update(accessories)
        .set({
          quantidadeTotal: sql`(SELECT COUNT(*) FROM accessory_units WHERE "accessoryId" = ${accessoryId})`,
          quantity: sql`(SELECT COUNT(*) FROM accessory_units WHERE "accessoryId" = ${accessoryId})`,
        })
        .where(eq(accessories.id, accessoryId));
      return { success: true };
    }),

  createUnit: adminAuthProcedure
    .input(z.object({
      accessoryId: z.number(),
      serialNumber: z.string().optional(),
      variante: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { accessoryUnits, accessories } = await import("../drizzle/schema");
      const { eq, sql } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [row] = await db.insert(accessoryUnits).values({
        accessoryId: input.accessoryId,
        serialNumber: input.serialNumber ?? null,
        variante: input.variante ?? null,
        status: "disponivel",
      }).returning();
      // Sync quantidadeTotal and quantity on the parent accessory
      await db.update(accessories)
        .set({
          quantidadeTotal: sql`(SELECT COUNT(*) FROM accessory_units WHERE "accessoryId" = ${input.accessoryId})`,
          quantity: sql`(SELECT COUNT(*) FROM accessory_units WHERE "accessoryId" = ${input.accessoryId})`,
        })
        .where(eq(accessories.id, input.accessoryId));
      return row;
    }),

  // ACC-2: bulk add units by variante
  addUnits: adminAuthProcedure
    .input(z.object({
      accessoryId: z.number(),
      variante: z.string().optional(),
      quantity: z.number().int().min(1).max(50),
    }))
    .mutation(async ({ input }) => {
      const { accessoryUnits, accessories } = await import("../drizzle/schema");
      const { eq, sql, and, isNull } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // Fetch accessory name for serial prefix
      const [acc] = await db.select({ name: accessories.name })
        .from(accessories)
        .where(eq(accessories.id, input.accessoryId));
      if (!acc) throw new TRPCError({ code: "NOT_FOUND", message: "Acessório não encontrado." });

      // Build 3-letter uppercase prefix from accessory name
      const prefix = acc.name
        .replace(/[^a-zA-Z]/g, "")
        .toUpperCase()
        .slice(0, 3)
        .padEnd(3, "X");

      // Find current max serial number for this accessory to ensure uniqueness
      const existingUnits = await db.select({ serialNumber: accessoryUnits.serialNumber })
        .from(accessoryUnits)
        .where(eq(accessoryUnits.accessoryId, input.accessoryId));

      // Extract numeric suffixes from existing serials matching our prefix
      let maxSeq = 0;
      for (const u of existingUnits) {
        if (u.serialNumber && u.serialNumber.startsWith(prefix + "-")) {
          const num = parseInt(u.serialNumber.slice(prefix.length + 1), 10);
          if (!isNaN(num) && num > maxSeq) maxSeq = num;
        }
      }

      // Build insert rows
      const rows = Array.from({ length: input.quantity }, (_, i) => ({
        accessoryId: input.accessoryId,
        serialNumber: `${prefix}-${String(maxSeq + i + 1).padStart(3, "0")}`,
        variante: input.variante ?? null,
        status: "disponivel" as const,
      }));

      const inserted = await db.insert(accessoryUnits).values(rows).returning();

      // Recalculate quantidadeTotal
      await db.update(accessories)
        .set({
          quantidadeTotal: sql`(SELECT COUNT(*) FROM accessory_units WHERE "accessoryId" = ${input.accessoryId})`,
          quantity: sql`(SELECT COUNT(*) FROM accessory_units WHERE "accessoryId" = ${input.accessoryId})`,
        })
        .where(eq(accessories.id, input.accessoryId));

      return { inserted: inserted.length };
    }),

  // ACC-3: remove N available units from a variante
  removeAvailableUnit: adminAuthProcedure
    .input(z.object({
      accessoryId: z.number(),
      variante: z.string().optional(),
      quantity: z.number().int().min(1).default(1),
    }))
    .mutation(async ({ input }) => {
      const { accessoryUnits, accessories } = await import("../drizzle/schema");
      const { eq, sql, and, isNull, desc } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Find the N most-recent available units for this variante
      const varianteFilter = input.variante
        ? eq(accessoryUnits.variante, input.variante)
        : isNull(accessoryUnits.variante);
      const units = await db.select()
        .from(accessoryUnits)
        .where(and(
          eq(accessoryUnits.accessoryId, input.accessoryId),
          eq(accessoryUnits.status, "disponivel"),
          varianteFilter,
        ))
        .orderBy(desc(accessoryUnits.id))
        .limit(input.quantity);
      if (units.length === 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Sem unidades disponíveis para remover nesta variante.",
        });
      }
      if (units.length < input.quantity) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Apenas ${units.length} unidade(s) disponível(is) para remover.`,
        });
      }
      const ids = units.map(u => u.id);
      const { inArray: inArr } = await import("drizzle-orm");
      await db.delete(accessoryUnits).where(inArr(accessoryUnits.id, ids));
      // Recalculate quantidadeTotal
      await db.update(accessories)
        .set({
          quantidadeTotal: sql`(SELECT COUNT(*) FROM accessory_units WHERE "accessoryId" = ${input.accessoryId})`,
          quantity: sql`(SELECT COUNT(*) FROM accessory_units WHERE "accessoryId" = ${input.accessoryId})`,
        })
        .where(eq(accessories.id, input.accessoryId));
      return { success: true, removedCount: ids.length };
    }),

  /**
   * Renomeia uma VARIANTE inteira de um acessório (2026-09-14).
   *
   * Pedido da Cassiana: *"esse nome não consigo alterar? eu vi essa semana que é
   * 120cm, não 150cm"*. Não havia caminho: a variante só era editável unidade a
   * unidade, e só nas que estavam em manutenção, perdidas ou roubadas.
   *
   * ⚠️ Por que renomear é SEGURO e excluir não: o texto da variante mora em UM
   * lugar só, `accessory_units.variante`. Contratos, PDF, e-mail e a página do
   * cliente apontam para a unidade pelo `unitId` e leem o nome ao vivo — então o
   * nome novo aparece em tudo, inclusive nos contratos antigos (que é o certo:
   * eram 120cm desde sempre, o cadastro estava errado). Excluir, ao contrário, é
   * `DELETE` definitivo e deixa esses `unitId` apontando para o nada.
   *
   * Se já existir outra variante com o nome de destino, as unidades seriam
   * JUNTADAS num grupo só — e separar depois não tem caminho na tela. Por isso
   * exige `juntar: true` explícito, confirmado por ela.
   */
  renameVariante: adminAuthProcedure
    .input(z.object({
      accessoryId: z.number(),
      /** `null` = o grupo "Padrão" (unidades sem variante). */
      de: z.string().nullable(),
      para: z.string().max(100),
      juntar: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { accessoryUnits } = await import("../drizzle/schema");
      const { eq, and, isNull, ne, or, sql: sqlR } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const para = input.para.trim();
      const de = input.de?.trim() || null;
      if (!para) throw new TRPCError({ code: "BAD_REQUEST", message: "Digite o novo nome da variante." });
      if (para === de) return { success: true, renomeadas: 0 };

      const doGrupo = de == null ? isNull(accessoryUnits.variante) : eq(accessoryUnits.variante, de);
      const unidades = await db.select({ id: accessoryUnits.id }).from(accessoryUnits)
        .where(and(eq(accessoryUnits.accessoryId, input.accessoryId), doGrupo));
      if (unidades.length === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Essa variante não existe mais neste acessório. Atualize a tela." });
      }

      // Destino já em uso por OUTRO grupo? Só junta com confirmação explícita.
      const [colide] = await db.select({ n: sqlR<number>`count(*)` }).from(accessoryUnits)
        .where(and(
          eq(accessoryUnits.accessoryId, input.accessoryId),
          eq(accessoryUnits.variante, para),
          de == null ? sqlR`true` : or(isNull(accessoryUnits.variante), ne(accessoryUnits.variante, de)),
        ));
      if (Number(colide?.n ?? 0) > 0 && !input.juntar) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `Já existe a variante "${para}" neste acessório. Confirme para juntar as unidades nela.`,
        });
      }

      await db.update(accessoryUnits).set({ variante: para })
        .where(and(eq(accessoryUnits.accessoryId, input.accessoryId), doGrupo));

      await createAuditLog({
        adminId: (ctx as any).adminUser?.id ?? null,
        acao: "renomeou_variante_acessorio",
        tabela: "accessories",
        registroId: input.accessoryId,
        dadosAntes: { variante: de },
        dadosDepois: { variante: para, unidades: unidades.length, juntou: Number(colide?.n ?? 0) > 0 },
      });
      return { success: true, renomeadas: unidades.length };
    }),
});

// ─── Financial router ────────────────────────────────────────────────────────
// ⚠️ TODO o financeiro é `adminOnlyProcedure` (2026-08-04). O papel "operador"
// existia pela metade: ele via receita, despesa e lucro da loja inteira, e só
// descobria o limite ao tomar erro. A régua ficou: **operador toca a operação,
// admin toca o dinheiro e a configuração.**
const financialRouter = router({
  // Expense categories
  expenseCategories: adminOnlyProcedure.query(() => getExpenseCategories()),
  createExpenseCategory: adminOnlyProcedure
    .input(z.object({ name: z.string().min(1) }))
    .mutation(async ({ input }) => {
      const id = await createExpenseCategory(input);
      return { id };
    }),
  updateExpenseCategory: adminOnlyProcedure
    .input(z.object({ id: z.number(), name: z.string().min(1) }))
    .mutation(async ({ input }) => {
      await updateExpenseCategory(input.id, { name: input.name });
      return { success: true };
    }),
  deleteExpenseCategory: adminOnlyProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await deleteExpenseCategory(input.id);
      return { success: true };
    }),

  // Revenue categories
  revenueCategories: adminOnlyProcedure.query(() => getRevenueCategories()),
  createRevenueCategory: adminOnlyProcedure
    .input(z.object({ name: z.string().min(1) }))
    .mutation(async ({ input }) => {
      const id = await createRevenueCategory(input);
      return { id };
    }),
  updateRevenueCategory: adminOnlyProcedure
    .input(z.object({ id: z.number(), name: z.string().min(1) }))
    .mutation(async ({ input }) => {
      await updateRevenueCategory(input.id, { name: input.name });
      return { success: true };
    }),
  deleteRevenueCategory: adminOnlyProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await deleteRevenueCategory(input.id);
      return { success: true };
    }),

  // Expenses
  expenses: adminOnlyProcedure
    .input(z.object({
      categoryId: z.number().optional(),
      startDate: z.string().optional(),
      endDate: z.string().optional(),
      limit: z.number().min(1).max(1000).default(50),
      offset: z.number().min(0).default(0),
    }))
    .query(({ input }) => getExpenses(input)),

  createExpense: adminOnlyProcedure
    .input(z.object({
      categoryId: z.number(),
      description: z.string().min(1),
      amount: z.string(),
      date: z.string(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const dateVal = sanitizeDateString(input.date);
      if (!dateVal) throw new TRPCError({ code: "BAD_REQUEST", message: "Data inválida." });
      const id = await createExpense({
        categoryId: input.categoryId,
        description: input.description,
        amount: sanitizeNumeric(input.amount) as string,
        date: dateVal,
      } as any);
      return { id };
    }),

  updateExpense: adminOnlyProcedure
    .input(z.object({
      id: z.number(),
      categoryId: z.number().optional(),
      description: z.string().optional(),
      amount: z.string().optional(),
      date: z.string().optional(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { id, ...data } = input;
      const updateData: any = { ...data };
      if (data.date) updateData.date = sanitizeDateString(data.date);
      if (data.amount !== undefined) updateData.amount = sanitizeNumeric(data.amount);
      await updateExpense(id, updateData);
      return { success: true };
    }),

  deleteExpense: adminOnlyProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await deleteExpense(input.id);
      return { success: true };
    }),

  // Revenues (extra)
  revenues: adminOnlyProcedure
    .input(z.object({
      categoryId: z.number().optional(),
      startDate: z.string().optional(),
      endDate: z.string().optional(),
      limit: z.number().min(1).max(1000).default(50),
      offset: z.number().min(0).default(0),
    }))
    .query(({ input }) => getRevenues(input)),

  /**
   * Q6 — lançamentos do período para exportar (receitas + despesas, linha a
   * linha, com nome de categoria). Sem paginação de propósito: o CSV do
   * contador é do período inteiro, não da página que está na tela.
   */
  entries: adminOnlyProcedure
    .input(z.object({
      startDate: z.string().optional(),
      endDate: z.string().optional(),
    }))
    .query(({ input }) => getFinancialEntries(input)),

  createRevenue: adminOnlyProcedure
    .input(z.object({
      categoryId: z.number(),
      description: z.string().min(1),
      amount: z.string(),
      date: z.string(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const dateVal = sanitizeDateString(input.date);
      if (!dateVal) throw new TRPCError({ code: "BAD_REQUEST", message: "Data inválida." });
      const id = await createRevenue({
        categoryId: input.categoryId,
        description: input.description,
        amount: sanitizeNumeric(input.amount) as string,
        date: dateVal,
      } as any);
      return { id };
    }),

  updateRevenue: adminOnlyProcedure
    .input(z.object({
      id: z.number(),
      categoryId: z.number().optional(),
      description: z.string().optional(),
      amount: z.string().optional(),
      date: z.string().optional(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { id, ...data } = input;
      const updateData: any = { ...data };
      if (data.date) updateData.date = sanitizeDateString(data.date);
      if (data.amount !== undefined) updateData.amount = sanitizeNumeric(data.amount);
      await updateRevenue(id, updateData);
      return { success: true };
    }),

  deleteRevenue: adminOnlyProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await deleteRevenue(input.id);
      return { success: true };
    }),

  // Financial report
  report: adminOnlyProcedure
    .input(z.object({
      startDate: z.string(),
      endDate: z.string(),
    }))
    .query(({ input }) => getFinancialReport(input.startDate, input.endDate)),
});

// ─── Settings router ─────────────────────────────────────────────────────────
const settingsRouter = router({
  getAll: adminAuthProcedure.query(() => getAllSettings()),

  /**
   * Textos legais PADRÃO do contrato (Objeto + Termos), por idioma.
   *
   * Mesma fonte que o PDF usa como fallback (server/contract-defaults.ts).
   * A tela de Configurações pré-preenche os campos vazios com isto — antes o
   * PDF saía com estas cláusulas mas a tela mostrava em branco, escondendo o
   * texto legal real. Ao salvar, o texto passa a viver no banco
   * (company_object_<lang> / company_terms_<lang>) e vira a fonte única.
   */
  getContractDefaults: adminAuthProcedure.query(async () => {
    const { DEFAULT_OBJETO, DEFAULT_TERMOS } = await import("./contract-defaults");
    return { objeto: DEFAULT_OBJETO, termos: DEFAULT_TERMOS };
  }),

  get: adminAuthProcedure
    .input(z.object({ key: z.string() }))
    .query(({ input }) => getSetting(input.key)),

  set: adminOnlyProcedure
    .input(z.object({ key: z.string(), value: z.string() }))
    .mutation(async ({ input }) => {
      // Sanitize phone numbers before saving
      const phoneKeys = ["whatsapp_number", "notification_phone"];
      const valueToSave = phoneKeys.includes(input.key)
        ? (sanitizePhone(input.value) ?? input.value)
        : input.value;
      await setSetting(input.key, valueToSave);
      return { success: true };
    }),

  setMany: adminOnlyProcedure
    .input(z.object({ entries: z.array(z.object({ key: z.string(), value: z.string() })) }))
    .mutation(async ({ input }) => {
      const phoneKeys = ["whatsapp_number", "notification_phone"];
      for (const e of input.entries) {
        const valueToSave = phoneKeys.includes(e.key)
          ? (sanitizePhone(e.value) ?? e.value)
          : e.value;
        await setSetting(e.key, valueToSave);
      }
      return { success: true };
    }),
  /**
   * Dispara um e-mail de teste para a caixa das Configurações e DEVOLVE o
   * motivo quando falha. Existe porque o envio é não-fatal por construção: sem
   * isto, "não chegou" e "nem tentou" são a mesma coisa na tela.
   */
  sendTestEmail: adminOnlyProcedure
    // `destino` vazio = manda para a caixa configurada (comportamento de sempre).
    .input(z.object({ destino: z.string().max(200).optional() }).optional())
    .mutation(async ({ input }) => {
      const { enviarEmailDeTeste } = await import("./email");
      return enviarEmailDeTeste(input?.destino);
    }),

  uploadLogo: adminOnlyProcedure
    // Logo de cabeçalho de e-mail e PDF: 2MB é folga generosa (2026-08-11).
    // Antes não havia teto nenhum.
    .input(z.object({
      base64: z.string().max(3_000_000),
      mimeType: z.string().max(100).default("image/png"),
    }))
    .mutation(async ({ input }) => {
      const mime = input.mimeType || "image/png";
      if (!mime.startsWith("image/")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Apenas imagens são permitidas para a logo." });
      }
      const { storagePut } = await import("./storage");
      const base64Data = input.base64.replace(/^data:[^;]+;base64,/, "");
      const buffer = Buffer.from(base64Data, "base64");
      if (buffer.byteLength > 2 * 1024 * 1024) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Logo muito grande. Envie até 2MB." });
      }
      const ext = mime.split("/")[1] || "png";
      const key = `company/logo-${Date.now()}.${ext}`;
      const { url } = await storagePut(key, buffer, mime);
      await setSetting("company_logo_url", url);
      return { url };
    }),
});

// ─── SEC-1: Upload token helpers (HMAC, stateless, 2h TTL) ─────────────────
const UPLOAD_TOKEN_TTL_MS = 2 * 60 * 60 * 1000; // 2h

/**
 * Escopo do token de upload (2026-08-07).
 *
 * `pre`   = emitido pelo `/reservar`, para o CLIENTE anexar o documento.
 *           **Uso único por lado**: se aquele lado já tem arquivo, recusa.
 * `admin` = emitido por `clients.getUploadToken`, com a loja logada. Continua
 *           podendo REGRAVAR, porque o `ClientFormModal` reenvia o documento
 *           toda vez que o cadastro é salvo — travar aqui quebraria a correção
 *           de um documento borrado, que é fluxo real dela.
 *
 * O escopo entra no payload assinado: um token `pre` não vira `admin` sem a
 * chave. Formato: `<escopo>.<clientId>.<exp>.<hmac>`.
 *
 * ⚠️ Muda o formato do token. Os emitidos antes do deploy param de valer (a
 * tela diz "Sessão de envio expirada. Refaça o pré-cadastro."). Na prática a
 * janela é de segundos: os dois fluxos pedem o token e usam em seguida.
 */
type EscopoUpload = "pre" | "admin";

function signUploadToken(clientId: number, escopo: EscopoUpload): string {
  const exp = Date.now() + UPLOAD_TOKEN_TTL_MS;
  const payload = `${escopo}.${clientId}.${exp}`;
  const sig = crypto.createHmac("sha256", ENV.cookieSecret).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

function verifyUploadToken(token: string): { clientId: number; escopo: EscopoUpload } | null {
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [escopoStr, clientIdStr, expStr, sig] = parts;
  if (escopoStr !== "pre" && escopoStr !== "admin") return null;
  const payload = `${escopoStr}.${clientIdStr}.${expStr}`;
  const expected = crypto.createHmac("sha256", ENV.cookieSecret).update(payload).digest("hex");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Date.now() > Number(expStr)) return null;
  const id = Number(clientIdStr);
  if (!Number.isInteger(id) || id <= 0) return null;
  return { clientId: id, escopo: escopoStr };
}

if (!ENV.cookieSecret) {
  console.warn("[SEC-1] WARNING: cookieSecret is empty — upload tokens will be insecure!");
}

// ─── Token de acompanhamento do contrato (HMAC, sem estado) ──────────────────
// O cliente abre o contrato pelo LINK, sem login: o link É a credencial. Por
// isso nunca pode ser `/contrato/5` (trocar o número veria contrato alheio) —
// vai assinado, mesmo padrão do token de upload do pré-cadastro.
//
// Sem TTL de propósito: é o contrato DELE, e o e-mail fica na caixa de entrada
// por meses. O prefixo "contract." separa este token do de upload, para uma
// assinatura nunca valer para o outro propósito.
export function signContractToken(contractId: number): string {
  const sig = crypto.createHmac("sha256", ENV.cookieSecret).update(`contract.${contractId}`).digest("hex");
  return `${contractId}.${sig}`;
}

function verifyContractToken(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [idStr, sig] = parts;
  const expected = crypto.createHmac("sha256", ENV.cookieSecret).update(`contract.${idStr}`).digest("hex");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const id = Number(idStr);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// ─── Public API (for Shopify integration) ────────────────────────────────────
const publicApiRouter = router({
  /**
   * Acompanhamento do contrato pelo cliente, por LINK assinado (sem login).
   * É o destino do botão dos e-mails de reserva e de recibo.
   *
   * ⚠️ O link pode ser encaminhado, então aqui só entra o que o cliente precisa
   * ver: nome, CPF OFUSCADO, período, itens, valor e status. Telefone, e-mail,
   * endereço e documento completo ficam de fora de propósito.
   */
  contractByToken: publicProcedure
    // O token é `<id>.<hmac sha256 em hex>`: 200 sobra com folga.
    .input(z.object({ token: z.string().min(3).max(200) }))
    .query(async ({ input }) => {
      const contractId = verifyContractToken(input.token);
      if (!contractId) throw new TRPCError({ code: "NOT_FOUND", message: "Link inválido ou expirado." });
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      const [contract] = await db.select().from(contracts).where(eq(contracts.id, contractId));
      if (!contract || contract.deletedAt) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Contrato não encontrado." });
      }

      // ⚠️ Decisão do Matheus (2026-07-29): a página mostra os dados do
      // locatário como no sistema antigo (documento, CPF, e-mail, telefone).
      // O risco está registrado: o link pode ser encaminhado e quem tiver o
      // link vê esses dados. Para voltar a ofuscar, é só mascarar aqui — nada
      // além deste bloco depende do valor cru.
      const [client] = contract.clientId
        ? await db.select({
            name: clientsTable.name, cpf: clientsTable.cpf, rg: clientsTable.rg,
            passaporte: clientsTable.numeroPassaporte,
            email: clientsTable.email, phone: clientsTable.phone,
            idioma: clientsTable.idioma,
          })
            .from(clientsTable).where(eq(clientsTable.id, contract.clientId))
        : [null];

      const rentalRows = await db.select()
        .from(rentalsTable)
        .where(and(eq(rentalsTable.contractId, contractId), isNull(rentalsTable.deletedAt)));

      const { bikes: bikesT, bikeSizes: bkSizesT, rentalBikeUnits: rbuT, bikeUnits: buT,
              contractAccessories: caT, accessories: accT } = await import("../drizzle/schema");
      const itens = await Promise.all(rentalRows.map(async (r) => {
        const [bike] = r.bikeId
          ? await db.select({ model: bikesT.model, brand: bikesT.brand, category: bikesT.category, color: bikesT.color })
              .from(bikesT).where(eq(bikesT.id, r.bikeId))
          : [null];
        let tamanho: string | null = null;
        if (r.bikeSizeId) {
          const [sz] = await db.select({ tamanho: bkSizesT.tamanho }).from(bkSizesT).where(eq(bkSizesT.id, r.bikeSizeId));
          tamanho = sz?.tamanho ?? null;
        }
        const unidades = await db.select({ numero: buT.numeroSistema })
          .from(rbuT).innerJoin(buT, eq(buT.id, rbuT.bikeUnitId))
          .where(eq(rbuT.rentalId, r.id));
        return {
          modelo: [bike?.brand, bike?.model].filter(Boolean).join(" ") || "Bicicleta",
          categoria: bike?.category ?? null,
          cor: bike?.color ?? null,
          tamanho,
          numerosSistema: unidades.map((u) => u.numero).filter(Boolean),
          quantidade: r.quantity ?? 1,
          inicio: r.startDate,
          fim: r.endDate,
          horaInicio: r.startTime ?? null,
          horaFim: r.endTime ?? null,
          diaria: r.dailyRate,
          desconto: r.discountPercent,
          total: r.totalAmount,
          status: r.status,
        };
      }));

      // Na ordem do número do nome, como na tela do contrato (2026-11-17).
      const acessorios = ordenarPeloNome(
        await db
          .select({ nome: accT.name, qty: caT.qty })
          .from(caT).leftJoin(accT, eq(caT.accessoryId, accT.id))
          .where(eq(caT.contractId, contractId))
          .orderBy(caT.id),
        (a) => a.nome,
      );

      // Período do contrato = menor início e maior fim entre os aluguéis.
      const inicios = itens.map((i) => i.inicio).filter(Boolean).sort() as string[];
      const fins = itens.map((i) => i.fim).filter(Boolean).sort() as string[];

      // ⚠️ "Falar com a loja" é ATENDIMENTO HUMANO, não o funil de reserva.
      // `whatsapp_reservas` é o número do CHATBOT (pedido da dona, 2026-08-04:
      // quem já tem contrato e uma dúvida real não pode cair no bot). A cadeia
      // preserva o comportamento antigo enquanto o campo novo estiver vazio.
      const waRaw = (await getSetting("whatsapp_loja"))
        || (await getSetting("whatsapp_reservas"))
        || (await getSetting("whatsapp_number"))
        || "";
      const waDigits = waRaw.replace(/\D/g, "");
      const empresa = {
        nome: (await getSetting("company_name")) ?? "",
        cnpj: (await getSetting("company_cnpj")) ?? "",
        endereco: (await getSetting("company_address")) ?? "",
        cidade: (await getSetting("company_city")) ?? "",
        telefone: (await getSetting("company_phone")) ?? "",
        email: (await getSetting("company_email")) ?? "",
        logoUrl: (await getSetting("company_logo_url")) ?? null,
        // WhatsApp da loja: o turista abre isto no celular, no meio da viagem.
        // Falar com a loja tem que ser um toque (mesmo número do /reservar).
        whatsapp: waDigits.length >= 10 ? waDigits : "",
      };

      // Cláusulas nos 3 idiomas: a MESMA cadeia do PDF (setting por idioma →
      // setting legado só em pt → default embutido). O cliente tem que poder ler
      // os termos antes de confirmar (pedido da Cassiana: teve gente que
      // cancelou por não aceitar), então esta seção nunca pode sair vazia.
      const { DEFAULT_OBJETO, DEFAULT_TERMOS } = await import("./contract-defaults");
      const objetoLegacy = (await getSetting("company_object")) ?? "";
      const termosLegacy = (await getSetting("company_terms")) ?? "";
      const clausulas: Record<string, { objeto: string; termos: string }> = {};
      for (const lang of ["pt", "en", "es"] as const) {
        const objetoLang = (await getSetting(`company_object_${lang}`)) ?? "";
        const termosLang = (await getSetting(`company_terms_${lang}`)) ?? "";
        clausulas[lang] = {
          objeto: objetoLang.trim() || (lang === "pt" && objetoLegacy.trim() ? objetoLegacy : DEFAULT_OBJETO[lang]),
          termos: termosLang.trim() || (lang === "pt" && termosLegacy.trim() ? termosLegacy : DEFAULT_TERMOS[lang]),
        };
      }

      const soDigitos = (client?.cpf ?? "").replace(/\D/g, "");
      return {
        contractId,
        status: contract.status,
        criadoEm: contract.criadoEm,
        valorTotal: contract.valorTotal,
        cliente: {
          nome: client?.name ?? "",
          cpf: soDigitos.length === 11
            ? `${soDigitos.slice(0, 3)}.${soDigitos.slice(3, 6)}.${soDigitos.slice(6, 9)}-${soDigitos.slice(9)}`
            : (client?.cpf ?? null),
          documento: client?.rg || client?.passaporte || null,
          email: client?.email ?? null,
          telefone: client?.phone ?? null,
        },
        periodo: {
          inicio: inicios[0] ?? null,
          fim: fins[fins.length - 1] ?? null,
          // Hora do primeiro/último item, casando com as datas do span.
          horaInicio: itens.find((i: any) => i.inicio === inicios[0])?.horaInicio ?? null,
          horaFim: itens.find((i: any) => i.fim === fins[fins.length - 1])?.horaFim ?? null,
        },
        itens,
        acessorios,
        empresa,
        clausulas,
        pdfUrl: contract.pdfUrl ?? null,
        // A página abre no idioma do cliente (2026-10-15); o seletor continua.
        idioma: normalizarIdioma(client?.idioma),
      };
    }),

  // Get bike sizes with real-time availability
  bikeSizes: publicProcedure
    .input(z.object({ bikeId: z.number() }))
    .query(async ({ input }) => {
      const db = await (await import("./db")).getDb();
      if (!db) return [];
      const { bikeSizes: bs, rentals: rt } = await import("../drizzle/schema");
      const { eq, inArray, isNull: isNullOp, and: andOp } = await import("drizzle-orm");
      // Get all sizes for this bike
      const allSizes = await db.select().from(bs).where(eq(bs.bikeId, input.bikeId));
      // Derivar disponibilidade pelo modelo de fonte única de verdade —
      // UMA chamada batch (4 queries no total, antes eram 4 POR tamanho)
      const { getSizeBreakdowns } = await import("./db");
      const bdMap = await getSizeBreakdowns(allSizes.map((s) => s.id));
      return allSizes.map((size) => ({
        id: size.id,
        bikeId: size.bikeId,
        tamanho: size.tamanho,
        quantidadeTotal: size.quantidadeTotal,
        quantidadeDisponivel: bdMap.get(size.id)?.disponivel ?? 0,
      }));
    }),
  // Get discount rules for a bike
  bikeDiscountRules: publicProcedure
    .input(z.object({ bikeId: z.number() }))
    .query(({ input }) => getBikeDiscountRules(input.bikeId)),


  // Get available accessories (with real-time availability)
  availableAccessories: publicProcedure.query(async () => {
    const all = await getAccessories({ status: "available" });
    const db = await (await import("./db")).getDb();
    if (!db) return all.map((a) => ({ id: a.id, name: a.name, category: a.category, dailyRate: a.dailyRate, quantity: a.quantity, quantidadeTotal: a.quantidadeTotal ?? a.quantity, quantidadeDisponivel: a.quantidadeTotal ?? a.quantity }));
    const { rentalAccessories: ra, rentals: rt } = await import("../drizzle/schema");
    const { eq, inArray, and: andOp } = await import("drizzle-orm");
    const ids = all.map((i) => i.id);
    const activeUsage = ids.length > 0 ? await db
      .select({ accessoryId: ra.accessoryId, qty: ra.quantity })
      .from(ra)
      .innerJoin(rt, eq(ra.rentalId, rt.id))
      .where(andOp(inArray(ra.accessoryId, ids), inArray(rt.status, ["active", "overdue"]))) : [];
    const usageMap: Record<number, number> = {};
    for (const row of activeUsage) { usageMap[row.accessoryId] = (usageMap[row.accessoryId] ?? 0) + (row.qty ?? 1); }
    return all.map((a) => ({
      id: a.id,
      name: a.name,
      category: a.category,
      dailyRate: a.dailyRate,
      quantity: a.quantity,
      quantidadeTotal: a.quantidadeTotal ?? a.quantity,
      quantidadeDisponivel: Math.max(0, (a.quantidadeTotal ?? a.quantity) - (usageMap[a.id] ?? 0)),
      obrigatorio: (a as any).obrigatorio ?? false,
    }));
  }),

  // Get available accessories grouped by category (for public form)
  availableAccessoriesByCategory: publicProcedure.query(async () => {
    const all = await getAccessories({ status: "available" });
    const db = await (await import("./db")).getDb();
    const availMap: Record<number, number> = {};
    if (db) {
      const { rentalAccessories: ra, rentals: rt } = await import("../drizzle/schema");
      const { eq, inArray, and: andOp } = await import("drizzle-orm");
      const ids = all.map((i) => i.id);
      if (ids.length > 0) {
        const activeUsage = await db
          .select({ accessoryId: ra.accessoryId, qty: ra.quantity })
          .from(ra)
          .innerJoin(rt, eq(ra.rentalId, rt.id))
          .where(andOp(inArray(ra.accessoryId, ids), inArray(rt.status, ["pending", "active", "overdue"])));
        for (const row of activeUsage) { availMap[row.accessoryId] = (availMap[row.accessoryId] ?? 0) + (row.qty ?? 1); }
      }
    }
    const items = all.map((a) => ({
      id: a.id,
      name: a.name,
      category: a.category ?? "Outros",
      dailyRate: a.dailyRate,
      quantidadeTotal: a.quantidadeTotal ?? a.quantity,
      quantidadeDisponivel: Math.max(0, (a.quantidadeTotal ?? a.quantity) - (availMap[a.id] ?? 0)),
      obrigatorio: (a as any).obrigatorio ?? false,
    }));
    const grouped: Record<string, typeof items> = {};
    for (const item of items) {
      const cat = item.category ?? "Outros";
      if (!grouped[cat]) grouped[cat] = [];
      grouped[cat].push(item);
    }
    return Object.entries(grouped).map(([category, accessories]) => ({ category, accessories }));
  }),

  // ─── Número de WhatsApp para reservas (público) ───────────────────────────────────────────────────────────────────────────
  getCompanyLogo: publicProcedure.query(async () => {
    const url = await getSetting("company_logo_url");
    return { url: url || null };
  }),

  getReservationWhatsApp: publicProcedure.query(async () => {
    const raw = await getSetting("whatsapp_reservas");
    const digits = (raw || "").replace(/\D/g, "");
    return { number: digits.length >= 10 ? digits : null };
  }),

  /**
   * Endereço do site da loja, para o `/reservar` ter saída.
   *
   * Sem isto a tela de sucesso era um beco sem saída: ela manda "escolha a
   * bicicleta desejada" e não dava como voltar (achado da dona, 2026-08-04).
   * Configurável para não exigir deploy quando o site mudar de endereço.
   */
  getSiteUrl: publicProcedure.query(async () => {
    const raw = (await getSetting("site_url")) || "";
    const url = raw.trim();
    return { url: /^https?:\/\//i.test(url) ? url : SITE_PADRAO };
  }),




  // ─── Pré-cadastro: cria apenas o cliente como Lead (sem reserva) ─────────────
  submitPreRegistration: publicProcedure
    .input(z.object({
      // ⚠️ Todo campo de texto tem `.max()` (2026-08-07). Endpoint PÚBLICO: sem
      // teto, o corpo de 50MB que o Express aceita chegava inteiro até aqui e
      // só morria no INSERT, com erro de banco em vez de validação. Os limites
      // espelham o `varchar` da tabela `clients`, para não recusar dado válido.
      // Identificação
      name: z.string().min(2).max(255),
      cpf: z.string().max(14).optional(),
      rg: z.string().max(20).optional(),
      passport: z.string().max(50).optional(),
      docOrigin: z.string().max(50).optional(),
      birthDate: z.string().max(10).optional(),
      gender: z.string().max(20).optional(),
      height: z.string().min(1, "Altura obrigatória").max(10),
      weight: z.string().min(1, "Peso obrigatório").max(10),
      pedalFreq: z.string().max(50).optional(),
      howFound: z.string().max(100).optional(),
      // Contato
      phone: z.string().max(20).optional(),
      email: z.string().email("E-mail inválido").max(320),
      instagram: z.string().max(100).optional(),
      accommodation: z.string().max(255).optional(),
      // Endereço
      zipCode: z.string().max(10).optional(),
      street: z.string().max(255).optional(),
      number: z.string().max(20).optional(),
      complement: z.string().max(100).optional(),
      neighborhood: z.string().max(100).optional(),
      city: z.string().max(100).optional(),
      state: z.string().max(50).optional(),
      country: z.string().max(50).optional(),
      // LGPD
      lgpdConsent: z.boolean().optional(),
      // Idioma em que o cliente preencheu o formulário (2026-10-15). É ele que
      // decide a língua dos e-mails, não a nacionalidade marcada: o caso real
      // marcou "brasileiro" e preencheu tudo em inglês.
      idioma: z.enum(IDIOMAS).optional(),
      // Nacionalidade escolhida no formulário (2026-10-20). Até aqui não vinha,
      // e todo cadastro do link ficava sem ela. Sem o campo (aba antiga), ela
      // sai dos documentos em `documentosDoReservar`.
      nacionalidade: z.enum(["brasileiro", "estrangeiro"]).optional(),
    }))
    .mutation(async ({ input }) => {
      const docs = documentosDoReservar(input);
      // Mesma regra do cadastro manual: brasileiro com CPF válido, estrangeiro
      // com passaporte. O formulário já exige; aqui é a garantia do servidor.
      validarDocumentoCliente({
        nacionalidade: docs.nacionalidade,
        cpf: docs.cpf,
        numeroPassaporte: docs.numeroPassaporte,
      });

      // Validate CPF for Brazilians
      if (input.cpf && input.cpf.replace(/\D/g, "").length > 0) {
        if (!validarCPF(input.cpf)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "CPF inválido." });
        }
      }
      if (input.rg && input.rg.replace(/[.\-\s]/g, "").length > 0) {
        if (!validarRG(input.rg)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: MSG_RG_INVALIDO });
        }
      }

      // Cadastro repetido (pedido da dona, 2026-08-04). ⚠️ Endpoint PÚBLICO: a
      // mensagem não pode confirmar de quem é o cadastro nem devolver dado de
      // terceiro — quem digita o CPF de outra pessoa não descobre nada além de
      // "já existe". Quem é de verdade reconhece a própria situação.
      {
        const dup = await encontrarClienteDuplicado({
          cpf: docs.cpf, email: input.email, passaporte: docs.numeroPassaporte,
        });
        if (dup) {
          throw new TRPCError({
            code: "CONFLICT",
            message: dup.campo === "email"
              ? "Já existe um cadastro com este e-mail. Chame a loja no WhatsApp para continuar a sua reserva."
              : "Já existe um cadastro com este documento. Chame a loja no WhatsApp para continuar a sua reserva.",
          });
        }
      }

      // Create client with status 'lead'
      const clientId = await createClient({
        name: input.name,
        // ⚠️ Passaporte no lugar dele, nunca mais na coluna `rg` (2026-10-20).
        nacionalidade: docs.nacionalidade,
        paisNacionalidade: paisDaNacionalidade(input.docOrigin),
        cpf: docs.cpf,
        rg: docs.rg,
        numeroPassaporte: docs.numeroPassaporte,
        tipoDocumento: docs.tipoDocumento,
        birthDate: sanitize(input.birthDate) as string | null,
        gender: sanitize(input.gender) as string | null,
        height: sanitize(input.height) as string | null,
        weight: sanitize(input.weight) as string | null,
        phone: sanitize(input.phone) as string | null,
        email: sanitize(input.email) as string | null,
        instagram: sanitize(input.instagram) as string | null,
        accommodation: sanitize(input.accommodation) as string | null,
        zipCode: sanitize(input.zipCode) as string | null,
        street: sanitize(input.street) as string | null,
        number: sanitize(input.number) as string | null,
        complement: sanitize(input.complement) as string | null,
        neighborhood: sanitize(input.neighborhood) as string | null,
        city: sanitize(input.city) as string | null,
        state: sanitize(input.state) as string | null,
        country: sanitize(input.country) as string | null || "Brasil",
        pedalFrequency: sanitize(input.pedalFreq) as string | null,
        origin: sanitize(input.howFound) as string | null,
        source: "site",
        status: "lead",
        idioma: input.idioma ?? "pt",
      } as any);

      // Notificar o dono por e-mail (Resend) — não-fatal por construção
      await sendNewLeadEmail({
        clientId,
        name: input.name,
        phone: input.phone,
        email: input.email,
        city: input.city,
        source: "site",
      });
      // Boas-vindas pro CLIENTE (pedido do Matheus, 2026-07-30). Não confirma
      // reserva: quem fecha o aluguel é a Cassiana no WhatsApp.
      await sendWelcomeEmail({ nome: input.name, email: input.email, origem: "reservar", idioma: input.idioma });

      // Escopo `pre`: uso único POR LADO (o cliente anexa frente e verso).
      return { clientId, success: true, uploadToken: signUploadToken(clientId, "pre") };
    }),

  // ─── Upload document photo (base64) ────────────────────────────────────────
  uploadDocument: publicProcedure
    .input(z.object({
      token: z.string().max(200),
      side: z.enum(["front", "back"]),
      base64: z.string().max(14_000_000),
      mimeType: z.string().max(100).default("image/jpeg"),
    }))
    .mutation(async ({ input }) => {
      // SEC-1: verify HMAC token — never trust clientId from input
      const sessao = verifyUploadToken(input.token);
      if (!sessao) throw new TRPCError({ code: "UNAUTHORIZED",
        message: "Sessão de envio expirada. Refaça o pré-cadastro." });
      const { clientId, escopo } = sessao;

      // USO ÚNICO por lado, só no token público (2026-08-07). Um lado que já
      // tem arquivo não aceita segunda gravação: o token do pré-cadastro vale
      // para o cliente anexar frente e verso UMA vez, e nada além disso.
      // ⚠️ Lado que ficou VAZIO (upload falhou, e a falha é não-fatal por
      // design) continua aceitando, senão a retentativa legítima quebraria.
      // O escopo `admin` não passa por aqui: a loja precisa poder regravar.
      if (escopo === "pre") {
        const existente = await getClientById(clientId);
        const jaEnviado = input.side === "front" ? existente?.docFrontUrl : existente?.docBackUrl;
        if (jaEnviado) {
          throw new TRPCError({ code: "FORBIDDEN",
            message: "Este documento já foi enviado. Se precisar trocar, fale com a loja." });
        }
      }

      const mime = input.mimeType || "image/jpeg";
      const isImage = mime.startsWith("image/");
      const isPdf = mime === "application/pdf";
      if (!isImage && !isPdf) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Tipo de arquivo não permitido. Envie uma imagem ou PDF." });
      }
      const { storagePut } = await import("./storage");
      const base64Data = input.base64.replace(/^data:[^;]+;base64,/, "");
      const buffer = Buffer.from(base64Data, "base64");
      // SEC-1: validate real decoded size
      if (buffer.byteLength > 10 * 1024 * 1024) throw new TRPCError({ code: "BAD_REQUEST",
        message: "Arquivo muito grande. Envie até 10MB." });
      const ext = isPdf ? "pdf" : (mime.split("/")[1] || "jpg");
      const key = `clients/${clientId}/doc-${input.side}-${Date.now()}.${ext}`;
      const { url } = await storagePut(key, buffer, mime);
      const field = input.side === "front" ? "docFrontUrl" : "docBackUrl";
      await updateClient(clientId, { [field]: url } as any);
      return { url };
    }),
});

// ─── Dashboard router ────────────────────────────────────────────────────────
const dashboardRouter = router({
  summary: adminAuthProcedure
    .input(z.object({
      startDate: z.string().optional(),
      endDate: z.string().optional(),
    }).optional())
    .query(async ({ input }) => {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    const fmt = (d: Date) => d.toISOString().split("T")[0];
    const periodStart = input?.startDate ?? fmt(startOfMonth);
    const periodEnd = input?.endDate ?? fmt(endOfMonth);
    const [clientStats, bikeStats, rentalStats, financialReport] = await Promise.all([
      getClientStats(),
      getBikeStats(),
      getRentalStats(),
      getFinancialReport(periodStart, periodEnd),
    ]);
    const receitaAlugueis = parseFloat(financialReport.rentalRevenue ?? "0");
    const receitasExtras = parseFloat(financialReport.extraRevenue ?? "0");
    const despesas = parseFloat(financialReport.totalExpenses ?? "0");
    const lucroLiquido = receitaAlugueis + receitasExtras - despesas;
    return {
      clientStats,
      bikeStats,
      rentalStats,
      financial: {
        receitaAlugueis,
        receitasExtras,
        despesas,
        lucroLiquido,
      },
    };
  }),

  weeklyRevenue: adminAuthProcedure
    .input(z.object({
      startDate: z.string().optional(),
      endDate: z.string().optional(),
    }).optional())
    .query(async ({ input }) => {
    const db = await getDb();
    if (!db) return [];
    const { expenses: expensesSchema } = await import("../drizzle/schema");
    const { gte: gteOp, lte: lteOp } = await import("drizzle-orm");

    // Calcular range completo das 8 semanas (7 semanas atrás + semana atual)
    const now = new Date();
    // Semana mais antiga: começa 7*7 = 49 dias atrás (segunda da semana mais antiga)
    const rangeStart = new Date(now);
    rangeStart.setDate(now.getDate() - 7 * 7);
    rangeStart.setHours(0, 0, 0, 0);
    const rangeEnd = new Date(now);
    rangeEnd.setHours(23, 59, 59, 999);
    const rangeStartStr = rangeStart.toISOString().split("T")[0];
    const rangeEndStr = rangeEnd.toISOString().split("T")[0];

    // 2 queries para o range completo. ⚠️ As receitas saem do livro-caixa
    // (`getWeeklyRevenueRows`), na MESMA régua dos cards: antes o aluguel vinha
    // de `rentals.returnedAt` e as extras da tabela inteira, então o pagamento
    // de um contrato aparecia DUAS vezes no gráfico.
    const [receitaRows, expenseRows] = await Promise.all([
      getWeeklyRevenueRows(rangeStartStr, rangeEndStr),
      db.select({ date: expensesSchema.date, total: expensesSchema.amount })
        .from(expensesSchema)
        .where(and(gteOp(expensesSchema.date, rangeStartStr), lteOp(expensesSchema.date, rangeEndStr))),
    ]);

    // Agrupar em JavaScript nas 8 semanas (mesmo formato de retorno)
    const weeks: { week: string; receitaAlugueis: number; receitasExtras: number; despesas: number }[] = [];
    for (let i = 7; i >= 0; i--) {
      const end = new Date(now);
      end.setDate(now.getDate() - i * 7);
      end.setHours(23, 59, 59, 999);
      const start = new Date(end);
      start.setDate(end.getDate() - 6);
      start.setHours(0, 0, 0, 0);
      const startStr = start.toISOString().split("T")[0];
      const endStr = end.toISOString().split("T")[0];

      const naSemana = receitaRows.filter((r: any) => r.date >= startStr && r.date <= endStr);

      const receitaAlugueis = naSemana
        .filter((r: any) => r.deContrato)
        .reduce((a: number, r: any) => a + parseFloat(r.amount ?? "0"), 0);

      const receitasExtras = naSemana
        .filter((r: any) => !r.deContrato)
        .reduce((a: number, r: any) => a + parseFloat(r.amount ?? "0"), 0);

      const despesas = expenseRows
        .filter(r => r.date >= startStr && r.date <= endStr)
        .reduce((a, r) => a + parseFloat(r.total ?? "0"), 0);

      const label = start.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
      weeks.push({
        week: label,
        receitaAlugueis: Math.round(receitaAlugueis * 100) / 100,
        receitasExtras: Math.round(receitasExtras * 100) / 100,
        despesas: Math.round(despesas * 100) / 100,
      });
    }
    return weeks;
  }),

  revenueByBike: adminAuthProcedure
    .input(z.object({
      startDate: z.string().optional(),
      endDate: z.string().optional(),
    }).optional())
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const { rentals: rentalsSchema, bikes: bikesSchema } = await import("../drizzle/schema");
      const { eq: eqOp, gte: gteOp, lte: lteOp, isNotNull: isNotNullOp, sql: sqlOp } = await import("drizzle-orm");
      const now = new Date();
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      const fmt = (d: Date) => d.toISOString().split("T")[0];
      const periodStart = input?.startDate ?? fmt(startOfMonth);
      const periodEnd = input?.endDate ?? fmt(endOfMonth);
      // Join rentals with bikes, filter paid rentals within period, group by bike model
      const rows = await db
        .select({
          modelo: bikesSchema.model,
          receita: sqlOp<string>`SUM(CAST(${rentalsSchema.totalAmount} AS DECIMAL(10,2)))`,
        })
        .from(rentalsSchema)
        .innerJoin(bikesSchema, eqOp(rentalsSchema.bikeId, bikesSchema.id))
        .where(
          and(
            eqOp(rentalsSchema.paymentStatus, "paid"),
            isNotNullOp(rentalsSchema.totalAmount),
            gteOp(rentalsSchema.startDate, periodStart),
            lteOp(rentalsSchema.startDate, periodEnd),
          )
        )
        .groupBy(bikesSchema.model)
        .orderBy(sqlOp`SUM(CAST(${rentalsSchema.totalAmount} AS DECIMAL(10,2))) DESC`);
      return rows.map((r) => ({
        modelo: r.modelo,
        receita: Math.round(parseFloat(r.receita ?? "0") * 100) / 100,
      }));
    }),

  // Painel de devoluções: aluguéis em atraso + os que vencem hoje (fuso SP).
  // Lógica em getReturnsDue (server/overdue.ts) — fonte única, compartilhada
  // com o digest matinal.
  returns: adminAuthProcedure.query(async () => {
    const db = await getDb();
    if (!db) return { overdue: [], dueToday: [] };
    return getReturnsDue(db);
  }),

  // Busca global Ctrl+K (Q1): clientes, bikes e contratos, 5 por grupo.
  search: adminAuthProcedure
    .input(z.object({ q: z.string().max(100) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return { clients: [], bikes: [], contracts: [] };
      return globalSearch(db, input.q);
    }),

  // Agenda de Operações (F1): entregas + devoluções do intervalo [from, to].
  // Lógica em server/agenda.ts; atrasadas vêm à parte (UI fixa no hoje).
  agenda: adminAuthProcedure
    .input(z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return { deliveries: [], returns: [], overdue: [] };
      return getAgenda(db, input.from, input.to);
    }),

  // Ação rápida do painel de devoluções: marcar 1 aluguel como devolvido.
  // Devolução "sem drama" (condição ok) — bike danificada continua indo pelo
  // fluxo detalhado de encerramento do contrato. Espelha o contract-close:
  // returned + recalcula o status do contrato pai.
  markReturned: adminAuthProcedure
    .input(z.object({
      rentalId: z.number(),
      // F10 — devolveu antes do combinado: recalcula o valor pelos dias usados.
      recalculate: z.boolean().optional(),
      returnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const rental = await getRentalById(input.rentalId);
      if (!rental) throw new TRPCError({ code: "NOT_FOUND", message: "Aluguel não encontrado." });
      if ((rental as any).returnedAt || (rental as any).status === "returned") {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Este aluguel já foi devolvido." });
      }
      // Recalcular ANTES de marcar devolvido (o preview ignora devolvidos).
      let recalc: EarlyReturnPreview | null = null;
      if (input.recalculate) {
        const dbR = await getDb();
        if (dbR) {
          recalc = await recalcEarlyReturn(
            dbR, input.rentalId, input.returnDate ?? todaySaoPaulo(),
            (ctx as any).adminUser?.id ?? null,
          );
        }
      }
      await updateRental(input.rentalId, {
        status: "returned",
        returnedAt: new Date(),
        returnCondition: "ok",
      } as any);
      // ⚠️ NÃO apagar o vínculo com a unidade física aqui (corrigido 2026-09-14).
      // Esta era a ÚNICA devolução que chamava `releaseBikeUnits`: o "Devolver"
      // do contrato e o "Encerrar" nunca apagaram. Liberar não precisa de nada —
      // toda leitura de ocupação filtra `status IN ('pending','active','overdue')`,
      // então aluguel `returned` já sai do overlap. O que o delete fazia de fato
      // era destruir o HISTÓRICO: a bike devolvida pela Agenda perdia o nº da
      // unidade no detalhe do contrato, no PDF regerado, no recibo e na página do
      // cliente. Apareceu quando a Cassiana pediu o nº da bike no contrato.
      const db = await getDb();
      if ((rental as any).contractId) await recalcContractStatus((rental as any).contractId);
      // Valor mudou ⇒ o PDF guardado está desatualizado. Regera com o valor novo.
      if (db && recalc?.contractId) {
        await regenerateContractPdf(db, recalc.contractId, "markReturned");
      }
      await createAuditLog({
        adminId: (ctx as any).adminUser?.id ?? null,
        acao: "devolucao_rapida",
        tabela: "rentals",
        registroId: input.rentalId,
      });
      return { success: true, recalculated: recalc };
    }),
});

// ─── Audit Logs router ────────────────────────────────────────────────────────
const auditLogsRouter = router({
  list: adminOnlyProcedure
    .input(z.object({
      page: z.number().min(1).default(1),
      limit: z.number().min(1).max(100).default(20),
      acao: z.string().optional(),
      tabela: z.string().optional(),
      dataInicio: z.string().optional(),
      dataFim: z.string().optional(),
    }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return { data: [], total: 0, totalPages: 0 };
      const { auditLogs: auditLogsTable } = await import("../drizzle/schema");
      const { and: andOp, eq: eqOp, gte: gteOp, lte: lteOp, desc: descOp } = await import("drizzle-orm");
      const conditions: any[] = [];
      if (input.acao) conditions.push(eqOp(auditLogsTable.acao, input.acao));
      if (input.tabela) conditions.push(eqOp(auditLogsTable.tabela, input.tabela));
      if (input.dataInicio) conditions.push(gteOp(auditLogsTable.criadoEm, new Date(input.dataInicio)));
      if (input.dataFim) {
        const end = new Date(input.dataFim);
        end.setHours(23, 59, 59, 999);
        conditions.push(lteOp(auditLogsTable.criadoEm, end));
      }
      const where = conditions.length > 0 ? andOp(...conditions) : undefined;
      const offset = (input.page - 1) * input.limit;
      const { sql: sqlOp } = await import("drizzle-orm");
      const { adminUsers: adminUsersTable } = await import("../drizzle/schema");
      const [data, countResult] = await Promise.all([
        // Q12: o nome do admin vem junto — "Admin ID: 1" não diz quem fez.
        db.select({
          id: auditLogsTable.id,
          acao: auditLogsTable.acao,
          tabela: auditLogsTable.tabela,
          registroId: auditLogsTable.registroId,
          dadosAntes: auditLogsTable.dadosAntes,
          dadosDepois: auditLogsTable.dadosDepois,
          ip: auditLogsTable.ip,
          criadoEm: auditLogsTable.criadoEm,
          adminId: auditLogsTable.adminId,
          adminNome: adminUsersTable.name,
        })
          .from(auditLogsTable)
          .leftJoin(adminUsersTable, eqOp(auditLogsTable.adminId, adminUsersTable.id))
          .where(where)
          .orderBy(descOp(auditLogsTable.criadoEm))
          .limit(input.limit)
          .offset(offset),
        db.select({ count: sqlOp<number>`count(*)` }).from(auditLogsTable).where(where),
      ]);
      const total = Number(countResult[0]?.count ?? 0);
      return { data, total, totalPages: Math.ceil(total / input.limit) };
    }),

  /**
   * Ações que EXISTEM no banco, para o filtro da tela.
   *
   * A lista era fixa no cliente com 8 ações e o sistema já grava 20 — filtrar
   * por uma ação que não estava na lista era impossível, e as da lista podiam
   * nem existir.
   */
  acoes: adminOnlyProcedure.query(async () => {
    const db = await getDb();
    if (!db) return [] as string[];
    const { auditLogs: auditLogsTable } = await import("../drizzle/schema");
    const rows = await db
      .selectDistinct({ acao: auditLogsTable.acao })
      .from(auditLogsTable)
      .orderBy(auditLogsTable.acao);
    return rows.map((r: any) => r.acao as string);
  }),
});

// ─── Updates router (changelog: cada entrega vira um post pra dona ver) ─────
/**
 * ⚠️ **Régua mudou em 2026-08-17 (2ª volta, pedido do Matheus).** Antes, admin
 * publicava pela própria tela `/atualizacoes`. Agora:
 *
 * | Quem | Pode |
 * |---|---|
 * | Qualquer pessoa logada (admin ou operador) | **só LER** |
 * | Publicador (login separado, `/publicar-atualizacoes`) | publicar, editar, apagar |
 *
 * Ou seja: **nem o admin publica pelo sistema.** O feed é comunicado do
 * desenvolvedor para a loja, e a tela que a Cassiana abre é de leitura pura —
 * sem botão, sem lápis, sem lixeira. Quem escreve entra por uma página
 * separada, com credencial que não é usuário do sistema.
 */
const updatesRouter = router({
  /**
   * Feed. Aceita DUAS credenciais: quem está logado no sistema (a loja, que
   * lê) e o publicador (que precisa ver o que já publicou para editar).
   *
   * ⚠️ Não dá para ser `adminAuthProcedure` puro: o publicador não é usuário do
   * sistema, e a página de publicação ficaria com a lista vazia — foi
   * exatamente o que aconteceu na primeira conferência visual.
   */
  list: publicProcedure
    .input(
      z
        .object({
          limit: z.number().min(1).max(200).default(50),
          offset: z.number().min(0).default(0),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      if (ehPublicador(ctx.req as any)) return listarAtualizacoes(input);

      // Sem cookie de publicador: exige sessão do sistema, como antes. Repete a
      // leitura do `adminAuthProcedure` porque uma procedure só pode ter uma
      // cadeia de middleware, e aqui os dois caminhos são alternativos.
      const token = ctx.req.cookies?.[ADMIN_COOKIE];
      if (token) {
        try {
          const decoded = jwt.verify(token, JWT_SECRET) as { userId: number };
          const user = await getAdminUserById(decoded.userId);
          if (user && user.active) return listarAtualizacoes(input);
        } catch {}
      }
      if (ctx.user && ctx.user.role === "admin") return listarAtualizacoes(input);

      throw new TRPCError({ code: "UNAUTHORIZED", message: "Faça login para acessar o sistema." });
    }),

  create: publicadorProcedure
    .input(
      z.object({
        titulo: z.string().trim().min(1).max(200),
        descricao: z.string().trim().min(1).max(5000),
        categoria: z.enum(["novidade", "melhoria", "correcao"]).default("melhoria"),
      }),
    )
    .mutation(async ({ input }) => {
      // Sem autor: o publicador não é linha de `admin_users`, então não há id
      // para gravar. O feed mostra a data, que é o que importa para ela.
      const id = await criarAtualizacao({ ...input, autorId: null });
      return { id };
    }),

  update: publicadorProcedure
    .input(
      z.object({
        id: z.number(),
        titulo: z.string().trim().min(1).max(200),
        descricao: z.string().trim().min(1).max(5000),
        categoria: z.enum(["novidade", "melhoria", "correcao"]),
      }),
    )
    .mutation(async ({ input }) => {
      const { id, ...data } = input;
      await editarAtualizacao(id, data);
      return { success: true };
    }),

  delete: publicadorProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await apagarAtualizacao(input.id);
      return { success: true };
    }),

  // Badge "tem novidade" no menu — leitura é por usuário logado, não por papel.
  naoLidas: adminAuthProcedure.query(async ({ ctx }) => {
    const count = await contarAtualizacoesNaoLidas((ctx as any).adminUser?.id || null);
    return { count };
  }),

  marcarLidas: adminAuthProcedure.mutation(async ({ ctx }) => {
    await marcarAtualizacoesLidas((ctx as any).adminUser?.id || null);
    return { success: true };
  }),

  // ─── Sessão do publicador (a página escondida) ────────────────────────────

  /** A página usa para saber se mostra o formulário ou a tela de login. */
  souPublicador: publicProcedure.query(({ ctx }) => ({
    autenticado: ehPublicador(ctx.req as any),
    configurado: publicadorConfigurado(),
  })),

  loginPublicador: publicProcedure
    // `.max()` porque é rota pública, mesma regra do `auth.login`.
    .input(
      z.object({
        usuario: z.string().trim().min(1).max(200),
        senha: z.string().min(1).max(200),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      // Falha FECHADA: sem as variáveis no ambiente, ninguém entra.
      if (!publicadorConfigurado()) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "A publicação ainda não foi configurada neste servidor. " +
            "Defina PUBLICADOR_USUARIO e PUBLICADOR_SENHA_HASH.",
        });
      }

      // ⚠️ Compara a senha SEMPRE, mesmo com usuário errado: retornar antes do
      // bcrypt entrega, pelo tempo de resposta, qual usuário existe. Mesmo
      // buraco apontado no `auth.login` (M4 da auditoria) — aqui já nasce sem.
      const usuarioConfere = input.usuario === ENV.publicadorUsuario;
      const senhaConfere = await bcrypt.compare(input.senha, ENV.publicadorSenhaHash);

      if (!usuarioConfere || !senhaConfere) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Usuário ou senha incorretos." });
      }

      const token = jwt.sign(
        { kind: "publicador", usuario: ENV.publicadorUsuario },
        JWT_SECRET,
        { expiresIn: "12h" },
      );

      ctx.res.cookie(PUBLICADOR_COOKIE, token, {
        httpOnly: true,
        secure: ctx.req.secure || ctx.req.headers["x-forwarded-proto"] === "https",
        sameSite: "lax",
        maxAge: PUBLICADOR_TTL_MS,
        path: "/",
      });

      return { success: true };
    }),

  logoutPublicador: publicProcedure.mutation(({ ctx }) => {
    ctx.res.clearCookie(PUBLICADOR_COOKIE, { path: "/" });
    return { success: true };
  }),
});

// ─── Contracts router ───────────────────────────────────────────────────────────────
import { and, eq, isNull, isNotNull, inArray, notInArray, desc, sql as drizzleSql } from "drizzle-orm";
import {
  contracts,
  contractAccessories,
  rentals as rentalsTable,
  clients as clientsTable,
  bikes as bikesTable,
  accessories as accessoriesTable,
  accessoryUnits,
  Contract,
  InsertContract,
} from "../drizzle/schema";
import { getDb } from "./db";

/**
 * Reserva UMA unidade de acessório livre NO PERÍODO.
 *
 * ⚠️ NÃO marca `alugado` — a ocupação virou derivada de data (ver
 * accessory-availability.ts). Marcar status prendia a unidade "pra sempre" e
 * era a raiz do bug de duplicar contrato pra período futuro.
 *
 * `jaUsadas` é obrigatório na prática: como não marcamos status, duas chamadas
 * seguidas no mesmo período pegariam a MESMA unidade sem essa lista.
 */
async function reserveOneAccessoryUnit(
  db: any,
  accessoryId: number,
  variante: string | null,
  period: { startDate: string; endDate: string; excludeContractId?: number },
  jaUsadas: number[] = [],
): Promise<number | null> {
  const { reserveAccessoryUnitForPeriod } = await import("./accessory-availability");
  return reserveAccessoryUnitForPeriod(db, {
    accessoryId,
    // undefined = qualquer variante; a UI sempre manda a variante certa (ou null p/ padrão)
    variante,
    startDate: period.startDate,
    endDate: period.endDate,
    excludeContractId: period.excludeContractId,
    jaUsadas,
  });
}

/** Período do contrato = [menor início, maior fim] entre as bikes. */
function contractPeriodFromBikes(
  bikes: Array<{ startDate: string; endDate?: string | null }>,
): { startDate: string; endDate: string } {
  const starts = bikes.map((b) => b.startDate).filter(Boolean);
  const ends = bikes.map((b) => b.endDate).filter(Boolean) as string[];
  return {
    startDate: starts.sort()[0],
    endDate: (ends.length ? ends.sort() : starts.sort()).slice(-1)[0],
  };
}

// Libera (alugado→disponivel) TODAS as unidades ligadas às linhas deste contrato.
async function releaseAccessoryUnits(db: any, contractId: number): Promise<void> {
  const { accessoryUnits, contractAccessories } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const rows = await db.select({ unitId: contractAccessories.unitId })
    .from(contractAccessories).where(eq(contractAccessories.contractId, contractId));
  for (const r of rows) {
    if (r.unitId == null) continue;
    const { and } = await import("drizzle-orm");
    await db.update(accessoryUnits).set({ status: "disponivel" })
      .where(and(eq(accessoryUnits.id, r.unitId), eq(accessoryUnits.status, "alugado")));
  }
}

// Pré-valida disponibilidade por (accessoryId, variante) ANTES de reservar (evita reserva parcial).
/**
 * Valida disponibilidade de acessório NO PERÍODO, antes de reservar qualquer
 * coisa (o app é não-transacional — reserva parcial deixa lixo).
 *
 * `excludeContractId` cobre a EDIÇÃO: as unidades que o PRÓPRIO contrato já
 * segura não podem reprovar a própria edição. Antes isso era feito somando as
 * unidades "held" à mão; agora o overlap já ignora o contrato excluído, que é
 * a mesma solução usada nas bikes.
 */
async function assertAccessoryAvailability(
  db: any,
  lines: Array<{ accessoryId: number; variante: string | null; qty: number }>,
  period: { startDate: string; endDate: string; excludeContractId?: number },
): Promise<void> {
  if (lines.length === 0) return;
  const { getAccessoryAvailabilityByPeriod } = await import("./accessory-availability");
  const need = new Map<string, { accessoryId: number; variante: string | null; qty: number }>();
  for (const l of lines) {
    const k = `${l.accessoryId}::${l.variante ?? "__null__"}`;
    const cur = need.get(k); if (cur) cur.qty += l.qty; else need.set(k, { ...l });
  }
  const needList = Array.from(need.values());
  const bds = await getAccessoryAvailabilityByPeriod(db, {
    accessoryIds: Array.from(new Set(needList.map((d) => d.accessoryId))),
    startDate: period.startDate,
    endDate: period.endDate,
    excludeContractId: period.excludeContractId,
  });
  const byId = new Map(bds.map((b) => [b.accessoryId, b]));
  for (const d of needList) {
    const bd = byId.get(d.accessoryId);
    const disp = d.variante == null
      ? (bd?.disponivel ?? 0)
      : (bd?.byVariante.find((v) => v.variante === d.variante)?.disponivel ?? 0);
    if (disp < d.qty) throw new TRPCError({ code: "PRECONDITION_FAILED",
      message: `Acessório indisponível no período (variante: ${d.variante ?? "—"}). Disponível: ${disp}, pedido: ${d.qty}.` });
  }
}

// ─── Bike Unit Linkage Helpers ──────────────────────────────────────────────
// Liga unidades físicas de bikeSizeId ao rental.
// Se unitIds vier com itens: valida e liga ESSAS (pick manual).
// Se não vier: auto-pick das disponíveis (comportamento original).
export async function assignBikeUnits(
  db: any,
  rentalId: number,
  bikeSizeId: number,
  quantity: number,
  startDate: string,
  endDate: string | null,
  unitIds?: number[],
): Promise<number> {
  const { bikeUnits, rentalBikeUnits } = await import("../drizzle/schema");
  const { eq, and, inArray, sql: sqlFn } = await import("drizzle-orm");

  // ── PICK MANUAL: unitIds fornecidos ──────────────────────────────────────
  if (unitIds && unitIds.length > 0) {
    const endCond = endDate
      ? sqlFn`NOT EXISTS (
          SELECT 1 FROM rental_bike_units rbu
          JOIN rentals r ON r.id = rbu."rentalId"
          WHERE rbu."bikeUnitId" = ${bikeUnits.id}
            AND r.status IN ('pending','active','overdue')
            AND r."deletedAt" IS NULL
            AND r.id <> ${rentalId}
            AND r."startDate" <= ${endDate}
            AND (r."endDate" IS NULL OR r."endDate" >= ${startDate})
        )`
      : sqlFn`NOT EXISTS (
          SELECT 1 FROM rental_bike_units rbu
          JOIN rentals r ON r.id = rbu."rentalId"
          WHERE rbu."bikeUnitId" = ${bikeUnits.id}
            AND r.status IN ('pending','active','overdue')
            AND r."deletedAt" IS NULL
            AND r.id <> ${rentalId}
            AND (r."endDate" IS NULL OR r."endDate" >= ${startDate})
        )`;
    const valid = await db
      .select({ id: bikeUnits.id })
      .from(bikeUnits)
      .where(and(
        eq(bikeUnits.bikeSizeId, bikeSizeId),
        eq(bikeUnits.status, "disponivel"),
        inArray(bikeUnits.id, unitIds),
        endCond,
      ));
    if (valid.length !== unitIds.length) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Uma ou mais unidades escolhidas não estão disponíveis para o período.`,
      });
    }
    let linked = 0;
    for (const unit of valid) {
      await db.insert(rentalBikeUnits).values({ rentalId, bikeUnitId: unit.id });
      linked++;
    }
    return linked;
  }

  // ── AUTO-PICK: comportamento original ────────────────────────────────────
  const endCond = endDate
    ? sqlFn`NOT EXISTS (
        SELECT 1 FROM rental_bike_units rbu
        JOIN rentals r ON r.id = rbu."rentalId"
        WHERE rbu."bikeUnitId" = ${bikeUnits.id}
          AND r.status IN ('pending','active','overdue')
          AND r."deletedAt" IS NULL
          AND r.id <> ${rentalId}
          AND r."startDate" <= ${endDate}
          AND (r."endDate" IS NULL OR r."endDate" >= ${startDate})
      )`
    : sqlFn`NOT EXISTS (
        SELECT 1 FROM rental_bike_units rbu
        JOIN rentals r ON r.id = rbu."rentalId"
        WHERE rbu."bikeUnitId" = ${bikeUnits.id}
          AND r.status IN ('pending','active','overdue')
          AND r."deletedAt" IS NULL
          AND r.id <> ${rentalId}
          AND (r."endDate" IS NULL OR r."endDate" >= ${startDate})
      )`;
  const available = await db
    .select({ id: bikeUnits.id })
    .from(bikeUnits)
    .where(and(eq(bikeUnits.bikeSizeId, bikeSizeId), eq(bikeUnits.status, "disponivel"), endCond))
    .orderBy(bikeUnits.numeroSistema)
    .limit(quantity);
  let linked = 0;
  for (const unit of available) {
    await db.insert(rentalBikeUnits).values({ rentalId, bikeUnitId: unit.id });
    linked++;
  }
  return linked;
}

/**
 * F10 — recálculo da devolução ANTECIPADA, ponto único usado pelos 3 fluxos de
 * devolução (ação rápida da Agenda, "Devolver" do contrato e "Encerrar
 * contrato"). Encurta o período, abate o contrato e SÓ lança no Financeiro se o
 * contrato já tinha sido pago — no fluxo normal da Cassiana o pagamento é na
 * devolução, então o valor é corrigido ANTES de ela receber (sem estorno).
 * Chamar SEMPRE antes de marcar o aluguel como devolvido (o preview ignora
 * aluguel já devolvido, de propósito: evita recálculo em dobro).
 */
async function recalcEarlyReturn(
  db: any,
  rentalId: number,
  returnDate: string,
  adminId: number | null,
): Promise<EarlyReturnPreview | null> {
  const pv = await applyEarlyReturn(db, rentalId, returnDate);
  if (!pv) return null;
  const credito = parseFloat(pv.creditAmount);
  if (pv.alreadyPaid && credito > 0) {
    try {
      await createRevenue({
        categoryId: await getCategoriaReceitaAluguelId(db),
        description: `Estorno de devolução antecipada · Contrato #${pv.contractId ?? "?"} (${pv.removedDays} dia(s) não usados)`,
        amount: (-credito).toFixed(2),
        date: todaySaoPaulo(),
        // Dinheiro DE CONTRATO: o relatório não pode somar esta linha junto das
        // receitas extras (o abatimento já está no `totalAmount` do aluguel).
        meta: { kind: "early_return_refund", contractId: pv.contractId ?? null },
      } as any);
    } catch (err) { console.warn("[recalcEarlyReturn] Revenue error:", err); }
  }
  await createAuditLog({
    adminId,
    acao: "devolucao_antecipada_recalculada",
    tabela: "rentals",
    registroId: rentalId,
    dadosDepois: {
      devolucaoCombinada: pv.oldEndDate,
      devolucaoReal: pv.newEndDate,
      diasNaoUsados: pv.removedDays,
      // Diárias cobradas antes/depois: é o que o PDF do contrato exibe pra
      // explicar a diferença em relação ao papel assinado.
      diariasAntes: pv.oldDays,
      diariasDepois: pv.newDays,
      valorAnterior: pv.oldTotal,
      novoValor: pv.newTotal,
      credito: pv.creditAmount,
      descontoAnterior: pv.oldDiscountPercent,
      novoDesconto: pv.newDiscountPercent,
      travadoNoValorOriginal: pv.capped,
      estornoLancado: pv.alreadyPaid && credito > 0,
    },
  });
  return pv;
}

/**
 * Condição da bike na devolução, e manutenção se voltou danificada (2026-11-29).
 *
 * Fonte única do "Devolver" de cada bike e do "Encerrar" o contrato. Antes a
 * regra morava só no "Devolver", e o "Encerrar", que é o caminho que a dona usa,
 * devolvia sem perguntar: uma bike quebrada voltava disponível para o próximo
 * cliente. Danificada põe TODAS as unidades ligadas ao aluguel em `manutencao`,
 * com a descrição na observação (é o que aparece na tela de Bicicletas).
 *
 * A descrição vai para `rentals.notes` só quando existe: o "Devolver" gravava
 * `null` numa devolução OK e apagava a observação que o aluguel já tinha.
 */
async function registrarCondicaoDaBike(
  db: any,
  rentalId: number,
  condicao: "ok" | "damaged",
  descricao?: string,
): Promise<void> {
  const texto = descricao?.trim() ?? "";
  await db.update(rentalsTable)
    .set({ returnCondition: condicao, ...(texto ? { notes: texto } : {}) })
    .where(eq(rentalsTable.id, rentalId));
  if (condicao !== "damaged") return;
  const { rentalBikeUnits, bikeUnits } = await import("../drizzle/schema");
  const nota = texto || `Danificada na devolução (aluguel #${rentalId})`;
  const links = await db.select({ unitId: rentalBikeUnits.bikeUnitId })
    .from(rentalBikeUnits).where(eq(rentalBikeUnits.rentalId, rentalId));
  for (const l of links) {
    await db.update(bikeUnits).set({ status: "manutencao", observacao: nota }).where(eq(bikeUnits.id, l.unitId));
  }
}

// Remove TODAS as ligações de um rental da tabela rental_bike_units.
export async function releaseBikeUnits(db: any, rentalId: number): Promise<void> {
  const { rentalBikeUnits } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  await db.delete(rentalBikeUnits).where(eq(rentalBikeUnits.rentalId, rentalId));
}

/** Monta o objeto ContractPdfData a partir do banco para um contractId */
/**
 * Dados do PDF do contrato. `idioma` força uma língua; sem ele vale a do
 * cadastro do cliente (2026-10-15). O retorno diz as duas, para quem gera
 * saber se está produzindo o PDF OFICIAL do cliente ou uma cópia em outra
 * língua (ver `generatePdf`).
 */
export async function buildContractPdfData(
  db: Awaited<ReturnType<typeof getDb>>,
  contractId: number,
  idioma?: Idioma,
) {
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  const { contracts: cT, clients: clT, accessories: accT, contractAccessories: caT, accessoryUnits: auT } = await import("../drizzle/schema");
  const { bikes: bikesT, bikeSizes: bkSizesT } = await import("../drizzle/schema");
  const { rentals: rT } = await import("../drizzle/schema");
  const [contractRow] = await db.select().from(cT).where(eq(cT.id, contractId));
  const [clientRow] = contractRow?.clientId
    ? await db.select().from(clT).where(eq(clT.id, contractRow.clientId))
    : [null];
  const idiomaCliente = normalizarIdioma(clientRow?.idioma);
  const idiomaPdf = idioma ?? idiomaCliente;
  const { conectorPeriodo } = await import("./pdf");
  const rentalsForPdf = await db.select({
    id: rT.id, bikeId: rT.bikeId, startDate: rT.startDate, endDate: rT.endDate,
    startTime: rT.startTime, endTime: rT.endTime,
    totalAmount: rT.totalAmount, dailyRate: rT.dailyRate, bikeSizeId: rT.bikeSizeId,
    quantity: rT.quantity, paymentMethod: rT.paymentMethod, discountPercent: rT.discountPercent,
  }).from(rT).where(and(eq(rT.contractId, contractId), isNull(rT.deletedAt)));
  const rentalsWithBike = await Promise.all(rentalsForPdf.map(async (r) => {
    const [bike] = r.bikeId
      ? await db.select({ model: bikesT.model, brand: bikesT.brand, serialNumber: bikesT.serialNumber }).from(bikesT).where(eq(bikesT.id, r.bikeId))
      : [null];
    let tamanho: string | null = null;
    if (r.bikeSizeId) {
      const [sz] = await db.select({ tamanho: bkSizesT.tamanho }).from(bkSizesT).where(eq(bkSizesT.id, r.bikeSizeId));
      tamanho = sz?.tamanho ?? null;
    }
    // BU-3B: buscar números reais das unidades ligadas ao rental
    const { rentalBikeUnits: rbuPdf2, bikeUnits: buPdf2 } = await import("../drizzle/schema");
    const { eq: eqRbu2, asc: ascRbu2 } = await import("drizzle-orm");
    const unidades2 = await db.select({ numero: buPdf2.numeroSistema }).from(rbuPdf2).innerJoin(buPdf2, eqRbu2(buPdf2.id, rbuPdf2.bikeUnitId)).where(eqRbu2(rbuPdf2.rentalId, r.id)).orderBy(ascRbu2(buPdf2.numeroSistema));
    const bikeUnitNumeros2 = unidades2.length ? unidades2.map((u: any) => u.numero).join(", ") : null;
    return { ...r, bikeModel: bike?.model, bikeBrand: bike?.brand, bikeSerialNumber: bike?.serialNumber, tamanho, bikeUnitNumeros: bikeUnitNumeros2 };
  }));
  // Na ordem do número do nome, como na tela do contrato (2026-11-17).
  const caRows = ordenarPeloNome(
    await db.select({
      accessoryId: caT.accessoryId, qty: caT.qty, unitId: caT.unitId,
      accessoryName: accT.name,
    }).from(caT).leftJoin(accT, eq(caT.accessoryId, accT.id)).where(eq(caT.contractId, contractId))
      .orderBy(caT.id),
    (ca) => ca.accessoryName,
  );
  // Período do contrato = [menor início, maior fim] entre os aluguéis. A data do
  // aluguel vale para os acessórios também (Cassiana 2026-07-24).
  const fmtBr = (d?: string | null) => (d ? d.split("-").reverse().join("/") : null);
  const startsPdf = rentalsForPdf.map((r) => r.startDate).filter(Boolean).sort();
  const endsPdf = rentalsForPdf.map((r) => r.endDate).filter(Boolean).sort() as string[];
  const periodoContrato = (() => {
    const s = fmtBr(startsPdf[0]);
    const e = fmtBr((endsPdf.length ? endsPdf : startsPdf).slice(-1)[0]);
    if (!s && !e) return null;
    return s === e ? s : `${s} ${conectorPeriodo(idiomaPdf)} ${e}`;
  })();

  // F10: recálculos por devolução antecipada deste contrato. A fonte é a
  // AUDITORIA (é lá que o "valor anterior" existe; o aluguel só guarda o atual).
  // Sem isto, o PDF regerado mostraria um total menor que o papel assinado sem
  // dizer por quê.
  const ajustesPdf = await carregarAjustesDevolucao(
    db,
    rentalsForPdf.map((r) => r.id),
    new Map(rentalsForPdf.map((r) => [r.id, r.startDate as string | null])),
  );

  const accWithSerial = await Promise.all(caRows.map(async (ca) => {
    let serialNumber: string | null = null;
    if (ca.unitId) {
      const [unit] = await db.select({ serialNumber: auT.serialNumber }).from(auT).where(eq(auT.id, ca.unitId));
      serialNumber = unit?.serialNumber ?? null;
    }
    return { accessoryName: ca.accessoryName, qty: ca.qty, serialNumber, valorReposicao: null, periodo: periodoContrato };
  }));

  // Endereço do cliente já formatado para o contrato (Cassiana 2026-07-24).
  // Conforme o país (2026-10-26): no exterior sai sem o rótulo "CEP" e com o país.
  const clientAddress = enderecoEmLinha(clientRow);

  // Estrangeiro sai com o passaporte e o rótulo de passaporte (2026-10-20);
  // antes a caixa só conhecia "RG", e o passaporte do /reservar morava lá.
  const documento = documentoDoContrato(clientRow);

  return {
    contractId,
    clientName: clientRow?.name ?? "—",
    clientCpf: clientRow?.cpf ?? null,
    clientRg: documento.valor,
    clientDocTipo: documento.tipo,
    clientPhone: clientRow?.phone ?? null,
    clientEmail: clientRow?.email ?? null,
    clientAddress,
    criadoEm: contractRow?.criadoEm ?? new Date(),
    valorTotal: contractRow?.valorTotal ?? null,
    paymentMethod: rentalsForPdf[0]?.paymentMethod ?? null,
    rentals: rentalsWithBike,
    accessories: accWithSerial,
    ajustes: ajustesPdf,
    idioma: idiomaPdf,
    idiomaCliente,
  };
}

/**
 * Regera o PDF do contrato a partir do estado ATUAL e atualiza `pdfUrl`.
 * Nunca derruba a operação que chamou: o PDF é subproduto, o dado é o banco.
 */
async function regenerateContractPdf(db: any, contractId: number, contexto: string): Promise<void> {
  try {
    const { generateContractPdf } = await import("./pdf");
    const { storagePut } = await import("./storage");
    const data = await buildContractPdfData(db, contractId);
    // No idioma do cliente: antes era "pt" fixo, e regerar (edição, devolução
    // antecipada) trocava em silêncio o PDF em inglês do cliente por um em
    // português.
    const pdfBuffer = await generateContractPdf(data, data.idioma);
    const suffix = Date.now().toString(36);
    const { url } = await storagePut(`contracts/contrato-${contractId}-${suffix}.pdf`, pdfBuffer, "application/pdf");
    await db.update(contracts).set({ pdfUrl: url }).where(eq(contracts.id, contractId));
  } catch (err) { console.warn(`[${contexto}] PDF regeneration error:`, err); }
}

/** Recalcula e persiste o status do contrato com base nos rentals vinculados */
async function recalcContractStatus(contractId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  // GUARD: "pendente" (aguardando pagamento) e "cancelado" são estados-gate.
  // recalc só gerencia o ciclo ativo↔parcialmente_devolvido↔encerrado;
  // a saída de "pendente" é exclusiva do confirmPayment.
  const [current] = await db
    .select({ status: contracts.status })
    .from(contracts)
    .where(eq(contracts.id, contractId));
  if (!current) return;
  if (current.status === "pendente" || current.status === "cancelado") return;
  const linked = await db
    .select({ status: rentalsTable.status })
    .from(rentalsTable)
    .where(and(eq(rentalsTable.contractId, contractId), isNull(rentalsTable.deletedAt)));
  if (linked.length === 0) return;
  const total = linked.length;
  const returned = linked.filter(r => r.status === "returned" || r.status === "cancelled").length;
  let newStatus: "ativo" | "parcialmente_devolvido" | "encerrado";
  if (returned === 0) {
    newStatus = "ativo";
  } else if (returned < total) {
    newStatus = "parcialmente_devolvido";
  } else {
    newStatus = "encerrado";
  }
  const updateData: Record<string, unknown> = { status: newStatus };
  if (newStatus === "encerrado") updateData.encerradoEm = new Date();
  await db.update(contracts).set(updateData).where(eq(contracts.id, contractId));
}

// Conflitos DENTRO do mesmo payload de contrato: a mesma unidade física em duas
// entradas com períodos sobrepostos. O app é NÃO-transacional — sem esta checagem
// prévia o conflito só estourava no meio da gravação (assignBikeUnits) e deixava
// o contrato pela metade. Bug exposto pela duplicação na edição (2026-07-22).
/**
 * Campos do desconto MANUAL para o UPDATE do contrato.
 *
 * Só entra no `set` quando o campo veio no payload: a edição de contrato tem
 * dois ramos e vários chamadores, e um `undefined` aqui apagaria em silêncio um
 * desconto que a Cassiana já tinha combinado. Zero (ou vazio) é o jeito de
 * REMOVER o desconto — aí o motivo cai junto, para não sobrar explicação órfã.
 */
function descontoManualSet(input: { descontoPercent?: number; descontoMotivo?: string }) {
  if (input.descontoPercent === undefined) return {};
  const pct = input.descontoPercent > 0 ? input.descontoPercent.toFixed(2) : null;
  return {
    descontoPercent: pct,
    descontoMotivo: pct ? (input.descontoMotivo?.trim() || null) : null,
  };
}

function assertNoIntraPayloadUnitConflicts(
  bikes: Array<{ startDate: string; endDate: string; unitIds?: number[] }>,
): void {
  const overlap = (a: { startDate: string; endDate: string }, b: { startDate: string; endDate: string }) =>
    a.startDate <= b.endDate && b.startDate <= a.endDate;
  for (let i = 0; i < bikes.length; i++) {
    for (let j = i + 1; j < bikes.length; j++) {
      const a = bikes[i], b = bikes[j];
      if (!a.unitIds?.length || !b.unitIds?.length) continue;
      if (!overlap(a, b)) continue;
      const shared = a.unitIds.filter((u) => b.unitIds!.includes(u));
      if (shared.length > 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `A mesma unidade física aparece em duas bikes deste contrato com períodos sobrepostos (${a.startDate} a ${a.endDate} × ${b.startDate} a ${b.endDate}). Remova a entrada duplicada.`,
        });
      }
    }
  }
}

const contractsRouter = router({
  // Cria contrato e vincula N rentals existentes
  create: adminAuthProcedure
    .input(z.object({
      clientId: z.number(),
      rentalIds: z.array(z.number()).min(1),
      valorTotal: z.string().optional(),
      accessories: z.array(z.object({
        accessoryId: z.number(),
        qty: z.number().min(1).default(1),
      })).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [contract] = await db.insert(contracts).values({
        clientId: input.clientId,
        valorTotal: input.valorTotal ?? null,
        status: "pendente",
      }).returning({ id: contracts.id });
      // Link rentals to contract
      for (const rentalId of input.rentalIds) {
        await db.update(rentalsTable)
          .set({ contractId: contract.id })
          .where(eq(rentalsTable.id, rentalId));
      }
      // Add accessories checklist
      if (input.accessories && input.accessories.length > 0) {
        for (const acc of input.accessories) {
          await db.insert(contractAccessories).values({
            contractId: contract.id,
            accessoryId: acc.accessoryId,
            qty: acc.qty,
            status: "ok",
          });
        }
      }
      await recalcContractStatus(contract.id);
      return { id: contract.id };
    }),

  // Lista contratos ativos ou arquivados
  list: adminAuthProcedure
    .input(z.object({
      page: z.number().min(1).default(1),
      limit: z.number().min(1).max(100).default(20),
      view: z.enum(["ativos", "arquivados"]).default("ativos"),
      // Nome do cliente, na aba Arquivados (pedido da dona, 2026-11-10).
      search: z.string().trim().max(120).optional(),
    }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return { items: [], total: 0, page: 1, totalPages: 1 };
      const offset = (input.page - 1) * input.limit;
      // ⚠️ Encerrar NÃO arquiva sozinho (pedido da dona, 2026-08-04): "quando
      // encerro o aluguel, o contrato vai para arquivados mesmo que eu não
      // tenha cadastrado o pagamento". Contrato encerrado e não pago é dinheiro
      // a receber — tem que continuar à vista, em Ativos, até o pagamento ser
      // confirmado. Cancelado arquiva na hora (não há o que receber).
      const naoPago = drizzleSql`EXISTS (
        SELECT 1 FROM ${rentalsTable} r
        WHERE r."contractId" = ${contracts.id}
          AND r."deletedAt" IS NULL
          AND r."paymentStatus" <> 'paid'
      )`;
      const estaArquivado = drizzleSql`(
        ${contracts.status} = 'cancelado'
        OR (${contracts.status} = 'encerrado' AND NOT ${naoPago})
      )`;
      const statusCond = input.view === "arquivados"
        ? estaArquivado
        : drizzleSql`NOT ${estaArquivado}`;
      const where = and(
        isNull(contracts.deletedAt),
        statusCond,
        nomeTemAsPalavras(clientsTable.name, input.search ?? ""),
      );
      // Arquivados: o mais recente primeiro (pedido da dona, 2026-11-10). O `id`
      // desempata para a paginação não repetir contrato criado no mesmo instante.
      const ordem = input.view === "arquivados"
        ? [desc(contracts.criadoEm), desc(contracts.id)]
        : [contracts.criadoEm];
      const [items, countResult] = await Promise.all([
        db.select({
          id: contracts.id,
          clientId: contracts.clientId,
          status: contracts.status,
          valorTotal: contracts.valorTotal,
          criadoEm: contracts.criadoEm,
          encerradoEm: contracts.encerradoEm,
          clientName: clientsTable.name,
          // Para a tela marcar "aguardando pagamento" no contrato encerrado que
          // continua em Ativos — senão ela não entende por que ele não sumiu.
          pago: drizzleSql<boolean>`NOT ${naoPago}`,
          /**
           * Quando a bike é ENTREGUE (pedido da Cassiana, 2026-08-19: "da pra
           * colocar nessa tela a data da reserva?").
           *
           * A lista mostrava só `criadoEm`, que é quando ela CADASTROU o
           * contrato — um contrato criado em agosto pode ser reserva de
           * setembro, e olhando a lista não dava para saber. Esta é a data que
           * ela precisa para se organizar.
           *
           * Subconsulta em vez de join: um contrato tem vários aluguéis e um
           * join multiplicaria as linhas. `MIN` porque bikes do mesmo contrato
           * podem ter períodos diferentes — vale a primeira entrega.
           */
          reservadoPara: drizzleSql<string | null>`(
            SELECT MIN(r."startDate") FROM ${rentalsTable} r
            WHERE r."contractId" = ${contracts.id} AND r."deletedAt" IS NULL
          )`,
        })
          .from(contracts)
          .leftJoin(clientsTable, eq(contracts.clientId, clientsTable.id))
          .where(where)
          .orderBy(...ordem)
          .limit(input.limit)
          .offset(offset),
        // O join é porque a busca olha o nome do cliente. Não multiplica linha:
        // cada contrato tem um cliente só.
        db.select({ count: drizzleSql<number>`count(*)` })
          .from(contracts)
          .leftJoin(clientsTable, eq(contracts.clientId, clientsTable.id))
          .where(where),
      ]);
      const total = Number(countResult[0]?.count ?? 0);
      const totalPages = Math.ceil(total / input.limit);
      return { items, total, page: input.page, totalPages };
    }),

  // Detalhe do contrato com rentals e acessórios vinculados
  getById: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [contract] = await db.select({
        id: contracts.id,
        clientId: contracts.clientId,
        status: contracts.status,
        valorTotal: contracts.valorTotal,
        // Sem isto, editar um contrato com desconto manual reenviaria o
        // formulário sem ele e o desconto sumiria na primeira edição.
        descontoPercent: contracts.descontoPercent,
        descontoMotivo: contracts.descontoMotivo,
        observacoesInternas: contracts.observacoesInternas,
        pdfUrl: contracts.pdfUrl,
        criadoEm: contracts.criadoEm,
        encerradoEm: contracts.encerradoEm,
        clientName: clientsTable.name,
        clientPhone: clientsTable.phone,
        clientEmail: clientsTable.email,
        clientStatus: clientsTable.status,
        // Idioma do cliente: marca a opção padrão do reenvio e do PDF.
        clientIdioma: clientsTable.idioma,
      })
        .from(contracts)
        .leftJoin(clientsTable, eq(contracts.clientId, clientsTable.id))
        .where(eq(contracts.id, input.id));
      if (!contract) throw new TRPCError({ code: "NOT_FOUND" });
      // BUGFIX prefill de edição (2026-07-22): faltavam bikeSizeId/tamanho/quantity/
      // dailyRate/discountPercent — a edição pré-carregava entradas "vazias" e, ao
      // salvar sem mexer, recriava os aluguéis SEM tamanho → perdia as unidades.
      const { bikeSizes: bsGet } = await import("../drizzle/schema");
      const linkedRentals = await db.select({
        id: rentalsTable.id,
        bikeId: rentalsTable.bikeId,
        bikeSizeId: rentalsTable.bikeSizeId,
        quantity: rentalsTable.quantity,
        dailyRate: rentalsTable.dailyRate,
        discountPercent: rentalsTable.discountPercent,
        startDate: rentalsTable.startDate,
        endDate: rentalsTable.endDate,
        startTime: rentalsTable.startTime,
        endTime: rentalsTable.endTime,
        status: rentalsTable.status,
        paymentStatus: rentalsTable.paymentStatus,
        returnCondition: rentalsTable.returnCondition,
        totalAmount: rentalsTable.totalAmount,
        notes: rentalsTable.notes,
        bikeModel: bikesTable.model,
        bikeBrand: bikesTable.brand,
        bikeSerialNumber: bikesTable.serialNumber,
        tamanho: bsGet.tamanho,
      })
        .from(rentalsTable)
        .leftJoin(bikesTable, eq(rentalsTable.bikeId, bikesTable.id))
        .leftJoin(bsGet, eq(rentalsTable.bikeSizeId, bsGet.id))
        .where(and(eq(rentalsTable.contractId, input.id), isNull(rentalsTable.deletedAt)));
      // BU-PICK-BACK: enriquecer cada rental com os bikeUnitIds + números ligados.
      // ⚠️ Era 1 consulta POR ALUGUEL (N+1, medido em 2026-08-06). Virou UMA em
      // lote com `inArray` + agrupamento em memória. `eq`/`inArray` vêm do import
      // estático lá de cima; só o schema precisa do import dinâmico.
      const { rentalBikeUnits: rbuGet, bikeUnits: buGet } = await import("../drizzle/schema");
      const rentalIds = linkedRentals.map((r) => r.id);
      const unitRows = rentalIds.length
        ? await db.select({
            rentalId: rbuGet.rentalId,
            bikeUnitId: rbuGet.bikeUnitId,
            numero: buGet.numeroSistema,
          })
          .from(rbuGet)
          .leftJoin(buGet, eq(buGet.id, rbuGet.bikeUnitId))
          .where(inArray(rbuGet.rentalId, rentalIds))
          // Ordem estável: a versão N+1 devolvia o que o banco quisesse.
          .orderBy(rbuGet.bikeUnitId)
        : [];
      const unidadesPorRental = new Map<number, { ids: number[]; numeros: string[] }>();
      for (const row of unitRows as any[]) {
        const acc = unidadesPorRental.get(row.rentalId) ?? { ids: [], numeros: [] };
        acc.ids.push(row.bikeUnitId);
        if (row.numero) acc.numeros.push(row.numero);
        unidadesPorRental.set(row.rentalId, acc);
      }
      const rentalsWithUnitIds = linkedRentals.map((r) => {
        const u = unidadesPorRental.get(r.id);
        return { ...r, bikeUnitIds: u?.ids ?? [], bikeUnitNumeros: u?.numeros ?? [] };
      });
      const accChecklistRaw = await db.select({
        id: contractAccessories.id,
        accessoryId: contractAccessories.accessoryId,
        qty: contractAccessories.qty,
        status: contractAccessories.status,
        observacao: contractAccessories.observacao,
        fotoUrl: contractAccessories.fotoUrl,
        accessoryName: accessoriesTable.name,
        replacementValue: accessoriesTable.replacementValue,
        unitId: contractAccessories.unitId,
      })
        .from(contractAccessories)
        .leftJoin(accessoriesTable, eq(contractAccessories.accessoryId, accessoriesTable.id))
        .where(eq(contractAccessories.contractId, input.id))
        .orderBy(contractAccessories.id);
      // Nº de série + variante da unidade ligada a cada linha de acessório.
      // ⚠️ Era 1 consulta POR LINHA (a outra metade do N+1). Uma em lote resolve.
      const acessorioUnitIds = accChecklistRaw
        .map((ca) => ca.unitId)
        .filter((id): id is number => id != null);
      const unidadesAcessorio = acessorioUnitIds.length
        ? await db.select({
            id: accessoryUnits.id,
            serialNumber: accessoryUnits.serialNumber,
            variante: accessoryUnits.variante,
          })
          .from(accessoryUnits)
          .where(inArray(accessoryUnits.id, acessorioUnitIds))
        : [];
      const unidadeAcessorioPorId = new Map<number, { serialNumber: string | null; variante: string | null }>(
        (unidadesAcessorio as any[]).map((u) => [u.id, { serialNumber: u.serialNumber ?? null, variante: u.variante ?? null }]),
      );
      // Na ordem do número do nome (pedido da dona, 2026-11-17: "ainda ta fora
      // de ordem no contrato"). O S18 tinha ordenado só a lista de escolha.
      const accChecklist = ordenarPeloNome(accChecklistRaw, (ca) => ca.accessoryName).map((ca) => {
        const unit = ca.unitId ? unidadeAcessorioPorId.get(ca.unitId) : undefined;
        return { ...ca, serialNumber: unit?.serialNumber ?? null, variante: unit?.variante ?? null };
      });
      return { ...contract, rentals: rentalsWithUnitIds, accessories: accChecklist };
    }),

  // Recalcula status do contrato manualmente
  updateStatus: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await recalcContractStatus(input.id);
      return { success: true };
    }),

  /**
   * Link de acompanhamento do contrato (o que vai nos e-mails e que a Cassiana
   * pode mandar no WhatsApp). Assinado: sem login, mas impossível de adivinhar.
   */
  trackingLink: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .query(({ input }) => {
      const token = signContractToken(input.id);
      const base = (ENV.appUrl ?? "").replace(/\/+$/, "");
      return { token, path: `/contrato/${token}`, url: `${base}/contrato/${token}` };
    }),

  /**
   * Observações INTERNAS do contrato (2026-08-18).
   *
   * Procedure própria, separada do `contracts.update`, por dois motivos:
   * 1. o `update` só aceita contrato pendente/ativo/parcialmente devolvido, e
   *    anotação precisa funcionar também em contrato **encerrado** (é onde ela
   *    vai registrar o que aconteceu depois);
   * 2. o `update` é `adminOnlyProcedure` e faz *substituição total* dos
   *    aluguéis no ramo pendente — mandar o formulário inteiro só para salvar um
   *    texto recriaria os aluguéis com IDs novos.
   *
   * Operador também anota: é operação do dia a dia, não configuração.
   */
  salvarObservacoes: adminAuthProcedure
    .input(z.object({
      id: z.number(),
      observacoes: z.string().max(5000),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      const [contract] = await db
        .select({ id: contracts.id, atual: contracts.observacoesInternas })
        .from(contracts)
        .where(eq(contracts.id, input.id));
      if (!contract) throw new TRPCError({ code: "NOT_FOUND", message: "Contrato não encontrado." });

      // Texto em branco APAGA a observação, em vez de gravar string vazia.
      const texto = input.observacoes.trim() || null;
      await db.update(contracts)
        .set({ observacoesInternas: texto })
        .where(eq(contracts.id, input.id));

      await createAuditLog({
        adminId: (ctx as any).adminUser?.id ?? null,
        acao: "editou_observacoes_contrato",
        tabela: "contracts",
        registroId: input.id,
        dadosAntes: { observacoesInternas: contract.atual },
        dadosDepois: { observacoesInternas: texto },
      });

      return { success: true };
    }),

  /**
   * Reenvio manual dos e-mails do contrato.
   *
   * Os disparos automáticos são não-fatais e engolem a falha, então quando o
   * Resend recusa o e-mail simplesmente não chega e ninguém fica sabendo. Aqui
   * o motivo volta para a TELA, e a guarda anti-duplicação do recibo é ignorada
   * de propósito: quem clica está pedindo de novo.
   */
  resendEmail: adminAuthProcedure
    .input(z.object({
      id: z.number(),
      tipo: z.enum(["reserva", "recibo"]),
      // Sem idioma, vale o do cadastro do cliente (2026-10-15).
      idioma: z.enum(IDIOMAS).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      const r = await enviarEmailDeContrato(
        db, input.id, input.tipo, signContractToken(input.id),
        { ignorarGuardaRecibo: true, idioma: input.idioma },
      );

      await createAuditLog({
        adminId: (ctx as any).adminUser?.id ?? null,
        acao: "reenviou_email_contrato",
        tabela: "contracts",
        registroId: input.id,
        dadosDepois: {
          tipo: input.tipo, ok: r.ok, destinatario: r.destinatario ?? null,
          motivo: r.motivo ?? null, idioma: r.idioma ?? null,
        },
      });

      if (!r.ok) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: r.motivo ?? "Não foi possível enviar o e-mail.",
        });
      }
      return { success: true, destinatario: r.destinatario };
    }),

  // Encerra contrato: atualiza checklist de acessórios e recalcula status
  close: adminAuthProcedure
    .input(z.object({
      id: z.number(),
      accessories: z.array(z.object({
        id: z.number(),
        status: z.enum(["ok", "danificado", "perdido", "roubado"]),
        observacao: z.string().optional(),
        fotoUrl: z.string().optional(),
      })).optional(),
      // F10 — encerrar antes do combinado: recalcula cada aluguel pelos dias usados.
      recalculate: z.boolean().optional(),
      returnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      // Condição de cada bike que ainda está na rua (pedido da dona, 2026-11-29:
      // "tem a opção de descrever o estado dos acessórios, mas não tem da bike").
      // Ausente = tela antiga: devolve como antes, sem registrar um "OK" que
      // ninguém conferiu.
      bikes: z.array(z.object({
        rentalId: z.number(),
        condicao: z.enum(["ok", "damaged"]),
        observacao: z.string().max(1000).optional(),
      })).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Antes de qualquer gravação: bike danificada sem descrição iria para a
      // manutenção sem ninguém saber o que consertar.
      if ((input.bikes ?? []).some((b) => b.condicao === "damaged" && !b.observacao?.trim())) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Descreva o problema da bike danificada." });
      }
      const condicaoPorAluguel = new Map((input.bikes ?? []).map((b) => [b.rentalId, b]));
      // Update accessories checklist and sync unit status
      if (input.accessories && input.accessories.length > 0) {
        const { accessoryUnits } = await import("../drizzle/schema");
        for (const acc of input.accessories) {
          // Get the contract_accessory row to find linked unitId
          const [caRow] = await db.select().from(contractAccessories).where(eq(contractAccessories.id, acc.id)).limit(1);
          await db.update(contractAccessories)
            .set({
              status: acc.status,
              observacao: acc.observacao ?? null,
              fotoUrl: acc.fotoUrl ?? null,
            })
            .where(eq(contractAccessories.id, acc.id));
          // Sync accessory unit status
          if (caRow?.unitId) {
            let unitStatus: "disponivel" | "perdido" | "manutencao" | "roubado" = "disponivel";
            if (acc.status === "perdido") unitStatus = "perdido";
            else if (acc.status === "roubado") unitStatus = "roubado";
            else if (acc.status === "danificado") unitStatus = "manutencao";
            // else ok → disponivel
            await db.update(accessoryUnits).set({ status: unitStatus }).where(eq(accessoryUnits.id, caRow.unitId));
          }
        }
      }
      // Check for accessory pendencies
      const hasPendencia = (input.accessories ?? []).some(
        (acc) => acc.status !== "ok"
      );
      if (hasPendencia) {
        // Flag contract with pendencia_acessorio
        await db.update(contracts)
          .set({ pendenciaAcessorio: true })
          .where(eq(contracts.id, input.id));
        // Build human-readable list of pending accessories (with names via JOIN)
        const pendingIds = (input.accessories ?? [])
          .filter((a) => a.status !== "ok")
          .map((a) => a.id);
        const { accessories: accessoriesTable2 } = await import("../drizzle/schema");
        const { inArray: inArrayOp } = await import("drizzle-orm");
        const caRows = pendingIds.length > 0
          ? await db
              .select({
                caId: contractAccessories.id,
                accessoryId: contractAccessories.accessoryId,
                accessoryName: accessoriesTable2.name,
              })
              .from(contractAccessories)
              .leftJoin(accessoriesTable2, eq(contractAccessories.accessoryId, accessoriesTable2.id))
              .where(inArrayOp(contractAccessories.id, pendingIds))
          : [];
        const caNameMap = new Map(caRows.map((r) => [r.caId, r.accessoryName ?? `Acessório #${r.caId}`]));
        const pendentes = (input.accessories ?? [])
          .filter((a) => a.status !== "ok")
          .map((a) => {
            const nome = caNameMap.get(a.id) ?? `Acessório #${a.id}`;
            const obs = a.observacao ? `: ${a.observacao}` : "";
            return `• ${nome}: ${a.status}${obs}`;
          })
          .join("\n");
        // Fetch client name for the WhatsApp message
        const [contractRow] = await db
          .select({ clientId: contracts.clientId })
          .from(contracts)
          .where(eq(contracts.id, input.id))
          .limit(1);
        let clientName = "—";
        if (contractRow?.clientId) {
          const { clients: clientsTable3 } = await import("../drizzle/schema");
          const [clientRow] = await db
            .select({ name: clientsTable3.name })
            .from(clientsTable3)
            .where(eq(clientsTable3.id, contractRow.clientId))
            .limit(1);
          if (clientRow?.name) clientName = clientRow.name;
        }
        await sendOwnerEmail(
          `Pendência de acessório no Contrato #${input.id}`,
          `<p>Acessórios com problema ao encerrar o contrato #${input.id}:</p><p>${escapeHtml(pendentes).replace(/\n/g, "<br>")}</p>`,
        );
      }
      // Mark all active/overdue bike rentals as returned (releases stock)
      const recalculados: EarlyReturnPreview[] = [];
      {
        const activeRentals = await db
          .select({ id: rentalsTable.id })
          .from(rentalsTable)
          .where(
            and(
              eq(rentalsTable.contractId, input.id),
              isNull(rentalsTable.deletedAt),
              // status IN ('active','overdue')
              drizzleSql`${rentalsTable.status} IN ('active','overdue')`,
            )
          );
        const quando = input.returnDate ?? todaySaoPaulo();
        for (const r of activeRentals) {
          // F10: recalcular ANTES de marcar devolvido (o preview ignora devolvidos)
          if (input.recalculate) {
            const pv = await recalcEarlyReturn(db, r.id, quando, (ctx as any).adminUser?.id ?? null);
            if (pv) recalculados.push(pv);
          }
          await updateRental(r.id, { status: "returned", returnedAt: new Date() } as any);
          const conferida = condicaoPorAluguel.get(r.id);
          if (conferida) {
            await registrarCondicaoDaBike(db, r.id, conferida.condicao, conferida.observacao);
            await createAuditLog({
              adminId: (ctx as any).adminUser?.id ?? null,
              acao: "devolveu_bike",
              tabela: "rentals",
              registroId: r.id,
              dadosDepois: { condicao: conferida.condicao, recalculado: recalculados.some((p) => p.rentalId === r.id) },
            });
          }
        }
      }
      // Recalc status (may set to encerrado if all rentals returned)
      await recalcContractStatus(input.id);
      // Valor mudou ⇒ regera o PDF UMA vez (o loop acima pode ter recalculado N).
      if (recalculados.length > 0) await regenerateContractPdf(db, input.id, "contracts.close");
      // E-mail B da leva: o recibo, "quando encerra" (palavras dela). Guarda
      // anti-duplicação dentro do sender — encerrar e confirmar pagamento são
      // ações separadas e a ordem varia; quem chega por último manda.
      await sendReceiptEmail(db, input.id, signContractToken(input.id));
      await createAuditLog({ adminId: (ctx as any).adminUser?.id ?? null, acao: "encerrou_contrato", tabela: "contracts", registroId: input.id });
      return {
        success: true,
        hasPendencia,
        recalculated: recalculados,
        creditAmount: recalculados.reduce((s, p) => s + parseFloat(p.creditAmount), 0).toFixed(2),
      };
    }),
  // Soft delete do contrato (com cascata nos rentals e release de unidades)
  delete: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // 1. Buscar rentals vivos do contrato
      const liveRentals = await db.select({ id: rentalsTable.id })
        .from(rentalsTable)
        .where(and(eq(rentalsTable.contractId, input.id), isNull(rentalsTable.deletedAt)));
      // 2. Liberar unidades de cada rental
      for (const r of liveRentals) {
        await releaseBikeUnits(db, r.id);
      }
      // 3. Soft-delete dos rentals (preserva status para o restore)
      if (liveRentals.length > 0) {
        await db.update(rentalsTable)
          .set({ deletedAt: new Date() })
          .where(and(eq(rentalsTable.contractId, input.id), isNull(rentalsTable.deletedAt)));
      }
      // 4. Soft-delete do contrato
      await db.update(contracts)
        .set({ deletedAt: new Date() })
        .where(eq(contracts.id, input.id));
      // 5. Audit log
      await createAuditLog({ adminId: (ctx as any).adminUser?.id ?? null, acao: "excluiu_contrato", tabela: "contracts", registroId: input.id });
      return { success: true };
    }),

  // Lista contratos excluídos (deletedAt IS NOT NULL) — shape idêntico ao contracts.list
  listDeleted: adminAuthProcedure
    .input(z.object({
      page: z.number().min(1).default(1),
      limit: z.number().min(1).max(100).default(20),
    }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return { items: [], total: 0, page: 1, totalPages: 1 };
      const offset = (input.page - 1) * input.limit;
      const where = isNotNull(contracts.deletedAt);
      const [items, countResult] = await Promise.all([
        db.select({
          id: contracts.id,
          clientId: contracts.clientId,
          status: contracts.status,
          valorTotal: contracts.valorTotal,
          criadoEm: contracts.criadoEm,
          encerradoEm: contracts.encerradoEm,
          deletedAt: contracts.deletedAt,
          clientName: clientsTable.name,
        })
          .from(contracts)
          .leftJoin(clientsTable, eq(contracts.clientId, clientsTable.id))
          .where(where)
          .orderBy(desc(contracts.deletedAt))
          .limit(input.limit)
          .offset(offset),
        db.select({ count: drizzleSql<number>`count(*)` })
          .from(contracts)
          .where(where),
      ]);
      const total = Number(countResult[0]?.count ?? 0);
      const totalPages = Math.ceil(total / input.limit);
      return { items, total, page: input.page, totalPages };
    }),

  // Restaura contrato excluído (e seus rentals) com re-atribuição best-effort de unidades
  restore: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // 1. Restaurar o contrato
      await db.update(contracts)
        .set({ deletedAt: null })
        .where(eq(contracts.id, input.id));
      // 2. Buscar rentals excluídos do contrato
      const deletedRentals = await db.select({
        id: rentalsTable.id,
        bikeSizeId: rentalsTable.bikeSizeId,
        quantity: rentalsTable.quantity,
        startDate: rentalsTable.startDate,
        endDate: rentalsTable.endDate,
        status: rentalsTable.status,
      })
        .from(rentalsTable)
        .where(and(eq(rentalsTable.contractId, input.id), isNotNull(rentalsTable.deletedAt)));
      // 3. Restaurar rentals e re-atribuir unidades best-effort
      for (const r of deletedRentals) {
        await db.update(rentalsTable)
          .set({ deletedAt: null })
          .where(eq(rentalsTable.id, r.id));
        // Re-atribuir unidades apenas para rentals que seguram estoque
        const stockStatuses = ["pending", "active", "overdue"];
        if (r.bikeSizeId && r.status && stockStatuses.includes(r.status)) {
          try {
            await assignBikeUnits(db, r.id, r.bikeSizeId, r.quantity ?? 1, r.startDate, r.endDate);
          } catch {
            // best-effort: nao bloquear o restore se nao houver unidades disponiveis
          }
        }
      }
      // 4. Audit log
      await createAuditLog({ adminId: (ctx as any).adminUser?.id ?? null, acao: "restaurou_contrato", tabela: "contracts", registroId: input.id });
      return { success: true };
    }),

  // Confirm presential payment: mark all rentals as paid, register revenue, activate bikes
  // Cria contrato manualmente pelo painel (admin)
  createManual: adminAuthProcedure
    .input(z.object({
      clientId: z.number(),
      bikes: z.array(z.object({
        bikeId: z.number(),
        bikeSizeId: z.number().nullable().optional(),
        startDate: z.string(),
        endDate: z.string(),
        // Horário COMBINADO de entrega e busca (2026-08-18). Opcional no schema
        // por causa dos contratos legados; a TELA exige.
        startTime: HORA_SCHEMA,
        endTime: HORA_SCHEMA,
        quantity: z.number().min(1).default(1),
        dailyRate: z.string().optional(),
        totalAmount: z.string().optional(),
        discountPercent: z.string().optional(), // desconto progressivo aplicado (auditoria)
        unitIds: z.array(z.number()).optional(), // BU-PICK-BACK: unidades escolhidas
      })).min(1),
      accessories: z.array(z.object({
        accessoryId: z.number(),
        qty: z.number().min(1).default(1),
        variante: z.string().optional(),
        unitId: z.number().optional(),
      })).optional(),
      notes: z.string().optional(),
      paymentMethod: z.enum(["pix", "credit_card", "debit_card", "cash", "other"]).optional(),
      // Desconto MANUAL do contrato (percentual). Substitui a faixa por dias.
      descontoPercent: z.number().min(0).max(100).optional(),
      descontoMotivo: z.string().max(200).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      // Validate client is verified
      const [client] = await db.select({ id: clientsTable.id, status: clientsTable.status })
        .from(clientsTable)
        .where(eq(clientsTable.id, input.clientId));
      if (!client) throw new TRPCError({ code: "NOT_FOUND", message: "Cliente não encontrado." });
      if (client.status !== "verified")
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Apenas clientes verificados podem ter contratos criados manualmente." });

      // Validate availability for each bike size BEFORE creating anything (modelo derivado)
      assertNoIntraPayloadUnitConflicts(input.bikes);
      {
        const { getSizeAvailability } = await import("./db");
        for (let i = 0; i < input.bikes.length; i++) {
          const b = input.bikes[i];
          if (!b.bikeSizeId) continue;
          const available = await getSizeAvailability(b.bikeSizeId, b.startDate, b.endDate);
          // Entradas ANTERIORES do próprio payload consomem o mesmo estoque quando
          // compartilham tamanho e período — o banco ainda não as conhece.
          const consumedInPayload = input.bikes.slice(0, i)
            .filter((p) => p.bikeSizeId === b.bikeSizeId && p.startDate <= b.endDate && b.startDate <= p.endDate)
            .reduce((s, p) => s + p.quantity, 0);
          if (b.quantity + consumedInPayload > available) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: `Quantidade indisponível para o tamanho selecionado no período. Disponível: ${Math.max(0, available - consumedInPayload)}.`,
            });
          }
        }
      }

      // Validar disponibilidade de ACESSÓRIOS também ANTES de criar nada —
      // agora POR PERÍODO (o período do contrato = span das bikes).
      const accPeriod = contractPeriodFromBikes(input.bikes);
      if (input.accessories && input.accessories.length > 0) {
        await assertAccessoryAvailability(
          db,
          input.accessories.map((a: any) => ({ accessoryId: a.accessoryId, variante: a.variante ?? null, qty: a.qty })),
          accPeriod,
        );
      }

      // Calculate total value from all bikes
      let totalValue = 0;
      for (const b of input.bikes) {
        if (b.totalAmount) totalValue += parseFloat(b.totalAmount);
      }

      // Create contract with status "pendente" (not yet paid)
      const descontoManual = input.descontoPercent && input.descontoPercent > 0
        ? input.descontoPercent.toFixed(2)
        : null;
      const [contract] = await db.insert(contracts).values({
        clientId: input.clientId,
        valorTotal: totalValue > 0 ? totalValue.toFixed(2) : null,
        status: "pendente",
        descontoPercent: descontoManual,
        descontoMotivo: descontoManual ? (input.descontoMotivo?.trim() || null) : null,
        // A tela do contrato lê DAQUI. Gravando só no aluguel, a observação
        // digitada na criação sumia (relato da dona, 2026-12-07).
        observacoesInternas: input.notes?.trim() || null,
      }).returning({ id: contracts.id });

      // Create one rental per bike entry with status "pending" (not yet active)
      const rentalIds: number[] = [];
      for (const b of input.bikes) {
        const rentalId = await createRental({
          clientId: input.clientId,
          bikeId: b.bikeId,
          bikeSizeId: b.bikeSizeId ?? null,
          quantity: b.quantity,
          startDate: b.startDate,
          endDate: b.endDate,
          startTime: b.startTime ?? null,
          endTime: b.endTime ?? null,
          dailyRate: b.dailyRate ?? null,
          totalAmount: b.totalAmount ?? null,
          discountPercent: b.discountPercent ?? null,
          paymentType: "presential",
          paymentStatus: "pending",
          paymentMethod: input.paymentMethod ?? null,
          status: "pending",
          source: "manual",
          contractId: contract.id, // BUGFIX: sem isto o rental fica órfão (contractId NULL)
                                    // e a bike some do detalhe do contrato E do PDF
                                    // ("Nenhuma bicicleta vinculada"). A procedure `update`
                                    // já ligava; o createManual esquecia. O `as any` escondia.
          // Sem `notes`: este campo é a anotação da devolução. A observação
          // da criação fica em `contracts.observacoesInternas`.
        } as any);
        rentalIds.push(rentalId);
        // Note: Do NOT mark bike as rented or decrease availability here
        // Availability is derived and pending status reserves the stock
        // Ligar unidades físicas ao rental (BU-3A / BU-PICK-BACK)
        if (b.bikeSizeId) {
          await assignBikeUnits(db, rentalId, b.bikeSizeId, b.quantity, b.startDate, b.endDate ?? null, b.unitIds);
        }
      }

      // Add accessories to contract_accessories and rental_accessories
      if (input.accessories && input.accessories.length > 0) {
        const { contractAccessories: caSchema } = await import("../drizzle/schema");
        // não marcamos mais status → acumular as já reservadas p/ não repetir
        const usadas: number[] = [];
        for (const acc of input.accessories) {
          const accessory = await getAccessoryById(acc.accessoryId);
          // link de preço (agregado), 1 por linha
          await createRentalAccessory({ rentalId: rentalIds[0], accessoryId: acc.accessoryId, quantity: acc.qty, dailyRate: accessory?.dailyRate ?? null } as any);
          // reserva física: 1 linha de contract_accessories POR UNIDADE
          for (let k = 0; k < acc.qty; k++) {
            const unitId = await reserveOneAccessoryUnit(db, acc.accessoryId, acc.variante ?? null, accPeriod, usadas);
            if (unitId == null) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Sem unidade disponível no período (variante: ${acc.variante ?? "—"}).` });
            usadas.push(unitId);
            await db.insert(caSchema).values({ contractId: contract.id, accessoryId: acc.accessoryId, qty: 1, unitId, status: "ok" });
          }
        }
      }

      await recalcContractStatus(contract.id);

      // ── Generate PDF ─────────────────────────────────────────────────────────
      let pdfUrl: string | null = null;
      try {
        const { generateContractPdf } = await import("./pdf");
        const { storagePut } = await import("./storage");
        const { contracts: cTablePdf, clients: clTablePdf, accessories: accTablePdf, contractAccessories: caTablePdf, accessoryUnits: auTablePdf } = await import("../drizzle/schema");
        const { eq: eqPdf, and: andPdf, isNull: isNullPdf } = await import("drizzle-orm");
        const [contractRow] = await db.select().from(cTablePdf).where(eqPdf(cTablePdf.id, contract.id));
        const [clientRow] = await db.select().from(clTablePdf).where(eqPdf(clTablePdf.id, input.clientId));
        const data = await buildContractPdfData(db, contract.id);
        const pdfBuffer = await generateContractPdf(data, data.idioma); // idioma do cliente
        const suffix = Date.now().toString(36);
        const { url: pdfS3Url } = await storagePut(`contracts/contrato-${contract.id}-${suffix}.pdf`, pdfBuffer, "application/pdf");
        pdfUrl = pdfS3Url;
        const { contracts: cTableUpd } = await import("../drizzle/schema");
        await db.update(cTableUpd).set({ pdfUrl: pdfS3Url }).where(eqPdf(cTableUpd.id, contract.id));
      } catch (pdfErr) { console.warn("[createManual] PDF generation error:", pdfErr); }

      // E-mail A da leva: reserva registrada, com os termos do contrato dentro
      // (pedido da Cassiana — teve cliente que cancelou por não aceitar os
      // termos, e ela quer que ele leia antes). Não-fatal: contrato criado é
      // contrato criado, mesmo com o Resend fora do ar.
      //
      // ⚠️ O MOTIVO da falha vai para a tela (2026-09-06). Antes o disparo usava
      // o wrapper booleano e jogava o motivo fora: cliente cadastrado sem
      // e-mail (comum no cadastro feito na loja) gerava contrato SEM aviso de
      // reserva e **sem ninguém saber**. Foi assim com o contrato do Daniel:
      // ela só descobriu dias depois, pelo cliente, e a apuração precisou de
      // três pessoas. O contrato continua sendo criado; o que muda é ela ficar
      // sabendo na hora.
      const envioReserva = await enviarEmailDeContrato(
        db, contract.id, "reserva", signContractToken(contract.id),
      );

      await createAuditLog({
        adminId: (ctx as any).adminUser?.id ?? null,
        acao: "criou_contrato_manual",
        tabela: "contracts",
        registroId: contract.id,
        dadosDepois: {
          clientId: input.clientId,
          bikes: input.bikes.length,
          accessories: input.accessories?.length ?? 0,
          // Desconto fora da tabela fica registrado com o motivo: sem isso,
          // quem abrir o contrato meses depois vê um valor menor sem explicação.
          ...(descontoManual ? { descontoPercent: descontoManual, descontoMotivo: input.descontoMotivo?.trim() || null } : {}),
        },
      });

      return {
        id: contract.id,
        // `null` = e-mail saiu. Com texto, a tela avisa o que não foi enviado e
        // por quê (a frase vem do servidor, já escrita para humano).
        avisoEmail: envioReserva.ok ? null : (envioReserva.motivo ?? "O aviso de reserva não foi enviado."),
      };
    }),

  // Update contract: only allowed if status is "pendente"
  update: adminOnlyProcedure
    .input(z.object({
      id: z.number(),
      clientId: z.number(),
      notes: z.string().optional(),
      bikes: z.array(z.object({
        rentalId: z.number().optional(), // present for existing rentals (ativo/parcial mode)
        bikeId: z.number(),
        bikeSizeId: z.number().nullable().optional(),
        startDate: z.string(),
        endDate: z.string(),
        startTime: HORA_SCHEMA,
        endTime: HORA_SCHEMA,
        quantity: z.number().min(1).default(1),
        dailyRate: z.string().optional(),
        totalAmount: z.string().optional(),
        discountPercent: z.string().optional(), // desconto progressivo aplicado (auditoria)
        unitIds: z.array(z.number()).optional(), // BU-PICK-BACK: unidades escolhidas
      })).min(1),
      accessories: z.array(z.object({
        accessoryId: z.number(),
        qty: z.number().min(1).default(1),
        variante: z.string().optional(),
        unitId: z.number().optional(),
      })).optional(),
      paymentMethod: z.enum(["pix", "credit_card", "debit_card", "cash", "other"]).optional(),
      // Desconto MANUAL do contrato (percentual). Substitui a faixa por dias.
      descontoPercent: z.number().min(0).max(100).optional(),
      descontoMotivo: z.string().max(200).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      // Verify contract exists and is editable
      const [contract] = await db.select().from(contracts).where(eq(contracts.id, input.id));
      if (!contract) throw new TRPCError({ code: "NOT_FOUND", message: "Contrato não encontrado." });
      const editableStatuses = ["pendente", "ativo", "parcialmente_devolvido"];
      if (!editableStatuses.includes(contract.status ?? ""))
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Apenas contratos pendentes, ativos ou parcialmente devolvidos podem ser editados." });

      const isPendente = contract.status === "pendente";

      // Período do contrato p/ disponibilidade de acessório (span das bikes).
      // excludeContractId: o próprio contrato não pode bloquear suas unidades.
      const accPeriodUpd = { ...contractPeriodFromBikes(input.bikes), excludeContractId: input.id };

      // ─── RAMO PENDENTE: substituição total (comportamento original) ───────────
      if (isPendente) {
        // Validate availability for each bike size, EXCLUDING current rentals of this contract
        assertNoIntraPayloadUnitConflicts(input.bikes);
        {
          const { getSizeAvailability } = await import("./db");
          for (let i = 0; i < input.bikes.length; i++) {
            const b = input.bikes[i];
            if (!b.bikeSizeId) continue;
            const available = await getSizeAvailability(b.bikeSizeId, b.startDate, b.endDate, undefined, input.id);
            const consumedInPayload = input.bikes.slice(0, i)
              .filter((p) => p.bikeSizeId === b.bikeSizeId && p.startDate <= b.endDate && b.startDate <= p.endDate)
              .reduce((s, p) => s + p.quantity, 0);
            if (b.quantity + consumedInPayload > available) {
              throw new TRPCError({
                code: "PRECONDITION_FAILED",
                message: `Quantidade indisponível para o tamanho selecionado no período. Disponível: ${Math.max(0, available - consumedInPayload)}.`,
              });
            }
          }
        }

        // Recalculate total value
        let totalValue = 0;
        for (const b of input.bikes) {
          if (b.totalAmount) totalValue += parseFloat(b.totalAmount);
        }

        // Update contract header
        await db.update(contracts)
          .set({
            clientId: input.clientId,
            valorTotal: totalValue > 0 ? totalValue.toFixed(2) : null,
            ...descontoManualSet(input),
          })
          .where(eq(contracts.id, input.id));

        // Liberar ligações de unidades físicas dos rentals antigos (BU-3A)
        {
          const oldRentals = await db.select({ id: rentalsTable.id })
            .from(rentalsTable)
            .where(and(eq(rentalsTable.contractId, input.id), isNull(rentalsTable.deletedAt)));
          for (const r of oldRentals) await releaseBikeUnits(db, r.id);
        }

        // Soft-delete all current rentals for this contract
        await db.update(rentalsTable)
          .set({ deletedAt: new Date() })
          .where(and(eq(rentalsTable.contractId, input.id), isNull(rentalsTable.deletedAt)));

        // Recreate rentals from input.bikes
        for (const b of input.bikes) {
          const newRentalId = await createRental({
            clientId: input.clientId,
            bikeId: b.bikeId,
            bikeSizeId: b.bikeSizeId ?? null,
            quantity: b.quantity,
            startDate: b.startDate,
            endDate: b.endDate,
            startTime: b.startTime ?? null,
            endTime: b.endTime ?? null,
            dailyRate: b.dailyRate ?? null,
            totalAmount: b.totalAmount ?? null,
            discountPercent: b.discountPercent ?? null,
            paymentType: "presential",
            paymentStatus: "pending",
            paymentMethod: input.paymentMethod ?? null,
            status: "pending",
            source: "manual",
            contractId: input.id,
            notes: input.notes ?? null,
          } as any);
          // Ligar unidades físicas ao novo rental (BU-3A / BU-PICK-BACK)
          if (b.bikeSizeId) {
            await assignBikeUnits(db, newRentalId, b.bikeSizeId, b.quantity, b.startDate, b.endDate ?? null, b.unitIds);
          }
        }

        // validar ANTES de desmontar (POR PERÍODO; excludeContractId ignora as
        // unidades que o próprio contrato já segura, dispensando o cálculo "held")
        if (input.accessories && input.accessories.length > 0) {
          await assertAccessoryAvailability(db, input.accessories.map((a: any) => ({ accessoryId: a.accessoryId, variante: a.variante ?? null, qty: a.qty })), accPeriodUpd);
        }

        // Reconcile accessories: liberar unidades antigas, deletar linhas, recriar
        await releaseAccessoryUnits(db, input.id);
        await db.delete(contractAccessories).where(eq(contractAccessories.contractId, input.id));
        if (input.accessories && input.accessories.length > 0) {
          const newRentals = await db.select({ id: rentalsTable.id })
            .from(rentalsTable)
            .where(and(eq(rentalsTable.contractId, input.id), isNull(rentalsTable.deletedAt)))
            .limit(1);
          const firstRentalId = newRentals[0]?.id;
          const usadas: number[] = [];
          for (const acc of input.accessories) {
            const accessory = await getAccessoryById(acc.accessoryId);
            if (firstRentalId) {
              await createRentalAccessory({
                rentalId: firstRentalId,
                accessoryId: acc.accessoryId,
                quantity: acc.qty,
                dailyRate: accessory?.dailyRate ?? null,
              } as any);
            }
            // reserva física: 1 linha de contract_accessories POR UNIDADE
            for (let k = 0; k < acc.qty; k++) {
              const unitId = await reserveOneAccessoryUnit(db, acc.accessoryId, acc.variante ?? null, accPeriodUpd, usadas);
              if (unitId == null) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Sem unidade disponível no período (variante: ${acc.variante ?? "—"}).` });
              usadas.push(unitId);
              await db.insert(contractAccessories).values({
                contractId: input.id,
                accessoryId: acc.accessoryId,
                qty: 1,
                unitId,
                status: "ok",
              });
            }
          }
        }

        await createAuditLog({
          adminId: (ctx as any).adminUser?.id ?? null,
          acao: "editou_contrato_pendente",
          tabela: "contracts",
          registroId: input.id,
          dadosDepois: { clientId: input.clientId, bikes: input.bikes.length, accessories: input.accessories?.length ?? 0 },
        });

        return { id: input.id };
      }

      // ─── RAMO ATIVO / PARCIALMENTE DEVOLVIDO: modelo de diferença ────────────
      // oldTotal for financial delta
      const oldTotal = parseFloat(contract.valorTotal ?? "0");
      const newTotal = input.bikes.reduce((s, b) => s + parseFloat(b.totalAmount ?? "0"), 0);

      // Fetch current non-deleted rentals for this contract
      const currentRentals = await db.select()
        .from(rentalsTable)
        .where(and(eq(rentalsTable.contractId, input.id), isNull(rentalsTable.deletedAt)));

      // ⚠️ RECEITA DUPLICADA (corrigido 2026-08-24). Lido ANTES de mexer nos
      // rentals, e com o MESMO critério do `confirmPayment` (`every(paid)`), de
      // propósito: enquanto esse critério for falso, o pagamento ainda está por
      // vir e vai lançar o TOTAL já corrigido — lançar a diferença agora seria
      // contar o mesmo dinheiro duas vezes. Só depois de pago é que a diferença
      // vira dinheiro novo (ou estorno) e precisa de lançamento próprio.
      const contratoJaPago = currentRentals.length > 0
        && currentRentals.every((r: any) => r.paymentStatus === "paid");

      const inputRentalIds = new Set(input.bikes.filter(b => b.rentalId).map(b => b.rentalId!));

      // Soft-delete rentals NOT present in input (user removed them)
      for (const r of currentRentals) {
        if (!inputRentalIds.has(r.id)) {
          // Liberar ligações de unidades físicas antes de soft-delete (BU-3A)
          await releaseBikeUnits(db, r.id);
          await db.update(rentalsTable)
            .set({ deletedAt: new Date() })
            .where(eq(rentalsTable.id, r.id));
        }
      }

      // UPDATE existing rentals / INSERT new ones
      for (const b of input.bikes) {
        if (b.rentalId) {
          // UPDATE existing rental (preserve status — do NOT change 'returned')
          await db.update(rentalsTable)
            .set({
              startDate: b.startDate,
              endDate: b.endDate,
              startTime: b.startTime ?? null,
              endTime: b.endTime ?? null,
              totalAmount: b.totalAmount ?? null,
              dailyRate: b.dailyRate ?? null,
              // Sem isto o desconto dado DEPOIS de assinar mudava o total e não
              // aparecia no PDF, que lê o percentual daqui (pedido da dona,
              // 2026-11-25). Vazio apaga: é como o desconto é retirado.
              discountPercent: b.discountPercent ?? null,
            })
            .where(and(eq(rentalsTable.id, b.rentalId), isNull(rentalsTable.deletedAt)));
          // Re-ligar unidades físicas após atualizar datas (BU-3A / BU-PICK-BACK)
          if (b.bikeSizeId) {
            await releaseBikeUnits(db, b.rentalId);
            await assignBikeUnits(db, b.rentalId, b.bikeSizeId, b.quantity, b.startDate, b.endDate ?? null, b.unitIds);
          }
        } else {
          // INSERT new rental (ativo, paid)
          const newRentalIdAtivo = await createRental({
            clientId: input.clientId,
            bikeId: b.bikeId,
            bikeSizeId: b.bikeSizeId ?? null,
            quantity: b.quantity,
            startDate: b.startDate,
            endDate: b.endDate,
            startTime: b.startTime ?? null,
            endTime: b.endTime ?? null,
            dailyRate: b.dailyRate ?? null,
            totalAmount: b.totalAmount ?? null,
            discountPercent: b.discountPercent ?? null,
            paymentType: "presential",
            // Herda a situação do contrato, não "paid" fixo (2026-08-24): num
            // contrato ainda NÃO pago, a bike nova entrava marcada como paga e
            // virava receita antes de alguém receber. Em contrato JÁ pago o
            // "paid" precisa continuar, senão o `every(paid)` do
            // `confirmPayment` reabre e lança o total inteiro de novo.
            paymentStatus: contratoJaPago ? "paid" : "pending",
            status: "active",
            source: "manual",
            contractId: input.id,
            notes: input.notes ?? null,
          } as any);
          // Ligar unidades físicas ao novo rental ativo (BU-3A / BU-PICK-BACK)
          if (b.bikeSizeId) {
            await assignBikeUnits(db, newRentalIdAtivo, b.bikeSizeId, b.quantity, b.startDate, b.endDate ?? null, b.unitIds);
          }
        }
      }

      // Reconciliar ACESSÓRIOS também no ramo ativo/parcial (bug Cassiana
      // 2026-07-22: este ramo ignorava acessórios — editar não adicionava nem
      // atualizava unidade/variação). Espelha a lógica do ramo pendente.
      if (input.accessories && input.accessories.length > 0) {
        await assertAccessoryAvailability(db, input.accessories.map((a: any) => ({ accessoryId: a.accessoryId, variante: a.variante ?? null, qty: a.qty })), accPeriodUpd);
      }
      {
        // Limpar vínculos de preço (rental_accessories) dos aluguéis preservados,
        // senão cada edição acumularia linhas duplicadas.
        const { rentalAccessories: raTable } = await import("../drizzle/schema");
        const keepRentals = await db.select({ id: rentalsTable.id })
          .from(rentalsTable)
          .where(and(eq(rentalsTable.contractId, input.id), isNull(rentalsTable.deletedAt)));
        for (const r of keepRentals) await db.delete(raTable).where(eq(raTable.rentalId, r.id));
      }
      await releaseAccessoryUnits(db, input.id);
      await db.delete(contractAccessories).where(eq(contractAccessories.contractId, input.id));
      if (input.accessories && input.accessories.length > 0) {
        const firstRow = await db.select({ id: rentalsTable.id })
          .from(rentalsTable)
          .where(and(eq(rentalsTable.contractId, input.id), isNull(rentalsTable.deletedAt)))
          .limit(1);
        const firstRentalId = firstRow[0]?.id;
        const usadas: number[] = [];
        for (const acc of input.accessories) {
          const accessory = await getAccessoryById(acc.accessoryId);
          if (firstRentalId) {
            await createRentalAccessory({ rentalId: firstRentalId, accessoryId: acc.accessoryId, quantity: acc.qty, dailyRate: accessory?.dailyRate ?? null } as any);
          }
          for (let k = 0; k < acc.qty; k++) {
            const unitId = await reserveOneAccessoryUnit(db, acc.accessoryId, acc.variante ?? null, accPeriodUpd, usadas);
            if (unitId == null) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Sem unidade disponível no período (variante: ${acc.variante ?? "—"}).` });
            usadas.push(unitId);
            await db.insert(contractAccessories).values({ contractId: input.id, accessoryId: acc.accessoryId, qty: 1, unitId, status: "ok" });
          }
        }
      }

      // Update contract header with new total
      await db.update(contracts)
        .set({
          clientId: input.clientId,
          valorTotal: newTotal > 0 ? newTotal.toFixed(2) : null,
          ...descontoManualSet(input),
        })
        .where(eq(contracts.id, input.id));

      // Financial adjustment (delta) — SÓ para contrato já pago (ver
      // `contratoJaPago` acima). Contrato não pago não gera lançamento nenhum
      // na edição: quem registra a receita é o `confirmPayment`, com o total.
      try {
        const delta = newTotal - oldTotal;
        if (contratoJaPago && Math.abs(delta) > 0.001) {
          const today = new Date().toISOString().split("T")[0];
          await createRevenue({
            categoryId: await getCategoriaReceitaAluguelId(db),
            description: `Ajuste do Contrato #${input.id} (edição)`,
            amount: delta.toFixed(2),
            date: today,
            // `contractId` no meta: é o que faz o relatório reconhecer a linha
            // como dinheiro DE CONTRATO e não somá-la como receita extra.
            meta: { kind: "contract_adjustment", contractId: input.id },
          } as any);
        }
      } catch (err) { console.warn("[contracts.update] Revenue adjustment error:", err); }

      // Propagar forma de pagamento (item: registrar forma de pagamento no contrato).
      // Ramo ativo/parcial mantém os rentals existentes, então setamos aqui; o ramo
      // pendente já grava no createRental ao recriar.
      if (input.paymentMethod) {
        await db.update(rentalsTable)
          .set({ paymentMethod: input.paymentMethod })
          .where(and(eq(rentalsTable.contractId, input.id), isNull(rentalsTable.deletedAt)));
      }

      // Regenerate PDF (non-blocking)
      await regenerateContractPdf(db, input.id, "contracts.update");

      await createAuditLog({
        adminId: (ctx as any).adminUser?.id ?? null,
        acao: "editou_contrato_ativo",
        tabela: "contracts",
        registroId: input.id,
        dadosDepois: { clientId: input.clientId, bikes: input.bikes.length, oldTotal, newTotal },
      });

      return { id: input.id };
    }),

  // Cancel contract: only allowed if status is "pendente"
  cancel: adminOnlyProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      
      // Get contract and verify it's in "pendente" status
      const [contract] = await db.select()
        .from(contracts)
        .where(eq(contracts.id, input.id));
      if (!contract)
        throw new TRPCError({ code: "NOT_FOUND", message: "Contrato não encontrado." });
      if (contract.status !== "pendente")
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Apenas contratos em status 'pendente' podem ser cancelados." });
      
      // Cancel contract
      await db.update(contracts)
        .set({ status: "cancelado" })
        .where(eq(contracts.id, input.id));
      
      // Liberar unidades de acessórios reservadas
      await releaseAccessoryUnits(db, input.id);

      // Liberar ligações de unidades físicas de bike (BU-3A)
      {
        const bikeRentals = await db.select({ id: rentalsTable.id })
          .from(rentalsTable)
          .where(and(eq(rentalsTable.contractId, input.id), isNull(rentalsTable.deletedAt)));
        for (const r of bikeRentals) await releaseBikeUnits(db, r.id);
      }

      // Cancel all pending rentals for this contract
      await db.update(rentalsTable)
        .set({ status: "cancelled" })
        .where(and(eq(rentalsTable.contractId, input.id), isNull(rentalsTable.deletedAt)));
      
      await createAuditLog({
        adminId: (ctx as any).adminUser?.id ?? null,
        acao: "cancelou_contrato",
        tabela: "contracts",
        registroId: input.id,
      });
      
      return { success: true };
    }),

  confirmPayment: adminOnlyProcedure
    .input(z.object({
      contractId: z.number(),
      // Forma de pagamento escolhida NA HORA de receber (devolução da bike) —
      // pedido da Cassiana 2026-07-22; antes ficava (errado) na criação.
      paymentMethod: z.enum(["pix", "credit_card", "debit_card", "cash", "other"]).optional(),
      // Pagamento DIVIDIDO em várias formas com valor em cada (Cassiana
      // 2026-07-24). Cada linha vira 1 receita no Financeiro. `amount` ausente =
      // forma única cobrindo o total (retrocompat com o fluxo antigo).
      payments: z.array(z.object({
        method: z.enum(["pix", "credit_card", "debit_card", "cash", "other"]),
        amount: z.string().optional(),
        // Em quantas vezes a maquininha parcelou (dona, 2026-11-06). Só vale
        // no crédito; nas outras formas é descartado em `parcelasDoCredito`.
        parcelas: z.number().int().min(1).max(MAX_PARCELAS).optional(),
      })).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      
      // Novo fluxo (Cassiana 2026-07-22): o pagamento é confirmado APÓS a reserva
      // (recebimento na devolução), então o contrato já está ativo/parcial/encerrado.
      const [contract] = await db.select()
        .from(contracts)
        .where(eq(contracts.id, input.contractId));
      if (!contract)
        throw new TRPCError({ code: "NOT_FOUND", message: "Contrato não encontrado." });
      if (!["ativo", "parcialmente_devolvido", "encerrado"].includes(contract.status ?? ""))
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Confirme a reserva do contrato antes de registrar o pagamento." });

      const contractRentals = await db.select()
        .from(rentalsTable)
        .where(and(eq(rentalsTable.contractId, input.contractId), isNull(rentalsTable.deletedAt)));
      if (contractRentals.length === 0)
        throw new TRPCError({ code: "NOT_FOUND", message: "Nenhum aluguel encontrado para este contrato." });
      // Guarda anti-duplo-pagamento: se já está pago, não registra receita de novo
      if (contractRentals.every((r) => r.paymentStatus === "paid"))
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Este contrato já teve o pagamento confirmado." });

      const totalAmt = contractRentals.reduce((sum, r) => sum + parseFloat(r.totalAmount || "0"), 0);

      // Normaliza as formas de pagamento: `payments` (novo, pode dividir) tem
      // prioridade; senão cai no `paymentMethod` único (retrocompat). O rótulo
      // amigável da forma é montado na TELA (Financeiro), não aqui.
      type PayLine = { method: string; amount: number; parcelas?: number };
      let payLines: PayLine[];
      if (input.payments && input.payments.length > 0) {
        const comValor = input.payments.some((p) => p.amount != null && p.amount !== "");
        if (comValor) {
          payLines = input.payments.map((p) => ({
            method: p.method, amount: parseFloat(p.amount || "0") || 0,
            parcelas: parcelasDoCredito(p.method, p.parcelas),
          }));
          const soma = payLines.reduce((s, l) => s + l.amount, 0);
          // Guarda contra digitação errada no recebimento (tolerância de 1 centavo).
          if (totalAmt > 0 && Math.abs(soma - totalAmt) > 0.01) {
            throw new TRPCError({ code: "BAD_REQUEST",
              message: `A soma das formas (R$ ${soma.toFixed(2)}) não bate com o total (R$ ${totalAmt.toFixed(2)}).` });
          }
        } else {
          // formas sem valor → forma única cobrindo o total
          const [unica] = input.payments;
          payLines = [{ method: unica.method, amount: totalAmt, parcelas: parcelasDoCredito(unica.method, unica.parcelas) }];
        }
      } else if (input.paymentMethod) {
        payLines = [{ method: input.paymentMethod, amount: totalAmt }];
      } else {
        payLines = [];
      }

      // Marca pago (não mexe no status do aluguel/contrato — já ativos; o
      // encerramento é dirigido pelas devoluções). A coluna paymentMethod é
      // única (enum): guarda a forma PRIMÁRIA (a de maior valor). A divisão
      // completa vive nos lançamentos do Financeiro.
      const primaryMethod = payLines.length
        ? [...payLines].sort((a, b) => b.amount - a.amount)[0].method
        : undefined;
      await db.update(rentalsTable)
        .set({
          paymentStatus: "paid",
          ...(primaryMethod ? { paymentMethod: primaryMethod as any } : {}),
        })
        .where(and(eq(rentalsTable.contractId, input.contractId), isNull(rentalsTable.deletedAt)));

      // Registra a receita no Financeiro: UMA linha com o TOTAL (Cassiana
      // 2026-07-24 — "juntar em um, com setinha pra ver os detalhes"). O
      // detalhamento por forma vai em `meta.breakdown`; a tela expande pra ver.
      try {
        const today = new Date().toISOString().split("T")[0];
        const linhasValidas = payLines.filter((l) => l.amount > 0);
        const revenueTotal = linhasValidas.length ? linhasValidas.reduce((s, l) => s + l.amount, 0) : totalAmt;
        if (revenueTotal > 0) {
          await createRevenue({
            categoryId: await getCategoriaReceitaAluguelId(db),
            description: `Pagamento presencial · Contrato #${input.contractId}`,
            amount: revenueTotal.toFixed(2),
            date: today,
            // `contractId` vai SEMPRE (2026-08-24). Antes o meta inteiro sumia
            // quando ela confirmava sem informar a forma, e a linha ficava
            // indistinguível de uma receita extra para o relatório.
            meta: {
              kind: "contract_payment",
              contractId: input.contractId,
              ...(linhasValidas.length
                ? { breakdown: linhasValidas.map((l) => ({
                    method: l.method, amount: l.amount.toFixed(2),
                    ...(l.parcelas ? { parcelas: l.parcelas } : {}),
                  })) }
                : {}),
            },
          } as any);
        }
      } catch (err) { console.warn("[confirmPayment] Revenue error:", err); }

      // NÃO existe e-mail de "aviso de pagamento" (decisão do Matheus). O que
      // existe é o recibo do encerramento — e ele só sai daqui quando o contrato
      // JÁ está encerrado, ou seja, quando o pagamento entrou depois da
      // devolução e o e-mail do `close` saiu sem a forma de pagamento. O sender
      // tem guarda própria, então isto nunca duplica.
      if (contract.status === "encerrado") {
        await sendReceiptEmail(db, input.contractId, signContractToken(input.contractId));
      }

      await createAuditLog({
        adminId: (ctx as any).adminUser?.id ?? null,
        acao: "confirmou_pagamento_presencial",
        tabela: "contracts",
        registroId: input.contractId,
      });
      return { success: true, paid: contractRentals.length };
    }),

  /**
   * "Gerar PDF" do detalhe do contrato.
   *
   * ⚠️ Só o PDF no idioma do CLIENTE substitui o `pdfUrl`, que é o arquivo que
   * ele baixa na página de acompanhamento (2026-10-15). Antes, qualquer idioma
   * gerado aqui virava o PDF do cliente: a loja gerava em espanhol só para
   * conferir e o cliente passava a baixar em espanhol. Outro idioma agora é
   * uma cópia avulsa, aberta na hora e não gravada no contrato.
   */
  generatePdf: adminAuthProcedure
    .input(z.object({ contractId: z.number(), language: z.enum(IDIOMAS).optional() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const data = await buildContractPdfData(db, input.contractId, input.language);
      const { generateContractPdf } = await import("./pdf");
      const { storagePut } = await import("./storage");
      const pdfBuffer = await generateContractPdf(data, data.idioma);
      const suffix = Date.now().toString(36);
      const { url } = await storagePut(`contracts/contrato-${input.contractId}-${data.idioma}-${suffix}.pdf`, pdfBuffer, "application/pdf");
      const oficial = data.idioma === data.idiomaCliente;
      if (oficial) {
        await db.update(contracts).set({ pdfUrl: url }).where(eq(contracts.id, input.contractId));
      }
      return { pdfUrl: url, idioma: data.idioma, oficial };
    }),
});

// ─── App router ───────────────────────────────────────────────────────────────
// ─── findAvailableBikeUnits helper (LOTE-5: testability) ────────────────────
export async function findAvailableBikeUnits(
  db: any,
  opts: { bikeSizeId: number; startDate: string; endDate: string; excludeRentalId?: number; excludeContractId?: number },
): Promise<{ id: number; numeroSistema: string }[]> {
  const { bikeUnits } = await import("../drizzle/schema");
  const { eq, and, sql: sqlFn } = await import("drizzle-orm");
  const excludeId = opts.excludeRentalId ?? -1;
  // excludeContractId: na EDIÇÃO de contrato os aluguéis do PRÓPRIO contrato não
  // podem bloquear suas unidades (senão "a bike some" ao tentar alterar — bug
  // reportado pela Cassiana em 2026-07-22).
  const excludeContract = opts.excludeContractId ?? -1;
  const overlapCond = sqlFn`NOT EXISTS (
    SELECT 1 FROM rental_bike_units rbu
    JOIN rentals r ON r.id = rbu."rentalId"
    WHERE rbu."bikeUnitId" = ${bikeUnits.id}
      AND r.status IN ('pending','active','overdue')
      AND r."deletedAt" IS NULL
      AND r.id <> ${excludeId}
      AND (r."contractId" IS NULL OR r."contractId" <> ${excludeContract})
      AND r."startDate" <= ${opts.endDate}
      AND (r."endDate" IS NULL OR r."endDate" >= ${opts.startDate})
  )`;
  return db
    .select({ id: bikeUnits.id, numeroSistema: bikeUnits.numeroSistema })
    .from(bikeUnits)
    .where(and(eq(bikeUnits.bikeSizeId, opts.bikeSizeId), eq(bikeUnits.status, "disponivel"), overlapCond))
    .orderBy(bikeUnits.numeroSistema);
}

// ─── Bike Units router ───────────────────────────────────────────────────────
const bikeUnitsRouter = router({
  list: adminAuthProcedure
    .input(z.object({ bikeSizeId: z.number() }))
    .query(async ({ input }) => {
      const { bikeUnits } = await import("../drizzle/schema");
      const { eq, asc } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) return [];
      return db.select().from(bikeUnits)
        .where(eq(bikeUnits.bikeSizeId, input.bikeSizeId))
        .orderBy(asc(bikeUnits.id));
    }),

  add: adminAuthProcedure
    .input(z.object({
      bikeSizeId: z.number(),
      numeroSistema: z.string().trim().min(1, "Número de sistema obrigatório."),
      observacao: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { bikeUnits } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Unicidade global de numeroSistema
      const [existing] = await db.select({ id: bikeUnits.id })
        .from(bikeUnits)
        .where(eq(bikeUnits.numeroSistema, input.numeroSistema));
      if (existing) throw new TRPCError({ code: "CONFLICT", message: `Número de sistema "${input.numeroSistema}" já existe.` });
      const [row] = await db.insert(bikeUnits).values({
        bikeSizeId: input.bikeSizeId,
        numeroSistema: input.numeroSistema,
        status: "disponivel",
        observacao: input.observacao ?? null,
      }).returning();
      return row;
    }),

  update: adminAuthProcedure
    .input(z.object({
      id: z.number(),
      numeroSistema: z.string().trim().min(1).optional(),
      observacao: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { bikeUnits } = await import("../drizzle/schema");
      const { eq, and, ne } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      if (input.numeroSistema !== undefined) {
        const [dup] = await db.select({ id: bikeUnits.id })
          .from(bikeUnits)
          .where(and(eq(bikeUnits.numeroSistema, input.numeroSistema), ne(bikeUnits.id, input.id)));
        if (dup) throw new TRPCError({ code: "CONFLICT", message: `Número de sistema "${input.numeroSistema}" já existe.` });
      }
      const setData: Record<string, unknown> = {};
      if (input.numeroSistema !== undefined) setData.numeroSistema = input.numeroSistema;
      if (input.observacao !== undefined) setData.observacao = input.observacao;
      await db.update(bikeUnits).set(setData).where(eq(bikeUnits.id, input.id));
      return { success: true };
    }),

  remove: adminAuthProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const { bikeUnits } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [unit] = await db.select().from(bikeUnits).where(eq(bikeUnits.id, input.id));
      if (!unit) throw new TRPCError({ code: "NOT_FOUND", message: "Unidade não encontrada." });
      await db.delete(bikeUnits).where(eq(bikeUnits.id, input.id));
      return { success: true };
    }),

  setStatus: adminAuthProcedure
    .input(z.object({
      id: z.number(),
      status: z.enum(["disponivel", "perdido", "roubado", "manutencao"]),
    }))
    .mutation(async ({ input }) => {
      const { bikeUnits } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await (await import("./db")).getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.update(bikeUnits).set({ status: input.status }).where(eq(bikeUnits.id, input.id));
      return { success: true };
    }),

  // BU-PICK-BACK: unidades disponíveis para um tamanho num período
  available: adminAuthProcedure
    .input(z.object({
      bikeSizeId: z.number(),
      startDate: z.string(),
      endDate: z.string(),
      excludeRentalId: z.number().optional(),
      excludeContractId: z.number().optional(), // edição: não se auto-bloquear
    }))
    .query(async ({ input }) => {
      const db = await (await import("./db")).getDb();
      if (!db) return [];
      return findAvailableBikeUnits(db, input);
    }),

  byBike: adminAuthProcedure
    .input(z.object({ bikeId: z.number() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const { bikeUnits, bikeSizes } = await import("../drizzle/schema");
      const { eq, asc } = await import("drizzle-orm");
      return db
        .select({
          id: bikeUnits.id,
          numeroSistema: bikeUnits.numeroSistema,
          status: bikeUnits.status,
          observacao: bikeUnits.observacao,
          tamanho: bikeSizes.tamanho,
          bikeSizeId: bikeSizes.id,
        })
        .from(bikeUnits)
        .innerJoin(bikeSizes, eq(bikeSizes.id, bikeUnits.bikeSizeId))
        .where(eq(bikeSizes.bikeId, input.bikeId))
        .orderBy(asc(bikeSizes.tamanho), asc(bikeUnits.numeroSistema));
    }),
});

export const appRouter = router({
  auth: authRouter,
  clients: clientsRouter,
  bikes: bikesRouter,
  rentals: rentalsRouter,
  accessories: accessoriesRouter,
  financial: financialRouter,
  settings: settingsRouter,
  publicApi: publicApiRouter,
  dashboard: dashboardRouter,
  contracts: contractsRouter,
  auditLogs: auditLogsRouter,
  bikeUnits: bikeUnitsRouter,
  updates: updatesRouter,
});

export type AppRouter = typeof appRouter;
