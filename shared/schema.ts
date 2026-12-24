import { pgTable, text, varchar, timestamp, jsonb, index, boolean, integer, uniqueIndex, numeric, date, doublePrecision } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { relations, sql } from "drizzle-orm";

// Session storage table (Replit Auth)
export const sessions = pgTable(
  "sessions",
  {
    sid: varchar("sid").primaryKey(),
    sess: jsonb("sess").notNull(),
    expire: timestamp("expire").notNull(),
  },
  (table) => [index("IDX_session_expire").on(table.expire)]
);

// Organizations
export const organizations = pgTable("organizations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: varchar("name").notNull(),
  enabledModules: jsonb("enabled_modules").$type<Record<string, boolean>>().default({}),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Brands (operatori telefonici, es. WindTre/Vodafone/Fastweb) — catalogo
// globale gestito SOLO dal super_admin (Task #277). L'unicità del nome è
// case-insensitive: la colonna è unique e le route normalizzano/controllano
// lower(name) prima dell'insert/rename.
export const brands = pgTable("brands", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: varchar("name").notNull().unique(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  // Unicità case-insensitive anche a livello DB (oltre al check applicativo),
  // per chiudere la finestra di race tra lookup e insert.
  uniqueIndex("UQ_brands_name_ci").on(sql`lower(${table.name})`),
]);

// Associazione org ↔ brand (multiselect): tabella ponte con coppia unica.
export const organizationBrands = pgTable("organization_brands", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id")
    .references(() => organizations.id, { onDelete: "cascade" })
    .notNull(),
  brandId: varchar("brand_id")
    .references(() => brands.id, { onDelete: "cascade" })
    .notNull(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  uniqueIndex("UQ_organization_brands_pair").on(table.organizationId, table.brandId),
  index("IDX_organization_brands_org").on(table.organizationId),
  index("IDX_organization_brands_brand").on(table.brandId),
]);

// Profiles (users)
export const profiles = pgTable("profiles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  email: varchar("email").unique(),
  passwordHash: varchar("password_hash"),
  fullName: varchar("full_name"),
  role: varchar("role").notNull().default("operatore"),
  organizationId: varchar("organization_id").references(() => organizations.id),
  profileImageUrl: varchar("profile_image_url"),
  isActive: boolean("is_active").notNull().default(true),
  emailNotificationsDisabled: boolean("email_notifications_disabled").notNull().default(false),
  // Customer Journey (Task #158): nominativi "addetto" BiSuite associati a
  // questo profilo operatore. Usati per il filtro per-operatore: l'operatore
  // vede solo le vendite/CJ il cui `nomeAddetto` rientra in questa lista.
  // Matcha `bisuite_sales.nome_addetto` (case-insensitive lato query).
  bisuiteAddetti: text("bisuite_addetti").array().notNull().default(sql`ARRAY[]::text[]`),
  // Permessi moduli per-utente (Task #311): whitelist di chiavi modulo
  // concesse a questo profilo dall'admin dell'org. Semantica:
  //   NULL  = nessuna restrizione (eredita i moduli abilitati per l'org);
  //   array = whitelist esplicita (anche vuota = nessun modulo non-core).
  // La visibilità effettiva è comunque l'intersezione org ∩ brand ∩ utente.
  // `super_admin` bypassa sempre (questo campo è ininfluente sui super_admin).
  moduliConsentiti: text("moduli_consentiti").array(),
  // Preferenze UI per-utente. Le varianti pagina restano separate dal tema base.
  uiPrefs: jsonb("ui_prefs").$type<{
    theme?: string;
    /** Schema visivo globale (Task #461): standard | prisma-light | midnight-violet. */
    scheme?: string;
    /** Legacy (Task #453/#458): mantenuti per compatibilità/migrazione. */
    dashboardStyle?: string;
    salesStyle?: string;
    accent?: { type: "preset"; id: string } | { type: "custom"; hex: string };
  } | null>(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Preventivi (quotes)
export const preventivi = pgTable("preventivi", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: varchar("name").notNull(),
  data: jsonb("data").default({}),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  createdBy: varchar("created_by").references(() => profiles.id).notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Organization config
export const organizationConfig = pgTable("organization_config", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull().unique(),
  config: jsonb("config").default({}),
  configVersion: varchar("config_version").default("1.0"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Storico struttura RS/PDV (Task #339): ogni upsert di organization_config
// che CAMBIA puntiVendita e/o ragioniSociali archivia qui la versione
// PRECEDENTE (snapshot delle sole chiavi strutturali). Retention: ultime
// 20 versioni per organizzazione (trim automatico in upsertOrgConfig).
// Rende recuperabile in un click qualsiasi sovrascrittura accidentale
// della struttura (es. autosave difettoso, import sbagliato).
export const organizationConfigHistory = pgTable("organization_config_history", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }).notNull(),
  // Snapshot della struttura PRIMA della sovrascrittura.
  puntiVendita: jsonb("punti_vendita"),
  ragioniSociali: jsonb("ragioni_sociali"),
  configVersion: varchar("config_version"),
  // Utente che ha eseguito la scrittura che ha archiviato questa versione
  // (null per scritture di sistema, es. scheduler).
  changedBy: varchar("changed_by"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("IDX_org_config_history_org_created").on(table.organizationId, table.createdAt),
]);

export type OrganizationConfigHistory = typeof organizationConfigHistory.$inferSelect;

// PDV Configurations (named, per-organization)
export const pdvConfigurations = pgTable("pdv_configurations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  name: varchar("name").notNull(),
  config: jsonb("config").default({}),
  configVersion: varchar("config_version").default("2.0"),
  createdBy: varchar("created_by").references(() => profiles.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// System config (super admin defaults for calculation parameters)
export const systemConfig = pgTable("system_config", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  key: varchar("key").notNull().unique(),
  config: jsonb("config").default({}),
  updatedBy: varchar("updated_by").references(() => profiles.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// BiSuite Sales (imported from external BiSuite API)
export const bisuiteSales = pgTable("bisuite_sales", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  bisuiteId: integer("bisuite_id").notNull(),
  dataVendita: timestamp("data_vendita"),
  codicePos: varchar("codice_pos"),
  nomeNegozio: varchar("nome_negozio"),
  ragioneSociale: varchar("ragione_sociale"),
  nomeAddetto: varchar("nome_addetto"),
  nomeCliente: varchar("nome_cliente"),
  totale: varchar("totale"),
  stato: varchar("stato"),
  categorieArticoli: text("categorie_articoli"),
  rawData: jsonb("raw_data").notNull(),
  fetchedAt: timestamp("fetched_at").defaultNow(),
  lastSeenAt: timestamp("last_seen_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("IDX_bisuite_sales_org").on(table.organizationId),
  index("IDX_bisuite_sales_date").on(table.dataVendita),
  index("IDX_bisuite_sales_pos").on(table.codicePos),
  index("IDX_bisuite_sales_bisuite_id").on(table.bisuiteId),
  index("IDX_bisuite_sales_last_seen").on(table.lastSeenAt),
  uniqueIndex("UQ_bisuite_sales_org_bisuite_id").on(table.organizationId, table.bisuiteId),
]);

// === Mini Data Warehouse BiSuite (Task #727) ===
// Layer analitico normalizzato alimentato a delta da `bisuite_sales`:
// - `dw_sales`: testata vendita piatta + ripartizione incassi in centesimi (niente raw_data JSONB)
// - `dw_sale_items`: 1 riga per articolo venduto con classificazione IVA/fiscale già estratta
// - `dw_daily_summary`: riepilogo giornaliero pre-aggregato per org/data/POS/negozio/RS (non annullate)
// - `bisuite_sync_months`: copertura mensile per saltare i mesi storici chiusi nei sync incrementali
export const dwSales = pgTable("dw_sales", {
  id: varchar("id").primaryKey().references(() => bisuiteSales.id, { onDelete: "cascade" }),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }).notNull(),
  bisuiteId: integer("bisuite_id").notNull(),
  saleDate: date("sale_date"),
  dataVendita: timestamp("data_vendita"),
  codicePos: varchar("codice_pos").notNull().default(""),
  nomeNegozio: varchar("nome_negozio").notNull().default(""),
  ragioneSociale: varchar("ragione_sociale").notNull().default(""),
  nomeAddetto: varchar("nome_addetto").notNull().default(""),
  nomeCliente: varchar("nome_cliente").notNull().default(""),
  matricolaFiscale: varchar("matricola_fiscale").notNull().default(""),
  stato: varchar("stato").notNull().default(""),
  isAnnullata: boolean("is_annullata").notNull().default(false),
  totaleCents: integer("totale_cents").notNull().default(0),
  contantiCents: integer("contanti_cents").notNull().default(0),
  posCents: integer("pos_cents").notNull().default(0),
  finanziatoCents: integer("finanziato_cents").notNull().default(0),
  varCents: integer("var_cents").notNull().default(0),
  nonScontrinatoCents: integer("non_scontrinato_cents").notNull().default(0),
  nonScontrinatoPosCents: integer("non_scontrinato_pos_cents").notNull().default(0),
  bonificiCents: integer("bonifici_cents").notNull().default(0),
  assegniCents: integer("assegni_cents").notNull().default(0),
  buoniCents: integer("buoni_cents").notNull().default(0),
  couponCents: integer("coupon_cents").notNull().default(0),
  altriPagamentiCents: integer("altri_pagamenti_cents").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("UQ_dw_sales_org_bisuite_id").on(table.organizationId, table.bisuiteId),
  index("IDX_dw_sales_org_date").on(table.organizationId, table.saleDate),
  index("IDX_dw_sales_org_pos_date").on(table.organizationId, table.codicePos, table.saleDate),
  index("IDX_dw_sales_org_rs_date").on(table.organizationId, table.ragioneSociale, table.saleDate),
]);

export const dwSaleItems = pgTable("dw_sale_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  saleId: varchar("sale_id").references(() => bisuiteSales.id, { onDelete: "cascade" }).notNull(),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }).notNull(),
  bisuiteId: integer("bisuite_id").notNull(),
  itemIndex: integer("item_index").notNull(),
  saleDate: date("sale_date"),
  dataVendita: timestamp("data_vendita"),
  codicePos: varchar("codice_pos").notNull().default(""),
  nomeNegozio: varchar("nome_negozio").notNull().default(""),
  ragioneSociale: varchar("ragione_sociale").notNull().default(""),
  nomeAddetto: varchar("nome_addetto").notNull().default(""),
  nomeCliente: varchar("nome_cliente").notNull().default(""),
  stato: varchar("stato").notNull().default(""),
  isAnnullata: boolean("is_annullata").notNull().default(false),
  codiceArticolo: varchar("codice_articolo").notNull().default(""),
  categoria: varchar("categoria").notNull().default(""),
  tipologia: varchar("tipologia").notNull().default(""),
  descrizione: text("descrizione").notNull().default(""),
  tipo: varchar("tipo").notNull().default(""),
  isFiscale: boolean("is_fiscale").notNull().default(false),
  fiscalCategory: varchar("fiscal_category").notNull().default("fuori_scontrino"),
  naturaCode: varchar("natura_code"),
  aliquota: doublePrecision("aliquota").notNull().default(0),
  aliquotaCalcolata: doublePrecision("aliquota_calcolata").notNull().default(0),
  imponibileCents: integer("imponibile_cents").notNull().default(0),
  impostaCents: integer("imposta_cents").notNull().default(0),
  lordoCents: integer("lordo_cents").notNull().default(0),
  finanziatoCents: integer("finanziato_cents").notNull().default(0),
  varCents: integer("var_cents").notNull().default(0),
  iccid: varchar("iccid"),
}, (table) => [
  uniqueIndex("UQ_dw_sale_items_sale_idx").on(table.saleId, table.itemIndex),
  index("IDX_dw_sale_items_org_date").on(table.organizationId, table.saleDate),
  index("IDX_dw_sale_items_org_fiscal_date").on(table.organizationId, table.isFiscale, table.saleDate),
  index("IDX_dw_sale_items_org_cat_date").on(table.organizationId, table.categoria, table.saleDate),
]);

// Proiezione leggera di `raw_data` (Task #729): solo i campi che l'elenco di
// Vendite BiSuite usa per classificare, filtrare ed esportare. Tabella separata
// così le query Prima Nota su `dw_sales` non la trascinano con sé.
export const dwSaleDetails = pgTable("dw_sale_details", {
  saleId: varchar("sale_id").primaryKey().references(() => bisuiteSales.id, { onDelete: "cascade" }),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }).notNull(),
  dettaglio: jsonb("dettaglio").notNull(),
});

export const dwDailySummary = pgTable("dw_daily_summary", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }).notNull(),
  saleDate: date("sale_date").notNull(),
  codicePos: varchar("codice_pos").notNull().default(""),
  nomeNegozio: varchar("nome_negozio").notNull().default(""),
  ragioneSociale: varchar("ragione_sociale").notNull().default(""),
  salesCount: integer("sales_count").notNull().default(0),
  totaleCents: integer("totale_cents").notNull().default(0),
  contantiCents: integer("contanti_cents").notNull().default(0),
  posCents: integer("pos_cents").notNull().default(0),
  finanziatoCents: integer("finanziato_cents").notNull().default(0),
  varCents: integer("var_cents").notNull().default(0),
  nonScontrinatoCents: integer("non_scontrinato_cents").notNull().default(0),
  nonScontrinatoPosCents: integer("non_scontrinato_pos_cents").notNull().default(0),
  bonificiCents: integer("bonifici_cents").notNull().default(0),
  assegniCents: integer("assegni_cents").notNull().default(0),
  buoniCents: integer("buoni_cents").notNull().default(0),
  couponCents: integer("coupon_cents").notNull().default(0),
  altriPagamentiCents: integer("altri_pagamenti_cents").notNull().default(0),
  contantiCount: integer("contanti_count").notNull().default(0),
  posCount: integer("pos_count").notNull().default(0),
  finanziatoCount: integer("finanziato_count").notNull().default(0),
  varCount: integer("var_count").notNull().default(0),
  nonScontrinatoCount: integer("non_scontrinato_count").notNull().default(0),
  nonScontrinatoPosCount: integer("non_scontrinato_pos_count").notNull().default(0),
  bonificiCount: integer("bonifici_count").notNull().default(0),
  assegniCount: integer("assegni_count").notNull().default(0),
  buoniCount: integer("buoni_count").notNull().default(0),
  couponCount: integer("coupon_count").notNull().default(0),
  altriPagamentiCount: integer("altri_pagamenti_count").notNull().default(0),
  ivaPezziCount: integer("iva_pezzi_count").notNull().default(0),
  ivaImponibileCents: integer("iva_imponibile_cents").notNull().default(0),
  ivaImpostaCents: integer("iva_imposta_cents").notNull().default(0),
  ivaLordoCents: integer("iva_lordo_cents").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("UQ_dw_daily_summary_key").on(
    table.organizationId,
    table.saleDate,
    table.codicePos,
    table.nomeNegozio,
    table.ragioneSociale,
  ),
  index("IDX_dw_daily_summary_org_date").on(table.organizationId, table.saleDate),
]);

export const bisuiteSyncMonths = pgTable("bisuite_sync_months", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }).notNull(),
  yearMonth: varchar("year_month").notNull(),
  status: varchar("status").notNull().default("open"),
  salesCount: integer("sales_count").notNull().default(0),
  lastSyncedAt: timestamp("last_synced_at").defaultNow().notNull(),
  closedAt: timestamp("closed_at"),
}, (table) => [
  uniqueIndex("UQ_bisuite_sync_months_org_ym").on(table.organizationId, table.yearMonth),
  index("IDX_bisuite_sync_months_org_status").on(table.organizationId, table.status),
]);

