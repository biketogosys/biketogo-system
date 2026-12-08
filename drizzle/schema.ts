import {
  serial,
  pgTable,
  pgEnum,
  text,
  timestamp,
  varchar,
  numeric,
  boolean,
  date,
  integer,
  json,
  jsonb,
  index,
} from "drizzle-orm/pg-core";

// ─── Enums ───────────────────────────────────────────────────────────────────
export const userRoleEnum = pgEnum("user_role", ["user", "admin"]);
export const adminRoleEnum = pgEnum("admin_role", ["admin", "operator"]);
export const clientStatusEnum = pgEnum("client_status", ["lead", "verified", "blocked", "recusado"]);
export const clientSourceEnum = pgEnum("client_source", ["shopify", "manual", "site"]);
export const docTypeEnum = pgEnum("doc_type", ["rg_front", "rg_back", "other"]);
export const bikeCategoryEnum = pgEnum("bike_category", ["mtb", "speed", "gravel"]);
export const bikeStatusEnum = pgEnum("bike_status", ["available", "rented", "maintenance"]);
export const paymentTypeEnum = pgEnum("payment_type", ["online", "presential"]);
export const paymentMethodEnum = pgEnum("payment_method", ["pix", "credit_card", "debit_card", "cash", "stripe", "other"]);
export const paymentStatusEnum = pgEnum("payment_status", ["pending", "paid", "partial", "refunded"]);
export const returnConditionEnum = pgEnum("return_condition", ["ok", "damaged"]);
export const rentalStatusEnum = pgEnum("rental_status", ["pending", "active", "returned", "overdue", "cancelled"]);
export const accessoryStatusEnum = pgEnum("accessory_status", ["available", "rented", "maintenance", "lost"]);
export const contractStatusEnum = pgEnum("contract_status", ["pendente", "ativo", "parcialmente_devolvido", "encerrado", "cancelado"]);
export const accessoryReturnStatusEnum = pgEnum("accessory_return_status", ["ok", "danificado", "perdido", "roubado"]);
export const maintenanceStatusEnum = pgEnum("maintenance_status", ["em_andamento", "concluida"]);
export const accessoryUnitStatusEnum = pgEnum("accessory_unit_status", ["disponivel", "alugado", "perdido", "manutencao", "roubado"]);
export const bikeUnitStatusEnum = pgEnum("bike_unit_status", ["disponivel", "alugado", "perdido", "manutencao", "roubado"]);
export const nacionalidadeEnum = pgEnum("nacionalidade", ["brasileiro", "estrangeiro"]);
export const tipoDocumentoEnum = pgEnum("tipo_documento", ["cpf", "rg", "passaporte", "cnh"]);
export const updateCategoriaEnum = pgEnum("update_categoria", ["novidade", "melhoria", "correcao"]);

// ─── Users (Manus auth — kept for backward compat) ──────────────────────────
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: userRoleEnum("role").default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});
export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