export type DwSale = typeof dwSales.$inferSelect;
export type DwSaleItem = typeof dwSaleItems.$inferSelect;
export type DwDailySummary = typeof dwDailySummary.$inferSelect;
export type BisuiteSyncMonth = typeof bisuiteSyncMonths.$inferSelect;

// === Customer Journey (Task #158) ===
// Una journey per cliente (identificato da CF per i privati, P.IVA per le
// aziende) per organizzazione. Si apre automaticamente quando il cliente
// registra una nuova attivazione di pista mobile dal 01/07/2026.
export const customerJourneys = pgTable("customer_journeys", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  // CF (privati) o P.IVA (aziende), normalizzato uppercase/trim.
  customerKey: varchar("customer_key").notNull(),
  // 'privato' | 'azienda'
  customerType: varchar("customer_type").notNull().default("privato"),
  nome: varchar("nome"),
  cognome: varchar("cognome"),
  ragioneSociale: varchar("ragione_sociale"),
  // true se la ragione sociale è stata inserita/corretta a mano dall'operatore:
  // il reconcile non la sovrascrive più con il suggerimento ricavato dall'email
  // (BiSuite non fornisce la ragione sociale del cliente in modo strutturato).
  ragioneSocialeManual: boolean("ragione_sociale_manual").notNull().default(false),
  nominativo: varchar("nominativo"),
  telefono: varchar("telefono"),
  codiceCliente: varchar("codice_cliente"),
  // Vendita BiSuite che ha innescato la journey (nuova attivazione mobile).
  triggerSaleId: varchar("trigger_sale_id"),
  triggerBisuiteId: integer("trigger_bisuite_id"),
  openedAt: timestamp("opened_at"),
  // 'aperta' | 'chiusa'
  status: varchar("status").notNull().default("aperta"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("IDX_cj_org").on(table.organizationId),
  uniqueIndex("UQ_cj_org_customer").on(table.organizationId, table.customerKey),
]);

// Ogni item è un contratto/driver tracciato all'interno di una journey.
// I campi anagrafici e di contratto derivano dal file ITEM_CJ; quelli non
// forniti dal connettore restano NULL/vuoti (vedi docs/customer-journey.md).
export const customerJourneyItems = pgTable("customer_journey_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  journeyId: varchar("journey_id").references(() => customerJourneys.id, { onDelete: "cascade" }).notNull(),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  // Driver: 'mobile' | 'fisso' | 'energia' | 'assicurazioni' | 'telefono' | 'protetti'
  driver: varchar("driver").notNull(),
  // Riferimenti alla vendita BiSuite di origine.
  bisuiteSaleId: varchar("bisuite_sale_id"),
  bisuiteId: integer("bisuite_id"),
  bisuiteArticleId: integer("bisuite_article_id"),
  // Identità verificabile BiSuite, mai ricavata da cliente/telefono/IMEI.
  iccid: varchar("iccid"),
  cjTriggerMobile: boolean("cj_trigger_mobile").notNull().default(false),
  // Campi ITEM_CJ
  nome: varchar("nome"),
  cognome: varchar("cognome"),
  cf: varchar("cf"),
  piva: varchar("piva"),
  telefono: varchar("telefono"),
  codiceCliente: varchar("codice_cliente"),
  codiceContratto: varchar("codice_contratto"),
  categoria: varchar("categoria"),
  tipologia: varchar("tipologia"),
  descrizione: text("descrizione"),
  canone: varchar("canone"),
  dataInserimento: timestamp("data_inserimento"),
  dataAttivazione: timestamp("data_attivazione"),
  addetto: varchar("addetto"),
  pdvOrigine: varchar("pdv_origine"),
  pdvDestinazione: varchar("pdv_destinazione"),
  pod: varchar("pod"),
  pdr: varchar("pdr"),
  imei: varchar("imei"),
  importo: varchar("importo"),
  rata: varchar("rata"),
  modVendita: varchar("mod_vendita"),
  // Stato OPERATIVO (avanzamento del contratto, manuale/BiSuite):
  // 'inserito' | 'in_lavorazione' | 'attivato' | 'ko'. I valori legacy
  // pagato/annullato/stornato/riaccreditato sono migrati al boot nel campo
  // economico (vedi `migrateLegacyCustomerJourneyStates`).
  state: varchar("state").notNull().default("inserito"),
  // true se lo stato è stato impostato manualmente: il reconcile automatico
  // non lo sovrascrive più (preserva le conferme manuali del gettone, ecc.).
  stateManual: boolean("state_manual").notNull().default(false),
  stateUpdatedAt: timestamp("state_updated_at"),
  stateUpdatedBy: varchar("state_updated_by"),
  // Stato ECONOMICO (esito del compenso, alimentato dal DRMS):
  // NULL | 'pagato' | 'annullato' | 'stornato' | 'riaccreditato'.
  economicState: varchar("economic_state"),
  // true se lo stato economico è stato impostato a mano: il motore DRMS non lo
  // sovrascrive (segnala solo l'incongruenza con `drmsMismatch`).
  economicStateManual: boolean("economic_state_manual").notNull().default(false),
  economicStateUpdatedAt: timestamp("economic_state_updated_at"),
  economicStateUpdatedBy: varchar("economic_state_updated_by"),
  // Mese di competenza DRMS del contratto ('YYYY-MM', dalla prima riga
  // CONTRATTUALE che lo cita).
  drmsCompetenza: varchar("drms_competenza"),
  // Ultimo esito calcolato dal motore DRMS (scritto SEMPRE, anche quando lo
  // stato economico è manuale) con il riferimento alla riga che l'ha
  // determinato: stato, competenza, causale, importo, SEQ_ID, upload e
  // criterio di match (contratto / pod_pdr / cf).
  drmsOutcomeState: varchar("drms_outcome_state"),
  drmsOutcomeCompetenza: varchar("drms_outcome_competenza"),
  drmsOutcomeCausale: varchar("drms_outcome_causale"),
  drmsOutcomeImporto: varchar("drms_outcome_importo"),
  drmsOutcomeSeqId: varchar("drms_outcome_seq_id"),
  drmsOutcomeUploadId: varchar("drms_outcome_upload_id"),
  drmsOutcomeMatch: varchar("drms_outcome_match"),
  drmsOutcomeAt: timestamp("drms_outcome_at"),
  // true quando lo stato economico manuale differisce dall'esito DRMS.
  drmsMismatch: boolean("drms_mismatch").notNull().default(false),
  // Conferma manuale del gettone (formula non cablata in Fase 1).
  gettoneConfirmed: boolean("gettone_confirmed").notNull().default(false),
  gettoneConfirmedAt: timestamp("gettone_confirmed_at"),
  gettoneConfirmedBy: varchar("gettone_confirmed_by"),
  // true se i campi di dettaglio (data attivazione, PDV destinazione, IMEI,
  // RATA) sono stati compilati a mano: il reconcile non li sovrascrive più
  // (BiSuite non fornisce questi campi in modo affidabile, Task #161).
  detailsManual: boolean("details_manual").notNull().default(false),
  detailsUpdatedAt: timestamp("details_updated_at"),
  detailsUpdatedBy: varchar("details_updated_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("IDX_cji_journey").on(table.journeyId),
  index("IDX_cji_org").on(table.organizationId),
  uniqueIndex("UQ_cji_org_sale_article").on(table.organizationId, table.bisuiteSaleId, table.bisuiteArticleId),
]);