// ─── Admin Users (sistema próprio email+senha) ──────────────────────────────
export const adminUsers = pgTable("admin_users", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  email: varchar("email", { length: 320 }).notNull().unique(),
  passwordHash: varchar("passwordHash", { length: 255 }).notNull(),
  role: adminRoleEnum("role").default("operator").notNull(),
  active: boolean("active").default(true).notNull(),
  lastLoginAt: timestamp("lastLoginAt"),
  // Badge de "tem novidade" na aba Atualizações (2026-08-17): não lidas =
  // system_updates.criadoEm > este valor. Null = nunca abriu, tudo é não lido.
  atualizacoesLidasEm: timestamp("atualizacoesLidasEm"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type AdminUser = typeof adminUsers.$inferSelect;
export type InsertAdminUser = typeof adminUsers.$inferInsert;

// ─── Clients ─────────────────────────────────────────────────────────────────
export const clients = pgTable("clients", {
  id: serial("id").primaryKey(),
  // Identification
  name: varchar("name", { length: 255 }).notNull(),
  firstName: varchar("firstName", { length: 100 }),
  lastName: varchar("lastName", { length: 100 }),
  cpf: varchar("cpf", { length: 14 }),
  rg: varchar("rg", { length: 20 }),
  birthDate: varchar("birthDate", { length: 10 }),
  gender: varchar("gender", { length: 20 }),
  height: varchar("height", { length: 10 }),
  weight: varchar("weight", { length: 10 }),
  pedalFrequency: varchar("pedalFrequency", { length: 50 }),
  origin: varchar("origin", { length: 100 }),
  // Contact
  phone: varchar("phone", { length: 20 }),
  email: varchar("email", { length: 320 }),
  instagram: varchar("instagram", { length: 100 }),
  accommodation: varchar("accommodation", { length: 255 }),
  // Address
  zipCode: varchar("zipCode", { length: 10 }),
  street: varchar("street", { length: 255 }),
  number: varchar("number", { length: 20 }),
  neighborhood: varchar("neighborhood", { length: 100 }),
  city: varchar("city", { length: 100 }),
  state: varchar("state", { length: 50 }),
  country: varchar("country", { length: 50 }).default("Brasil"),
  complement: varchar("complement", { length: 100 }),
  // Nationality & document type
  nacionalidade: nacionalidadeEnum("nacionalidade"),
  // País da nacionalidade ("Alemanha"). `nacionalidade` acima continua sendo a
  // regra de documento (CPF ou passaporte); este é só o país (2026-12-07).
  paisNacionalidade: varchar("pais_nacionalidade", { length: 50 }),
  tipoDocumento: tipoDocumentoEnum("tipo_documento"),
  numeroPassaporte: varchar("numero_passaporte", { length: 50 }),
  // Idioma dos e-mails, do PDF e da página do contrato: "pt", "en" ou "es"
  // (pedido da dona, 2026-10-15: "tem como enviar pro cliente em inglês?").
  //
  // ⚠️ NÃO é derivado da nacionalidade. O caso real marcou "brasileiro" e
  // preencheu tudo em inglês; e estrangeiro em Floripa é muito argentino, que lê
  // espanhol. Vem do idioma em que o cliente preencheu o /reservar, ou da loja
  // no cadastro manual. Cadastro anterior a 0024 fica em português.
  idioma: varchar("idioma", { length: 2 }).default("pt").notNull(),
  // Documents
  docFrontUrl: text("docFrontUrl"),
  docBackUrl: text("docBackUrl"),
  // LGPD
  lgpdConsent: boolean("lgpdConsent").default(false).notNull(),
  lgpdConsentAt: timestamp("lgpdConsentAt"),
  // Status & control
  status: clientStatusEnum("status").default("lead").notNull(),
  receiveEmail: boolean("receiveEmail").default(true).notNull(),
  blocked: boolean("blocked").default(false).notNull(),
  expiresAt: timestamp("expiresAt"),
  notes: text("notes"),
  motivoRecusa: text("motivoRecusa"),
  // Source
  source: clientSourceEnum("source").default("manual").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  deletedAt: timestamp("deletedAt"),
});
export type Client = typeof clients.$inferSelect;
export type InsertClient = typeof clients.$inferInsert;

// ─── Client Documents ─────────────────────────────────────────────────────────
export const clientDocuments = pgTable("client_documents", {
  id: serial("id").primaryKey(),
  clientId: integer("clientId").notNull(),
  type: docTypeEnum("type").notNull(),
  url: text("url").notNull(),
  cloudinaryPublicId: varchar("cloudinaryPublicId", { length: 255 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => [
  index("client_documents_client_idx").on(t.clientId),
]);
export type ClientDocument = typeof clientDocuments.$inferSelect;
export type InsertClientDocument = typeof clientDocuments.$inferInsert;

// ─── Bikes ────────────────────────────────────────────────────────────────────
export const bikes = pgTable("bikes", {
  id: serial("id").primaryKey(),
  serialNumber: varchar("serialNumber", { length: 100 }).notNull().unique(),
  model: varchar("model", { length: 100 }).notNull(),
  brand: varchar("brand", { length: 100 }),
  category: bikeCategoryEnum("category"),
  size: varchar("size", { length: 50 }),
  color: varchar("color", { length: 50 }),
  description: text("description"),
  weight: varchar("weight", { length: 20 }),
  weightLimit: varchar("weightLimit", { length: 20 }),
  dailyRate: numeric("dailyRate", { precision: 10, scale: 2 }),
  photoUrl: text("photoUrl"),
  quantity: integer("quantity").default(1).notNull(),
  notes: text("notes"),
  status: bikeStatusEnum("status").default("available").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type Bike = typeof bikes.$inferSelect;
export type InsertBike = typeof bikes.$inferInsert;

// ─── Bike Discount Rules (desconto progressivo) ─────────────────────────────
export const bikeDiscountRules = pgTable("bike_discount_rules", {
  id: serial("id").primaryKey(),
  bikeId: integer("bikeId").notNull(),
  minDays: integer("minDays").notNull(),
  discountPercent: numeric("discountPercent", { precision: 5, scale: 2 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type BikeDiscountRule = typeof bikeDiscountRules.$inferSelect;
export type InsertBikeDiscountRule = typeof bikeDiscountRules.$inferInsert;

// ─── Rentals ─────────────────────────────────────────────────────────────────
export const rentals = pgTable("rentals", {
  id: serial("id").primaryKey(),
  clientId: integer("clientId").notNull(),
  bikeId: integer("bikeId").notNull(),
  startDate: date("startDate").notNull(),
  endDate: date("endDate"),
  // Horário COMBINADO da entrega e da busca (2026-08-18). "HH:MM", 5 chars.
  //
  // ⚠️ É o horário AGENDADO, nunca o real: a loja entrega e busca com hora
  // marcada, e a dona disse que não vai lançar atraso pequeno no sistema
  // ("a tolerância fica por minha conta mesmo"). Guardar o real seria construir
  // o que ela avisou que não preenche.
  //
  // Nullable por COMPATIBILIDADE: contratos anteriores a esta migração não têm
  // hora e caem no cálculo por dia de calendário. Na TELA o campo é obrigatório.
  startTime: varchar("startTime", { length: 5 }),
  endTime: varchar("endTime", { length: 5 }),
  returnedAt: timestamp("returnedAt"),
  // Delivery
  deliveryDate: date("deliveryDate"),
  deliveryTime: varchar("deliveryTime", { length: 5 }),
  deliveryFee: numeric("deliveryFee", { precision: 10, scale: 2 }),
  // Pricing
  dailyRate: numeric("dailyRate", { precision: 10, scale: 2 }),
  discountPercent: numeric("discountPercent", { precision: 5, scale: 2 }),
  subtotal: numeric("subtotal", { precision: 10, scale: 2 }),
  totalAmount: numeric("totalAmount", { precision: 10, scale: 2 }),
  depositAmount: numeric("depositAmount", { precision: 10, scale: 2 }),
  // Payment
  paymentType: paymentTypeEnum("paymentType").default("presential"),
  paymentMethod: paymentMethodEnum("paymentMethod"),
  paymentStatus: paymentStatusEnum("paymentStatus").default("pending").notNull(),
  stripeSessionId: varchar("stripeSessionId", { length: 255 }),
  // Source
  source: clientSourceEnum("source").default("manual"),
  // Return
  returnCondition: returnConditionEnum("returnCondition"),
  status: rentalStatusEnum("status").default("active").notNull(),
  // Bike size and quantity
  bikeSizeId: integer("bikeSizeId"),
  quantity: integer("quantity").default(1),
  // Contract link
  contractId: integer("contractId"),
  // Soft delete
  deletedAt: timestamp("deletedAt"),
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
}, (t) => [
  index("rentals_size_dates_idx").on(t.bikeSizeId, t.startDate, t.endDate),
  index("rentals_contract_idx").on(t.contractId),
  index("rentals_client_idx").on(t.clientId),
]);
export type Rental = typeof rentals.$inferSelect;
export type InsertRental = typeof rentals.$inferInsert;

// ─── Rental Accessories (vínculo acessórios-aluguel) ─────────────────────────
export const rentalAccessories = pgTable("rental_accessories", {
  id: serial("id").primaryKey(),
  rentalId: integer("rentalId").notNull(),
  accessoryId: integer("accessoryId").notNull(),
  quantity: integer("quantity").default(1).notNull(),
  dailyRate: numeric("dailyRate", { precision: 10, scale: 2 }),
  unitId: integer("unitId"),  // FK → accessory_units (nullable)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => [
  index("rental_accessories_rental_idx").on(t.rentalId),
]);
export type RentalAccessory = typeof rentalAccessories.$inferSelect;
export type InsertRentalAccessory = typeof rentalAccessories.$inferInsert;

// ─── Accessories ─────────────────────────────────────────────────────────────
export const accessories = pgTable("accessories", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  category: varchar("category", { length: 50 }),
  serialNumber: varchar("serialNumber", { length: 100 }),
  quantity: integer("quantity").default(1).notNull(),
  quantidadeTotal: integer("quantidadeTotal").default(1).notNull(),
  // @deprecated — disponibilidade é derivada de accessory_units.status (getAccessoryBreakdown); não ler nem escrever
  quantidadeDisponivel: integer("quantidadeDisponivel").default(1).notNull(),
  dailyRate: numeric("dailyRate", { precision: 10, scale: 2 }),
  purchasePrice: numeric("purchasePrice", { precision: 10, scale: 2 }),
  replacementValue: numeric("replacementValue", { precision: 10, scale: 2 }),
  status: accessoryStatusEnum("status").default("available").notNull(),
  obrigatorio: boolean("obrigatorio").default(false).notNull(),
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type Accessory = typeof accessories.$inferSelect;
export type InsertAccessory = typeof accessories.$inferInsert;

// ─── Expense Categories ──────────────────────────────────────────────────────
export const expenseCategories = pgTable("expense_categories", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type ExpenseCategory = typeof expenseCategories.$inferSelect;
export type InsertExpenseCategory = typeof expenseCategories.$inferInsert;

// ─── Revenue Categories ──────────────────────────────────────────────────────
export const revenueCategories = pgTable("revenue_categories", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type RevenueCategory = typeof revenueCategories.$inferSelect;
export type InsertRevenueCategory = typeof revenueCategories.$inferInsert;

// ─── Expenses ────────────────────────────────────────────────────────────────
export const expenses = pgTable("expenses", {
  id: serial("id").primaryKey(),
  categoryId: integer("categoryId").notNull(),
  description: text("description"),
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
  date: date("date").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
}, (t) => [
  index("expenses_date_idx").on(t.date),
]);
export type Expense = typeof expenses.$inferSelect;
export type InsertExpense = typeof expenses.$inferInsert;

// ─── Revenues (receitas extras, fora dos aluguéis) ───────────────────────────
export const revenues = pgTable("revenues", {
  id: serial("id").primaryKey(),
  categoryId: integer("categoryId").notNull(),
  description: text("description"),
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
  date: date("date").notNull(),
  // Detalhamento opcional do lançamento. Para pagamento de contrato dividido em
  // várias formas (Cassiana 2026-07-24): 1 receita com o total + o breakdown por
  // forma aqui, em vez de N linhas soltas no Financeiro. A tela expande pra ver.
  // ⚠️ `contractId` é o que marca a linha como dinheiro DE CONTRATO, e é por ele
  // que o relatório separa aluguel de receita extra (2026-08-24). Os três kinds
  // gravam esse campo; só o pagamento tem `breakdown` (a divisão por forma, que
  // a tela expande na setinha).
  meta: jsonb("meta").$type<{
    kind: "contract_payment" | "contract_adjustment" | "early_return_refund";
    contractId: number | null;
    // `parcelas` só no crédito parcelado (2026-11-06); ausente = à vista ou
    // registro anterior a isso. Tipo só do TypeScript: não muda a coluna.
    breakdown?: Array<{ method: string; amount: string; parcelas?: number }>;
  }>(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
}, (t) => [
  index("revenues_date_idx").on(t.date),
]);
export type Revenue = typeof revenues.$inferSelect;
export type InsertRevenue = typeof revenues.$inferInsert;

// ─── Contracts ───────────────────────────────────────────────────────────────
export const contracts = pgTable("contracts", {
  id: serial("id").primaryKey(),
  clientId: integer("clientId").notNull(),
  status: contractStatusEnum("status").default("ativo").notNull(),
  valorTotal: numeric("valorTotal", { precision: 10, scale: 2 }),
  // Desconto MANUAL do contrato (Cassiana: "se eu precisar dar um desconto
  // diferente pra algum cliente"). Percentual, por contrato, e SUBSTITUI o
  // desconto de faixa por dias (decisão do Matheus, 2026-08-03) — não soma.
  // Null = sem desconto manual, vale a faixa das `bike_discount_rules`.
  descontoPercent: numeric("descontoPercent", { precision: 5, scale: 2 }),
  descontoMotivo: text("descontoMotivo"),
  /**
   * Observações INTERNAS do contrato (pedido da Cassiana, 2026-08-18:
   * "da pra adicionar mais um campo no contrato? campo interno na verdade..").
   *
   * ⚠️ **Nunca sai para o cliente**: não entra no PDF, nos e-mails nem na
   * página pública. É recado da loja para a loja.
   *
   * Fica no CONTRATO e não no aluguel: `rentals.notes` já existia, mas é por
   * bike — um contrato com três bikes teria três caixas, e ela pediu "um campo
   * no contrato". O `rentals.notes` continua sendo preenchido pelo formulário
   * de criação e não foi mexido.
   */
  observacoesInternas: text("observacoesInternas"),
  pdfUrl: text("pdfUrl"),
  criadoEm: timestamp("criadoEm").defaultNow().notNull(),
  encerradoEm: timestamp("encerradoEm"),
  deletedAt: timestamp("deletedAt"),
  pendenciaAcessorio: boolean("pendenciaAcessorio").default(false).notNull(),
}, (t) => [
  index("contracts_client_idx").on(t.clientId),
]);
export type Contract = typeof contracts.$inferSelect;
export type InsertContract = typeof contracts.$inferInsert;

// ─── Contract Accessories (checklist de acessórios por contrato) ──────────────
export const contractAccessories = pgTable("contract_accessories", {
  id: serial("id").primaryKey(),
  contractId: integer("contractId").notNull(),
  accessoryId: integer("accessoryId").notNull(),
  qty: integer("qty").default(1).notNull(),
  status: accessoryReturnStatusEnum("status").default("ok").notNull(),
  observacao: text("observacao"),
  fotoUrl: text("fotoUrl"),
  unitId: integer("unitId"),  // FK → accessory_units (nullable)
}, (t) => [
  index("contract_accessories_contract_idx").on(t.contractId),
]);
export type ContractAccessory = typeof contractAccessories.$inferSelect;
export type InsertContractAccessory = typeof contractAccessories.$inferInsert;

// ─── Bike Sizes (tamanhos múltiplos por bike) ────────────────────────────────
export const bikeSizes = pgTable("bike_sizes", {
  id: serial("id").primaryKey(),
  bikeId: integer("bikeId").notNull(),
  tamanho: varchar("tamanho", { length: 20 }).notNull(),
  quantidadeTotal: integer("quantidadeTotal").default(1).notNull(),
  quantidadeDisponivel: integer("quantidadeDisponivel").default(1).notNull(),
  observacao: text("observacao"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => [
  index("bike_sizes_bike_idx").on(t.bikeId),
]);
export type BikeSize = typeof bikeSizes.$inferSelect;
export type InsertBikeSize = typeof bikeSizes.$inferInsert;

// ─── Bike Maintenance Logs (histórico de manutenção) ─────────────────────────
export const bikeMaintenanceLogs = pgTable("bike_maintenance_logs", {
  id: serial("id").primaryKey(),
  bikeId: integer("bikeId").notNull(),
  tamanhoBikeId: integer("tamanhoBikeId"),  // FK → bike_sizes (null = todos os tamanhos)
  quantidadeAfetada: integer("quantidadeAfetada").default(1).notNull(),
  descricao: text("descricao").notNull(),
  custo: numeric("custo", { precision: 10, scale: 2 }),
  dataEntrada: timestamp("dataEntrada").defaultNow().notNull(),
  dataPrevistaRetorno: timestamp("dataPrevistaRetorno"),
  status: maintenanceStatusEnum("status").default("em_andamento").notNull(),
  fotos: jsonb("fotos").$type<string[]>(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type BikeMaintenanceLog = typeof bikeMaintenanceLogs.$inferSelect;
export type InsertBikeMaintenanceLog = typeof bikeMaintenanceLogs.$inferInsert;

// ─── System Settings (configurações globais) ─────────────────────────────────
export const systemSettings = pgTable("system_settings", {
  id: serial("id").primaryKey(),
  key: varchar("key", { length: 100 }).notNull().unique(),
  value: text("value").notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type SystemSetting = typeof systemSettings.$inferSelect;
export type InsertSystemSetting = typeof systemSettings.$inferInsert;

// ─── Audit Logs ────────────────────────────────────────────────────────────────────────────────
export const auditLogs = pgTable("audit_logs", {
  id: serial("id").primaryKey(),
  adminId: integer("adminId"),
  acao: varchar("acao", { length: 100 }).notNull(),
  tabela: varchar("tabela", { length: 50 }).notNull(),
  registroId: integer("registroId"),
  dadosAntes: jsonb("dadosAntes"),
  dadosDepois: jsonb("dadosDepois"),
  ip: varchar("ip", { length: 45 }),
  criadoEm: timestamp("criadoEm").defaultNow().notNull(),
}, (t) => [
  index("audit_logs_criado_em_idx").on(t.criadoEm),
]);
export type AuditLog = typeof auditLogs.$inferSelect;
export type InsertAuditLog = typeof auditLogs.$inferInsert;

// ─── Accessory Units (unidades individuais de acessório) ──────────────────────
export const accessoryUnits = pgTable("accessory_units", {
  id: serial("id").primaryKey(),
  accessoryId: integer("accessoryId").notNull(),
  serialNumber: varchar("serialNumber", { length: 50 }),
  status: accessoryUnitStatusEnum("status").default("disponivel").notNull(),
  variante: varchar("variante", { length: 100 }),
  observacao: text("observacao"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => [
  index("accessory_units_accessory_idx").on(t.accessoryId),
]);
export type AccessoryUnit = typeof accessoryUnits.$inferSelect;
export type InsertAccessoryUnit = typeof accessoryUnits.$inferInsert;

// ─── Bike Units (unidades individuais de bicicleta) ──────────────────────────
export const bikeUnits = pgTable("bike_units", {
  id: serial("id").primaryKey(),
  bikeSizeId: integer("bikeSizeId").notNull(),
  numeroSistema: varchar("numeroSistema", { length: 50 }).notNull(),
  status: bikeUnitStatusEnum("status").default("disponivel").notNull(),
  observacao: text("observacao"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => [
  index("bike_units_size_status_idx").on(t.bikeSizeId, t.status),
]);
export type BikeUnit = typeof bikeUnits.$inferSelect;
export type InsertBikeUnit = typeof bikeUnits.$inferInsert;

export const rentalBikeUnits = pgTable("rental_bike_units", {
  id: serial("id").primaryKey(),
  rentalId: integer("rentalId").notNull(),
  bikeUnitId: integer("bikeUnitId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => [
  index("rbu_rental_idx").on(t.rentalId),
  index("rbu_bike_unit_idx").on(t.bikeUnitId),
]);
export type RentalBikeUnit = typeof rentalBikeUnits.$inferSelect;
export type InsertRentalBikeUnit = typeof rentalBikeUnits.$inferInsert;

// ─── System Updates (changelog exibido pra dona: "o que foi feito") ─────────
export const systemUpdates = pgTable("system_updates", {
  id: serial("id").primaryKey(),
  titulo: varchar("titulo", { length: 200 }).notNull(),
  descricao: text("descricao").notNull(),
  categoria: updateCategoriaEnum("categoria").default("melhoria").notNull(),
  autorId: integer("autorId"),
  criadoEm: timestamp("criadoEm").defaultNow().notNull(),
}, (t) => [
  index("system_updates_criado_em_idx").on(t.criadoEm),
]);
export type SystemUpdate = typeof systemUpdates.$inferSelect;
export type InsertSystemUpdate = typeof systemUpdates.$inferInsert;