// Gara Config (per-organization, per-month competition configuration)
export const garaConfig = pgTable("gara_config", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  month: integer("month").notNull(),
  year: integer("year").notNull(),
  name: varchar("name").default(''),
  config: jsonb("config").default({}),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("IDX_gara_config_org_month_year").on(table.organizationId, table.month, table.year),
]);

// Storico configurazioni gara: ogni update di gara_config che CAMBIA il
// contenuto archivia qui la revisione PRECEDENTE (snapshot completo del
// config jsonb). Retention: ultime 20 revisioni per configurazione.
// Rende recuperabile qualsiasi sovrascrittura (salvataggi, propagazioni).
export const garaConfigHistory = pgTable("gara_config_history", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }).notNull(),
  garaConfigId: varchar("gara_config_id").notNull(),
  name: varchar("name").default(''),
  month: integer("month").notNull(),
  year: integer("year").notNull(),
  config: jsonb("config").default({}),
  changedBy: varchar("changed_by"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("IDX_gara_config_history_cfg_created").on(table.garaConfigId, table.createdAt),
]);

export type GaraConfigHistory = typeof garaConfigHistory.$inferSelect;

// Report Telegram inviati (Task #332): traccia per org+data+slot l'esito
// dell'invio schedulato, così al riavvio del processo (es. restart PM2 per
// memoria) la run interrotta può essere recuperata SOLO per le org rimaste
// senza report, senza duplicare i messaggi già arrivati.
export const telegramReportSends = pgTable("telegram_report_sends", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  // Giorno del report in ora italiana, formato YYYY-MM-DD.
  reportDate: varchar("report_date").notNull(),
  // Slot di invio "HH:MM" (default 13:30/22:15, configurabile per org).
  timeLabel: varchar("time_label").notNull(),
  // Report separati per brand: id del brand del report ('' = report unico
  // legacy dell'org). Fa parte della chiave di dedup/recovery.
  brandKey: varchar("brand_key").notNull().default(""),
  sentAt: timestamp("sent_at").defaultNow(),
}, (table) => [
  uniqueIndex("UQ_telegram_report_sends_org_date_slot_brand").on(
    table.organizationId, table.reportDate, table.timeLabel, table.brandKey,
  ),
]);

// DRMS Uploads (DRMS Commissioning Excel uploads, per org+month)
export const drmsUploads = pgTable("drms_uploads", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  month: integer("month").notNull(),
  year: integer("year").notNull(),
  fileName: varchar("file_name").notNull(),
  period: varchar("period").notNull(),
  totaleImporto: varchar("totale_importo").default('0'),
  righeCount: integer("righe_count").notNull().default(0),
  rows: jsonb("rows").notNull().default([]),
  uploadedBy: varchar("uploaded_by").references(() => profiles.id),
  uploadedAt: timestamp("uploaded_at").defaultNow(),
}, (table) => [
  index("IDX_drms_uploads_org_month_year").on(table.organizationId, table.month, table.year),
]);

// Report originali Vodafone/Fastweb per la riconciliazione delle ricariche.
// Righe normalizzate conservate in JSONB, isolate per organizzazione/fornitore.
export const ricaricheAnalysisReports = pgTable("ricariche_analysis_reports", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }).notNull(),
  provider: varchar("provider").notNull(),
  fileName: varchar("file_name").notNull(),
  rows: jsonb("rows").notNull().default([]),
  rowCount: integer("row_count").notNull().default(0),
  periodFrom: varchar("period_from"),
  periodTo: varchar("period_to"),
  declaredPeriodFrom: varchar("declared_period_from"),
  declaredPeriodTo: varchar("declared_period_to"),
  uploadedBy: varchar("uploaded_by").references(() => profiles.id),
  uploadedAt: timestamp("uploaded_at").defaultNow().notNull(),
}, (table) => [
  index("IDX_ricariche_analysis_org_provider_date").on(table.organizationId, table.provider, table.uploadedAt),
]);

// Gestione DTS (Task #321): lead drive-to-store caricati da Excel, una riga
// per lead, deduplicati per (organization_id, lead_key) con upsert (re-upload
// = merge idempotente). `idVendita` aggancia la vendita BiSuite
// (`bisuite_sales.bisuite_id`) quando il DTS è scaricato in cassa.
export const dtsLeads = pgTable("dts_leads", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  leadKey: varchar("lead_key").notNull(),
  consulente: varchar("consulente").notNull().default(""),
  campagna: varchar("campagna").notNull().default(""),
  nominativo: varchar("nominativo").notNull().default(""),
  email: varchar("email").notNull().default(""),
  codiceFiscale: varchar("codice_fiscale").notNull().default(""),
  telefono: varchar("telefono").notNull().default(""),
  inCarico: varchar("in_carico").notNull().default(""),
  stato: varchar("stato").notNull().default(""),
  // Data del DTS in formato YYYY-MM-DD (null se assente nell'Excel).
  data: varchar("data"),
  idVendita: integer("id_vendita"),
  addettoVendita: varchar("addetto_vendita").notNull().default(""),
  origineLead: varchar("origine_lead").notNull().default(""),
  fileName: varchar("file_name").notNull().default(""),
  uploadedBy: varchar("uploaded_by").references(() => profiles.id),
  uploadedAt: timestamp("uploaded_at").defaultNow(),
}, (table) => [
  uniqueIndex("UQ_dts_leads_org_lead_key").on(table.organizationId, table.leadKey),
  index("IDX_dts_leads_org_data").on(table.organizationId, table.data),
]);

// Incentivazione interna (gare addetto, Task #170): configurazione per
// organizzazione e per mese/anno. `config` JSONB contiene sezioni, piste
// (tracks), categorie connettore Accessori/Servizi e festività override.
// Multi-config (Task #273): più configurazioni possono coesistere nello
// stesso org+mese+anno, distinte per `name` (unique per periodo). Le
// righe pre-esistenti ricevono il nome di default "Gara".
export const incentivazioneConfig = pgTable("incentivazione_config", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  month: integer("month").notNull(),
  year: integer("year").notNull(),
  name: varchar("name").notNull().default("Gara"),
  config: jsonb("config").notNull().default({}),
  updatedBy: varchar("updated_by").references(() => profiles.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("IDX_incentivazione_config_org_month_year").on(table.organizationId, table.month, table.year),
  uniqueIndex("UQ_incentivazione_config_org_month_year_name").on(table.organizationId, table.month, table.year, table.name),
]);

// Incentivazione interna: valenze caricate da Excel per sezione e mese/anno.
// `rows` JSONB = [{ name, <trackId>: number|null, ... }]. Una riga per addetto.
export const incentivazioneValenze = pgTable("incentivazione_valenze", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  month: integer("month").notNull(),
  year: integer("year").notNull(),
  sectionId: varchar("section_id").notNull(),
  fileName: varchar("file_name").notNull(),
  rows: jsonb("rows").notNull().default([]),
  uploadedBy: varchar("uploaded_by").references(() => profiles.id),
  uploadedAt: timestamp("uploaded_at").defaultNow(),
}, (table) => [
  index("IDX_incentivazione_valenze_org_month_year").on(table.organizationId, table.month, table.year),
  uniqueIndex("UQ_incentivazione_valenze_org_month_year_section").on(table.organizationId, table.month, table.year, table.sectionId),
]);

// === Controllo di Gestione ===
// Anagrafica Ragioni Sociali (per organizzazione). Le altre anagrafiche
// (categorie, fornitori, PDV) sono scoped per (organizationId, ragioneSociale).
export const cdgRagioniSociali = pgTable("cdg_ragioni_sociali", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  nome: varchar("nome").notNull(),
  partitaIva: varchar("partita_iva"),
  note: text("note"),
  // Task #345: questa tabella è il REGISTRO canonico delle RS. Ogni RS
  // referenziata dalle tabelle CdG ha una riga qui (anchor con id stabile).
  //   'manuale' = creata dall'utente (CRUD Anagrafiche / struttura), visibile
  //               come voce manuale nella lista unificata;
  //   'auto'    = anchor creato automaticamente per una RS ereditata da
  //               organization_config.puntiVendita (solo portatore di id,
  //               NON mostrato come voce manuale).
  origine: varchar("origine").notNull().default("manuale"),
  // Task #367: alias della RS (varianti di nome della stessa azienda, es.
  // "CMS Evo S.R.L" per "CMS Evolution Srl"). Risolti SOLO in lettura tramite
  // shared/ragioneSociale.ts: i dati storici non vengono mai riscritti.
  alias: text("alias").array().notNull().default(sql`ARRAY[]::text[]`),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("IDX_cdg_rs_org").on(t.organizationId),
  uniqueIndex("UQ_cdg_rs_org_nome").on(t.organizationId, t.nome),
]);

// === Plafond ricariche per Ragione Sociale (Task #537) ===
// Registro APPEND-ONLY delle operazioni amministrative sul plafond ricariche:
//   'aggiungi' = somma un importo al saldo corrente;
//   'imposta'  = fissa un nuovo saldo assoluto in quell'istante.
// Il saldo NON è un contatore decrementato: viene sempre DERIVATO in lettura da
// queste operazioni + il consumo (articoli RICARICHE non annullati) calcolato
// dalle vendite BiSuite. Così le risincronizzazioni ripetute, gli annullamenti
// e i riallineamenti non possono mai produrre doppie sottrazioni.
// `consumoCutoff` (solo per 'imposta') è l'istante in wall-time italiano — la
// stessa convenzione di bisuite_sales.data_vendita — da cui ripartire a
// contare il consumo: le vendite precedenti sono già "assorbite" nel saldo
// impostato.
export const plafondRicaricheOps = pgTable("plafond_ricariche_ops", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  // Anchor stabile della RS nel registro canonico (cdg_ragioni_sociali).
  // Task #544: nullable — per le operazioni per codice dealer la RS è solo
  // descrittiva; resta valorizzata quando derivabile (o per le op legacy).
  ragioneSocialeId: varchar("ragione_sociale_id").references(() => cdgRagioniSociali.id),
  // Task #544 — chiave contabile del plafond: il codice dealer ("8 miliardi")
  // a cui il plafond appartiene. Più codici POS possono condividere lo stesso
  // dealer; la stessa RS può contenere dealer diversi con saldi separati.
  // NULL = operazione legacy per RS (pre-dealer), attribuita in lettura al
  // dealer quando la RS mappa su UN solo dealer, altrimenti "da assegnare".
  codiceDealer: varchar("codice_dealer"),
  // 'aggiungi' | 'imposta'
  tipo: varchar("tipo").notNull(),
  importo: numeric("importo", { precision: 14, scale: 2 }).notNull(),
  saldoPrima: numeric("saldo_prima", { precision: 14, scale: 2 }).notNull(),
  saldoDopo: numeric("saldo_dopo", { precision: 14, scale: 2 }).notNull(),
  // Wall-time italiano (come data_vendita); valorizzato solo per 'imposta'.
  consumoCutoff: timestamp("consumo_cutoff"),
  createdBy: varchar("created_by"),
  createdByName: varchar("created_by_name"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("IDX_plafond_ric_org").on(t.organizationId),
  index("IDX_plafond_ric_org_rs").on(t.organizationId, t.ragioneSocialeId),
]);

export type PlafondRicaricheOp = typeof plafondRicaricheOps.$inferSelect;
export type InsertPlafondRicaricheOp = typeof plafondRicaricheOps.$inferInsert;

// Categorie multi-RS: una categoria può essere associata a più Ragioni Sociali.
// `ragioneSociale` è la colonna legacy (back-compat), `ragioniSociali` è la
// lista canonica (validata server-side: min 1 elemento per insert).
export const cdgCategorie = pgTable("cdg_categorie", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  ragioneSociale: varchar("ragione_sociale"),
  ragioniSociali: text("ragioni_sociali").array().notNull().default(sql`ARRAY[]::text[]`),
  // Task #345: riferimento canonico per ID alle RS (cdg_ragioni_sociali.id).
  // `ragioniSociali` (nomi) resta come cache denormalizzata/back-compat: in
  // lettura i nomi vengono risolti dagli id.
  ragioneSocialeIds: text("ragione_sociale_ids").array().notNull().default(sql`ARRAY[]::text[]`),
  nome: varchar("nome").notNull(),
  colore: varchar("colore"),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("IDX_cdg_cat_org").on(t.organizationId),
  uniqueIndex("UQ_cdg_cat_org_nome").on(t.organizationId, t.nome),
]);

export const cdgFornitori = pgTable("cdg_fornitori", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  ragioneSociale: varchar("ragione_sociale"),
  ragioniSociali: text("ragioni_sociali").array().notNull().default(sql`ARRAY[]::text[]`),
  // Task #345: riferimento canonico per ID (vedi cdg_categorie).
  ragioneSocialeIds: text("ragione_sociale_ids").array().notNull().default(sql`ARRAY[]::text[]`),
  nome: varchar("nome").notNull(),
  partitaIva: varchar("partita_iva"),
  note: text("note"),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("IDX_cdg_forn_org").on(t.organizationId),
  uniqueIndex("UQ_cdg_forn_org_nome").on(t.organizationId, t.nome),
]);

// PDV manuali per Controllo di Gestione: tabella separata dai PDV ereditati
// da `organization_config.puntiVendita`. Permettono di registrare punti
// vendita ad-hoc usati solo per imputare spese (es. magazzini, sedi, PDV non
// ancora configurati a livello org). `codice` è univoco per (org, rs) e
// viene usato come `cdgSpese.pdvCodice` esattamente come quelli ereditati.
export const cdgPdvManuali = pgTable("cdg_pdv_manuali", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  ragioneSociale: varchar("ragione_sociale").notNull(),
  // Task #345: riferimento canonico per ID alla RS (nome risolto in lettura).
  ragioneSocialeId: varchar("ragione_sociale_id").references(() => cdgRagioniSociali.id, { onDelete: 'set null' }),
  codice: varchar("codice").notNull(),
  nome: varchar("nome").notNull(),
  indirizzo: text("indirizzo"),
  note: text("note"),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("IDX_cdg_pdv_manuali_org_rs").on(t.organizationId, t.ragioneSociale),
  uniqueIndex("UQ_cdg_pdv_manuali_org_rs_codice").on(t.organizationId, t.ragioneSociale, t.codice),
]);

// Spese: doppia data (pagamento per cassa, competenza per accrual).
// meseCompetenza è "YYYY-MM" per facilitare aggregazioni mensili.
// Nota: la vecchia tabella `cdg_pdv` e la colonna `cdg_spese.pdv_id` sono
// state droppate (Task #71). I PDV sono ora un mix:
//  - ereditati read-only da `organization_config.puntiVendita`
//  - manuali in `cdg_pdv_manuali` (CRUD da Anagrafiche → PDV)
// Entrambi referenziati da `pdvCodice`.
export const cdgSpese = pgTable("cdg_spese", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id).notNull(),
  ragioneSociale: varchar("ragione_sociale").notNull(),
  // Task #345: riferimento canonico per ID alla RS (nome risolto in lettura).
  ragioneSocialeId: varchar("ragione_sociale_id").references(() => cdgRagioniSociali.id, { onDelete: 'set null' }),
  categoriaId: varchar("categoria_id").references(() => cdgCategorie.id, { onDelete: 'set null' }),
  fornitoreId: varchar("fornitore_id").references(() => cdgFornitori.id, { onDelete: 'set null' }),
  pdvCodice: varchar("pdv_codice"),
  descrizione: varchar("descrizione").notNull(),
  // Imponibile (€) e aliquota IVA (% — 0/4/5/10/22 o custom). `iva` è derivata
  // server-side da imponibile*aliquota/100. `importo` resta = imponibile+iva
  // (totale fattura) per backward compat con dashboard, filtri e export.
  imponibile: numeric("imponibile", { precision: 14, scale: 2 }),
  aliquotaIva: numeric("aliquota_iva", { precision: 5, scale: 2 }),
  iva: numeric("iva", { precision: 14, scale: 2 }),
  importo: numeric("importo", { precision: 14, scale: 2 }).notNull(),
  dataPagamento: date("data_pagamento").notNull(),
  meseCompetenza: varchar("mese_competenza", { length: 7 }).notNull(),
  metodoPagamento: varchar("metodo_pagamento"),
  // Ricorrenza mensile: quando `ricorrente=true`, alla creazione il backend
  // genera N copie indipendenti — una per ogni mese successivo fino a
  // `dataFineRicorrenza` inclusa. Ogni copia mantiene flag e scadenza per
  // evidenza in UI; le copie non sono "linkate" alla master (modifiche e
  // delete sono per riga singola).
  ricorrente: boolean("ricorrente").notNull().default(false),
  // 'mensile' | 'annuale' (null se una tantum)
  periodicita: varchar("periodicita", { length: 16 }),
  // Sfasamento cassa vs competenza in MESI (0..3): la dataPagamento di
  // ogni occorrenza viene calcolata come (meseCompetenza + offset, giornoPagamento).
  cashFlowOffsetMesi: integer("cash_flow_offset_mesi").notNull().default(0),
  dataInizioRicorrenza: date("data_inizio_ricorrenza"),
  dataFineRicorrenza: date("data_fine_ricorrenza"),
  // Id di gruppo che lega master + cloni di una stessa ricorrenza: permette
  // di applicare una modifica a TUTTE le occorrenze del periodo. Backfillato
  // al boot per le ricorrenze storiche (raggruppate per campi identici).
  ricorrenzaId: varchar("ricorrenza_id"),
  allegatoPath: varchar("allegato_path"),
  allegatoNome: varchar("allegato_nome"),
  allegatoMime: varchar("allegato_mime"),
  note: text("note"),
  createdBy: varchar("created_by").references(() => profiles.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("IDX_cdg_spese_org_rs").on(t.organizationId, t.ragioneSociale),
  index("IDX_cdg_spese_competenza").on(t.organizationId, t.meseCompetenza),
  index("IDX_cdg_spese_pagamento").on(t.organizationId, t.dataPagamento),
]);

// Notifiche di sync BiSuite (push agli admin)
// Una riga per ogni org che lo scheduler notturno chiude come `partial`
// (alcuni mesi mancanti) o `failed` (errore fatale a livello di org).
// La pagina Vendite BiSuite legge le righe non lette per mostrarle in
// un campanellino in navbar.
export const bisuiteSyncNotifications = pgTable("bisuite_sync_notifications", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }).notNull(),
  status: varchar("status").notNull(),
  failedMonths: jsonb("failed_months").$type<string[]>().default([]),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  readAt: timestamp("read_at"),
}, (t) => [
  index("IDX_bisuite_notif_org_unread").on(t.organizationId, t.readAt),
]);

export type BisuiteSyncNotification = typeof bisuiteSyncNotifications.$inferSelect;
export type InsertBisuiteSyncNotification = typeof bisuiteSyncNotifications.$inferInsert;

// Marker persistito di un "Esita da DRMS" in corso (Customer Journey): una
// riga per org finché il run (o la sua coda coalizzata) non termina. Se il
// processo viene riavviato a metà run (pm2/deploy) la riga sopravvive: al
// boot il server avvisa gli admin e rilancia il ricalcolo, e nel frattempo
// GET /api/customer-journeys/drms-status continua a rispondere
// outcomeRunning=true (lo stato in memoria del runner sarebbe vuoto).
export const cjDrmsOutcomeRuns = pgTable("cj_drms_outcome_runs", {
  organizationId: varchar("organization_id").primaryKey().references(() => organizations.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(),
  startedAt: timestamp("started_at").defaultNow().notNull(),
});

export type CjDrmsOutcomeRun = typeof cjDrmsOutcomeRuns.$inferSelect;

// FinPlan Studio data (per-organization snapshot of the embedded
// HTML tool: una riga per org, blob JSONB opaco lato server).
export const finplanData = pgTable("finplan_data", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }).notNull().unique(),
  data: jsonb("data").default({}),
  updatedBy: varchar("updated_by").references(() => profiles.id),
  updatedAt: timestamp("updated_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
});

export type FinplanData = typeof finplanData.$inferSelect;
export type InsertFinplanData = typeof finplanData.$inferInsert;

// Password reset tokens
export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  email: varchar("email").notNull(),
  token: varchar("token").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Relations
export const organizationsRelations = relations(organizations, ({ many }) => ({
  profiles: many(profiles),
  preventivi: many(preventivi),
}));

export const profilesRelations = relations(profiles, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [profiles.organizationId],
    references: [organizations.id],
  }),
  preventivi: many(preventivi),
}));

export const preventiviRelations = relations(preventivi, ({ one }) => ({
  organization: one(organizations, {
    fields: [preventivi.organizationId],
    references: [organizations.id],
  }),
  creator: one(profiles, {
    fields: [preventivi.createdBy],
    references: [profiles.id],
  }),
}));

// Types
export type Organization = typeof organizations.$inferSelect;
export type Profile = typeof profiles.$inferSelect;
export type Preventivo = typeof preventivi.$inferSelect;
export type OrganizationConfig = typeof organizationConfig.$inferSelect;

export type InsertOrganization = typeof organizations.$inferInsert;

// Brand (operatori telefonici, Task #277)
export type Brand = typeof brands.$inferSelect;
export const insertBrandSchema = createInsertSchema(brands).omit({ id: true, createdAt: true }).extend({
  name: z.string().trim().min(2, "Il nome brand deve avere almeno 2 caratteri").max(100),
});
export type InsertBrand = z.infer<typeof insertBrandSchema>;
export type OrganizationBrand = typeof organizationBrands.$inferSelect;
export type InsertProfile = typeof profiles.$inferInsert;
export type InsertPreventivo = typeof preventivi.$inferInsert;

export type PdvConfiguration = typeof pdvConfigurations.$inferSelect;
export type InsertPdvConfiguration = typeof pdvConfigurations.$inferInsert;
export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;
export type SystemConfig = typeof systemConfig.$inferSelect;
export type BisuiteSale = typeof bisuiteSales.$inferSelect;
export type InsertBisuiteSale = typeof bisuiteSales.$inferInsert;

export type CustomerJourney = typeof customerJourneys.$inferSelect;
export type InsertCustomerJourney = typeof customerJourneys.$inferInsert;
export const insertCustomerJourneySchema = createInsertSchema(customerJourneys).omit({
  id: true, createdAt: true, updatedAt: true,
});

export type CustomerJourneyItem = typeof customerJourneyItems.$inferSelect;
export type InsertCustomerJourneyItem = typeof customerJourneyItems.$inferInsert;
export const insertCustomerJourneyItemSchema = createInsertSchema(customerJourneyItems).omit({
  id: true, createdAt: true, updatedAt: true,
});

// Stati OPERATIVI di un contratto CJ (avanzamento, manuale/BiSuite).
export const CJ_ITEM_STATES = [
  "inserito", "in_lavorazione", "attivato", "ko",
] as const;
export type CjItemState = (typeof CJ_ITEM_STATES)[number];

// Stati ECONOMICI di un contratto CJ (esito del compenso, dal DRMS o manuale).
// NULL = nessun esito.
export const CJ_ECONOMIC_STATES = [
  "pagato", "annullato", "stornato", "riaccreditato",
] as const;
export type CjEconomicState = (typeof CJ_ECONOMIC_STATES)[number];

export const CJ_DRIVERS = [
  "mobile", "fisso", "energia", "assicurazioni", "telefono", "protetti",
] as const;
export type CjDriver = (typeof CJ_DRIVERS)[number];

export type GaraConfig = typeof garaConfig.$inferSelect;
export type InsertGaraConfig = typeof garaConfig.$inferInsert;

export type DrmsUpload = typeof drmsUploads.$inferSelect;
export type InsertDrmsUpload = typeof drmsUploads.$inferInsert;
export type RicaricheAnalysisReport = typeof ricaricheAnalysisReports.$inferSelect;
export type InsertRicaricheAnalysisReport = typeof ricaricheAnalysisReports.$inferInsert;

export type TelegramReportSend = typeof telegramReportSends.$inferSelect;
export type DtsLeadRow = typeof dtsLeads.$inferSelect;
export type InsertDtsLeadRow = typeof dtsLeads.$inferInsert;

export type IncentivazioneConfigRow = typeof incentivazioneConfig.$inferSelect;
export type InsertIncentivazioneConfigRow = typeof incentivazioneConfig.$inferInsert;
export type IncentivazioneValenze = typeof incentivazioneValenze.$inferSelect;
export type InsertIncentivazioneValenze = typeof incentivazioneValenze.$inferInsert;

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

// === Controllo di Gestione types ===
export type CdgRagioneSociale = typeof cdgRagioniSociali.$inferSelect;
export type InsertCdgRagioneSociale = typeof cdgRagioniSociali.$inferInsert;
export type CdgCategoria = typeof cdgCategorie.$inferSelect;
export type InsertCdgCategoria = typeof cdgCategorie.$inferInsert;
export type CdgFornitore = typeof cdgFornitori.$inferSelect;
export type InsertCdgFornitore = typeof cdgFornitori.$inferInsert;
export type CdgSpesa = typeof cdgSpese.$inferSelect;
export type InsertCdgSpesa = typeof cdgSpese.$inferInsert;
export type CdgPdvManuale = typeof cdgPdvManuali.$inferSelect;
export type InsertCdgPdvManuale = typeof cdgPdvManuali.$inferInsert;

export const insertCdgRagioneSocialeSchema = createInsertSchema(cdgRagioniSociali).omit({ id: true, createdAt: true, organizationId: true, origine: true });
export const insertCdgPdvManualeSchema = createInsertSchema(cdgPdvManuali)
  .omit({ id: true, createdAt: true, organizationId: true, ragioneSocialeId: true })
  .extend({
    ragioneSociale: z.string().trim().min(1, "Ragione Sociale obbligatoria"),
    codice: z.string().trim().min(1, "Codice obbligatorio"),
    nome: z.string().trim().min(1, "Nome obbligatorio"),
    indirizzo: z.string().optional().nullable(),
    note: z.string().optional().nullable(),
  });
// Categorie/Fornitori sono multi-RS: `ragioniSociali` è obbligatorio (min 1).
// `ragioneSociale` legacy resta opzionale per back-compat in lettura/insert ma
// è ignorato in scrittura dalla UI nuova.
export const insertCdgCategoriaSchema = createInsertSchema(cdgCategorie)
  .omit({ id: true, createdAt: true, organizationId: true, ragioneSocialeIds: true })
  .extend({
    ragioneSociale: z.string().optional().nullable(),
    ragioniSociali: z.array(z.string().min(1)).min(1, "Seleziona almeno una Ragione Sociale"),
  });
export const insertCdgFornitoreSchema = createInsertSchema(cdgFornitori)
  .omit({ id: true, createdAt: true, organizationId: true, ragioneSocialeIds: true })
  .extend({
    ragioneSociale: z.string().optional().nullable(),
    ragioniSociali: z.array(z.string().min(1)).min(1, "Seleziona almeno una Ragione Sociale"),
  });
// Importo, imponibile e iva sono accettati come string|number (front invia
// string formattata). Server ricalcola sempre iva e importo da imponibile +
// aliquotaIva quando entrambi sono presenti, per garantire coerenza.
const numericString = z.union([z.string(), z.number()])
  .transform((v) => typeof v === 'number' ? v.toString() : v);
export const insertCdgSpesaSchema = createInsertSchema(cdgSpese).omit({
  id: true, createdAt: true, updatedAt: true, organizationId: true, createdBy: true,
  allegatoPath: true, allegatoNome: true, allegatoMime: true, ragioneSocialeId: true,
}).extend({
  importo: numericString.optional(),
  imponibile: numericString.optional().nullable(),
  aliquotaIva: numericString.optional().nullable(),
  iva: numericString.optional().nullable(),
  meseCompetenza: z.string().regex(/^\d{4}-\d{2}$/, "Formato YYYY-MM richiesto"),
  ricorrente: z.boolean().optional(),
  periodicita: z.enum(["mensile", "annuale"]).optional().nullable(),
  cashFlowOffsetMesi: z.number().int().min(0).max(3).optional(),
  dataInizioRicorrenza: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Formato YYYY-MM-DD richiesto").optional().nullable(),
  dataFineRicorrenza: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Formato YYYY-MM-DD richiesto").optional().nullable(),
  allegatoBase64: z.string().optional(),
  allegatoNome: z.string().optional(),
  allegatoMime: z.string().optional(),
});
