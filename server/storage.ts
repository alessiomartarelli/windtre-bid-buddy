import { db } from "./db";
import { profiles, organizations, brands, organizationBrands, type Brand, type InsertBrand, preventivi, organizationConfig, organizationConfigHistory, type OrganizationConfigHistory, passwordResetTokens, pdvConfigurations, systemConfig, bisuiteSales, garaConfig, garaConfigHistory, type GaraConfigHistory, telegramReportSends, drmsUploads, ricaricheAnalysisReports, dtsLeads, incentivazioneConfig, incentivazioneValenze, bisuiteSyncNotifications, cjDrmsOutcomeRuns, type CjDrmsOutcomeRun, finplanData, customerJourneys, customerJourneyItems, plafondRicaricheOps, type PlafondRicaricheOp, type InsertPlafondRicaricheOp, type Profile, type Organization, type Preventivo, type OrganizationConfig, type PasswordResetToken, type PdvConfiguration, type InsertPdvConfiguration, type InsertProfile, type InsertOrganization, type InsertPreventivo, type SystemConfig, type BisuiteSale, type InsertBisuiteSale, type GaraConfig, type DrmsUpload, type InsertDrmsUpload, type RicaricheAnalysisReport, type InsertRicaricheAnalysisReport, type DtsLeadRow, type InsertDtsLeadRow, type IncentivazioneConfigRow, type IncentivazioneValenze, type InsertIncentivazioneValenze, type BisuiteSyncNotification, type InsertBisuiteSyncNotification, type FinplanData, type CustomerJourney, type CustomerJourneyItem, type InsertCustomerJourneyItem, type CjItemState, type CjEconomicState, type CjDriver, CJ_ECONOMIC_STATES } from "@shared/schema";
import { eq, desc, asc, and, isNull, isNotNull, lt, gt, gte, lte, inArray, sql } from "drizzle-orm";
import { MOBILE_CATEGORIES, CJ_NO_DESTINATION_FILTER_VALUE, driverFromCategory, isCjMobileEligible, cjT0Month, energiaSubtype, parseVenditaInfo, summarizeDrivers, summarizeDriversWithPhase, suggestRagioneSocialeFromEmail, type CjDriverSummary, type CjReportRow, type CjJourneyFacets, type CjReconcileResult } from "@shared/customerJourney";
import { computeDrmsOutcomes, applyOutcomeToState, DRMS_OUTCOME_FIELD_KEYS, type DrmsOutcomeRow, type DrmsOutcomeItem, type DrmsOutcomeSummary } from "@shared/customerJourneyDrms";
import type { CjCohortData, CjCohortRow } from "@shared/customerJourneyCohorts";
import { CJ_PRESUMED_PAID_DRIVERS } from "@shared/customerJourney";
import { paginateCjMobileSources, reconcileCjMobile, type CjMobileSource, type CjSimDiagnosticPage } from "@shared/customerJourneyDiagnostics";
import { buildGettoneJourneys, filterGettoneByInsertDate, filterGettoneByDate, filterGettoneJourneysByFilters, type CjListFilters } from "@shared/customerJourney";
import { createHash } from "node:crypto";
import { CjSimDiagnosticCache } from "./cjSimDiagnosticCache";
import { extractPdvDestinazione } from "../shared/pdvView";
import { syncDwAfterDeletedDates, syncDwForSales } from "./bisuiteDataWarehouse";
import { bisuiteSyncMonths, dwDailySummary } from "@shared/schema";

// Esecutore DB: `db` oppure la transazione corrente (`db.transaction(tx => ...)`).
type DbExecutor = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Data trigger di default della customer journey: una CJ si apre solo per
// nuove attivazioni di pista mobile a partire da questa data (Task #158).
// È sovrascrivibile per organizzazione tramite la config
// (`config.customerJourneyTriggerDate`, Task #167); qui resta il fallback.
// Retention dello storico struttura RS/PDV (Task #339): quante versioni
// precedenti di puntiVendita/ragioniSociali tenere per organizzazione.
export const ORG_CONFIG_HISTORY_RETENTION = 20;
export const GARA_CONFIG_HISTORY_RETENTION = 20;

export const CJ_DEFAULT_TRIGGER_DATE = new Date("2026-07-01T00:00:00.000Z");

// Converte una data trigger in stringa "YYYY-MM-DD" (UTC) per la UI/API.
export function formatCjTriggerDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// Parsa una data trigger memorizzata in config. Accetta "YYYY-MM-DD" o un
// timestamp ISO completo; ritorna null se non valida/assente.
function parseCjTriggerDate(raw: unknown): Date | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const v = raw.trim();
  const d = new Date(v.length === 10 ? `${v}T00:00:00.000Z` : v);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Upload DRMS "legacy" (senza campi di esito) arricchito con i metadati
// utili all'utente per capire QUALE file ricaricare.
export type CjDrmsLegacyUploadInfo = {
  uploadId: string;
  fileName: string;
  period: string;
  month: number;
  year: number;
  rows: number;
};

export type CjDrmsApplySummary = Omit<DrmsOutcomeSummary, "legacyUploads"> & {
  updated: number;
  mismatches: number;
  uploads: number;
  drmsRows: number;
  legacyUploads: CjDrmsLegacyUploadInfo[];
};

// Stato degli upload DRMS dell'org dal punto di vista dell'esito CJ
// (mostrato nella pagina Customer Journey senza caricare le righe).
export type CjDrmsStatus = {
  uploads: number;
  legacyUploads: CjDrmsLegacyUploadInfo[];
};

// Campi di dettaglio compilabili a mano su un item della customer journey
// (BiSuite non li fornisce in modo affidabile, Task #161). `dataAttivazione`
// è una data (o null per azzerare); gli altri sono stringhe (o null).
export type CjItemDetailsUpdate = {
  dataAttivazione?: Date | null;
  pdvDestinazione?: string | null;
  imei?: string | null;
  rata?: string | null;
};

export interface IStorage {
  // Profiles
  getProfile(id: string): Promise<Profile | undefined>;
  getProfileByEmail(email: string): Promise<Profile | undefined>;
  upsertProfile(profile: InsertProfile): Promise<Profile>;
  getProfilesByOrg(orgId: string): Promise<Profile[]>;
  updateProfile(id: string, updates: Partial<InsertProfile>): Promise<Profile>;
  deleteProfile(id: string): Promise<void>;

  // Organizations
  getOrganization(id: string): Promise<Organization | undefined>;
  getOrganizations(): Promise<Organization[]>;
  createOrganization(org: InsertOrganization): Promise<Organization>;
  updateOrganization(id: string, updates: Partial<InsertOrganization>): Promise<Organization>;
  deleteOrganization(id: string): Promise<void>;

  // Brands (operatori telefonici, Task #277)
  getBrands(): Promise<Brand[]>;
  getBrand(id: string): Promise<Brand | undefined>;
  getBrandByNameCi(name: string): Promise<Brand | undefined>;
  createBrand(brand: InsertBrand): Promise<Brand>;
  updateBrand(id: string, name: string): Promise<Brand>;
  deleteBrand(id: string): Promise<void>;
  getOrganizationBrandIds(orgId: string): Promise<string[]>;
  getOrganizationBrands(orgId: string): Promise<Brand[]>;
  getAllOrganizationBrandIds(): Promise<Record<string, string[]>>;
  setOrganizationBrands(orgId: string, brandIds: string[]): Promise<string[]>;
  countBrandAssociations(brandId: string): Promise<number>;

  // Preventivi
  getPreventivi(orgId: string): Promise<(Preventivo & { createdByName: string | null; createdByEmail: string | null })[]>;
  getPreventivo(id: string): Promise<Preventivo | undefined>;
  createPreventivo(prev: InsertPreventivo): Promise<Preventivo>;
  updatePreventivo(id: string, name: string, data: any): Promise<Preventivo>;
  deletePreventivo(id: string): Promise<void>;

  // Organization Config
  getOrgConfig(orgId: string): Promise<OrganizationConfig | undefined>;
  upsertOrgConfig(orgId: string, config: any, version: string, changedBy?: string | null): Promise<OrganizationConfig>;
  listOrgConfigHistory(orgId: string): Promise<OrganizationConfigHistory[]>;
  getOrgConfigHistoryEntry(id: string, orgId: string): Promise<OrganizationConfigHistory | undefined>;

  // PDV Configurations
  getPdvConfigurations(orgId: string): Promise<PdvConfiguration[]>;
  getPdvConfiguration(id: string): Promise<PdvConfiguration | undefined>;
  createPdvConfiguration(config: InsertPdvConfiguration): Promise<PdvConfiguration>;
  updatePdvConfiguration(id: string, name: string, config: any): Promise<PdvConfiguration>;
  deletePdvConfiguration(id: string): Promise<void>;

  // System Config (super admin defaults)
  getSystemConfig(key: string): Promise<SystemConfig | undefined>;
  getAllSystemConfigs(): Promise<SystemConfig[]>;
  upsertSystemConfig(key: string, config: any, updatedBy: string | null): Promise<SystemConfig>;
  deleteSystemConfig(key: string): Promise<void>;

  // BiSuite Sales
  upsertBisuiteSales(sales: InsertBisuiteSale[]): Promise<{ inserted: number; updated: number; total: number }>;
  getBisuiteSales(orgId: string, from?: Date, to?: Date, includeAnnullate?: boolean): Promise<BisuiteSale[]>;
  getBisuiteSalesByItalianMonth(orgId: string, year: number, month: number, includeAnnullate?: boolean): Promise<BisuiteSale[]>;
  getBisuiteSalesByItalianDateRange(orgId: string, fromYMD?: string, toYMD?: string, includeAnnullate?: boolean): Promise<BisuiteSale[]>;
  getBisuiteRechargeSalesByPhones(orgId: string, phones: string[]): Promise<BisuiteSale[]>;
  getBisuiteRechargeSalesPage(orgId: string, fromYMD: string, toYMD: string, page: number, pageSize: number): Promise<{ sales: BisuiteSale[]; hasMore: boolean }>;
  getBisuiteRechargeSalesSummary(orgId: string, fromYMD: string, toYMD: string): Promise<{
    articleCount: number;
    articleAmountCents: number;
    saleCount: number;
    saleAmountCents: number;
  }>;
  getBisuiteSale(id: string): Promise<BisuiteSale | undefined>;
  deleteBisuiteSalesByOrg(orgId: string): Promise<void>;
  reconcileBisuiteSales(orgId: string, fromYMD: string, toYMD: string, threshold: Date): Promise<{ deleted: number }>;

  // Telegram report sends (Task #332): dedup/recovery delle run schedulate
  getTelegramReportSentOrgIds(reportDate: string, timeLabel: string): Promise<Set<string>>;
  getTelegramReportSendLabels(reportDate: string): Promise<Map<string, Array<{ timeLabel: string; brandKey: string }>>>;
  recordTelegramReportSend(orgId: string, reportDate: string, timeLabel: string, brandKey?: string): Promise<void>;

  // Gara Config
  getGaraConfig(orgId: string, month: number, year: number): Promise<GaraConfig | undefined>;
  getGaraConfigById(id: string): Promise<GaraConfig | undefined>;
  createGaraConfig(orgId: string, month: number, year: number, name: string, config: Record<string, unknown>): Promise<GaraConfig>;
  updateGaraConfig(id: string, config: Record<string, unknown>, name?: string, changedBy?: string | null, expectedUpdatedAt?: Date): Promise<GaraConfig | undefined>;
  deleteGaraConfig(id: string): Promise<void>;
  listGaraConfigs(orgId: string, month: number, year: number): Promise<{ id: string; name: string | null; month: number; year: number; updatedAt: Date | null; createdAt: Date | null }[]>;
  listGaraConfigHistory(orgId: string): Promise<{ month: number; year: number; updatedAt: Date | null }[]>;

  // DRMS Uploads
  listDrmsUploads(orgId: string): Promise<Array<{ id: string; month: number; year: number; period: string; fileName: string; totaleImporto: string | null; righeCount: number; uploadedBy: string | null; uploadedAt: Date | null; hasOutcomeFields: boolean }>>;
  getCjDrmsStatus(orgId: string): Promise<CjDrmsStatus>;
  getDrmsUpload(id: string): Promise<DrmsUpload | undefined>;
  getDrmsUploadByPeriod(orgId: string, month: number, year: number): Promise<DrmsUpload | undefined>;
  createDrmsUpload(upload: InsertDrmsUpload): Promise<DrmsUpload>;
  deleteDrmsUploadsByPeriod(orgId: string, month: number, year: number): Promise<void>;
  deleteDrmsUpload(id: string): Promise<void>;

  // Analisi Ricariche: i report sono persistiti e isolati per org/provider.
  listRicaricheAnalysisReports(orgId: string, provider: string): Promise<RicaricheAnalysisReport[]>;
  getRicaricheAnalysisReport(id: string, orgId: string, provider: string): Promise<RicaricheAnalysisReport | undefined>;
  importRicaricheAnalysisReport(report: InsertRicaricheAnalysisReport): Promise<{
    report: RicaricheAnalysisReport | null;
    insertedCount: number;
    duplicatesSkipped: number;
    skippedTransactionIds: string[];
  }>;
  deleteRicaricheAnalysisReport(id: string, orgId: string): Promise<boolean>;
  setRicaricheAnalysisReportPeriod(id: string, orgId: string, provider: string, from: string | null, to: string | null): Promise<RicaricheAnalysisReport | undefined>;

  // Gestione DTS (Task #321)
  getDtsLeads(orgId: string): Promise<DtsLeadRow[]>;
  replaceDtsLeads(orgId: string, rows: InsertDtsLeadRow[]): Promise<number>;
  deleteDtsLeads(orgId: string): Promise<void>;

  // Incentivazione interna (gare addetto)
  getIncentivazioneConfig(orgId: string, month: number, year: number): Promise<IncentivazioneConfigRow | undefined>;
  upsertIncentivazioneConfig(orgId: string, month: number, year: number, config: Record<string, unknown>, updatedBy: string | null): Promise<IncentivazioneConfigRow>;
  listIncentivazioneConfigs(orgId: string, month?: number, year?: number): Promise<IncentivazioneConfigRow[]>;
  getIncentivazioneConfigById(orgId: string, id: string): Promise<IncentivazioneConfigRow | undefined>;
  createIncentivazioneConfig(orgId: string, month: number, year: number, name: string, config: Record<string, unknown>, updatedBy: string | null): Promise<IncentivazioneConfigRow>;
  updateIncentivazioneConfig(orgId: string, id: string, patch: { name?: string; config?: Record<string, unknown> }, updatedBy: string | null): Promise<IncentivazioneConfigRow | undefined>;
  deleteIncentivazioneConfig(orgId: string, id: string): Promise<void>;
  listIncentivazioneValenze(orgId: string, month: number, year: number): Promise<IncentivazioneValenze[]>;
  upsertIncentivazioneValenze(value: InsertIncentivazioneValenze): Promise<IncentivazioneValenze>;
  deleteIncentivazioneValenze(orgId: string, month: number, year: number, sectionId: string): Promise<void>;
  aggregateAccessoriServizi(orgId: string, fromYMD: string, toYMD: string, accCats: number[], servCats: number[]): Promise<Array<{ name: string; acc: number; serv: number }>>;
  getLastBisuiteSync(orgId: string): Promise<Date | null>;

  // Plafond ricariche per RS (Task #537)
  getRicaricheConsumoByRawRs(orgId: string, afterWallTime?: Date | null): Promise<Array<{ rs: string; consumo: number }>>;
  getRsForAddetti(orgId: string, addetti: string[]): Promise<string[]>;
  listPlafondRicaricheOps(orgId: string): Promise<PlafondRicaricheOp[]>;
  insertPlafondRicaricheOp(op: InsertPlafondRicaricheOp): Promise<PlafondRicaricheOp>;

  // Password Reset Tokens
  createPasswordResetToken(email: string, token: string, expiresAt: Date): Promise<PasswordResetToken>;
  getValidResetToken(token: string): Promise<PasswordResetToken | undefined>;
  markTokenUsed(token: string): Promise<void>;

  // FinPlan Data
  getFinplanData(orgId: string): Promise<FinplanData | undefined>;
  upsertFinplanData(orgId: string, data: any, updatedBy: string | null): Promise<FinplanData>;

  // Customer Journey (Task #158)
  listCustomerJourneys(orgId: string, addettiFilter?: string[] | null): Promise<CustomerJourney[]>;
  getCustomerJourney(id: string, orgId: string): Promise<CustomerJourney | undefined>;
  getCustomerJourneyItems(journeyId: string): Promise<CustomerJourneyItem[]>;
  getCustomerJourneyValues(journeyIds: string[]): Promise<Map<string, number>>;
  getCustomerJourneyItemFacets(orgId: string, journeyIds: string[], addettiFilter?: string[] | null): Promise<Map<string, CjJourneyFacets>>;
  getCustomerJourneyItemDestinations(orgId: string, journeyId: string, addettiFilter?: string[] | null): Promise<Map<string, string | null>>;
  getCustomerJourneyReportRows(orgId: string, addettiFilter?: string[] | null, readOnly?: boolean): Promise<CjReportRow[]>;
  getCustomerJourneyMobileSourceBatches(orgId: string, addettiFilter: string[] | null, from: string, to: string): AsyncIterable<CjMobileSource[]>;
  getCustomerJourneySimDiagnosticPage(orgId: string, addettiFilter: string[] | null, filters: CjListFilters, from: string, to: string, page: number, detail: boolean): Promise<CjSimDiagnosticPage>;
  getCustomerJourneyCohortRows(orgId: string, addettiFilter?: string[] | null): Promise<CjCohortData>;
  getCustomerJourneyItem(id: string, orgId: string): Promise<CustomerJourneyItem | undefined>;
  updateCustomerJourneyItemState(id: string, orgId: string, state: CjItemState, userId: string | null): Promise<CustomerJourneyItem>;
  updateCustomerJourneyItemEconomicState(id: string, orgId: string, state: CjEconomicState | null, userId: string | null): Promise<CustomerJourneyItem>;
  applyDrmsOutcomes(orgId: string): Promise<CjDrmsApplySummary>;
  migrateLegacyCustomerJourneyStates(): Promise<number>;
  setCustomerJourneyItemGettone(id: string, orgId: string, confirmed: boolean, userId: string | null): Promise<CustomerJourneyItem>;
  updateCustomerJourneyItemDetails(id: string, orgId: string, details: CjItemDetailsUpdate, userId: string | null): Promise<CustomerJourneyItem>;
  updateCustomerJourneyRagioneSociale(id: string, orgId: string, ragioneSociale: string | null): Promise<CustomerJourney | undefined>;
  getCustomerJourneyTriggerDate(orgId: string): Promise<Date>;
  setCustomerJourneyTriggerDate(orgId: string, date: string | null): Promise<Date>;
  reconcileCustomerJourneys(orgId: string): Promise<CjReconcileResult>;
  reconcileCustomerJourneysIfStale(orgId: string): Promise<{ reconciled: boolean }>;
  getCustomerJourneyReconciledAt(orgId: string): Promise<Date | null>;
  setCustomerJourneyReconciledAt(orgId: string, at: Date | null): Promise<void>;

  // Customer Journey: marker persistito "Esita da DRMS in corso" (una riga per org)
  markCjDrmsOutcomeRunStarted(orgId: string, reason: string): Promise<void>;
  clearCjDrmsOutcomeRun(orgId: string): Promise<void>;
  hasCjDrmsOutcomeRun(orgId: string): Promise<boolean>;
  listCjDrmsOutcomeRuns(): Promise<CjDrmsOutcomeRun[]>;

  // BiSuite Sync Notifications
  createBisuiteSyncNotification(notif: InsertBisuiteSyncNotification): Promise<BisuiteSyncNotification>;
  listBisuiteSyncNotifications(orgId: string, opts?: { unreadOnly?: boolean; limit?: number }): Promise<BisuiteSyncNotification[]>;
  countUnreadBisuiteSyncNotifications(orgId: string): Promise<number>;
  markBisuiteSyncNotificationRead(id: string, orgId: string): Promise<void>;
  markAllBisuiteSyncNotificationsRead(orgId: string): Promise<void>;
  deleteOldReadBisuiteSyncNotifications(olderThan: Date): Promise<{ deleted: number }>;
}

export class DatabaseStorage implements IStorage {
  // Profiles
  async getProfile(id: string): Promise<Profile | undefined> {
    const [profile] = await db.select().from(profiles).where(eq(profiles.id, id));
    return profile;
  }

  async getProfileByEmail(email: string): Promise<Profile | undefined> {
    const [profile] = await db.select().from(profiles).where(eq(profiles.email, email));
    return profile;
  }

  async upsertProfile(profile: InsertProfile): Promise<Profile> {
    const updateSet: any = {
      updatedAt: new Date(),
    };
    if (profile.email !== undefined) updateSet.email = profile.email;
    if (profile.fullName !== undefined) updateSet.fullName = profile.fullName;
    if (profile.profileImageUrl !== undefined) updateSet.profileImageUrl = profile.profileImageUrl;
    if (profile.passwordHash !== undefined) updateSet.passwordHash = profile.passwordHash;
    if (profile.role !== undefined) updateSet.role = profile.role;
    if (profile.organizationId !== undefined) updateSet.organizationId = profile.organizationId;

    const [result] = await db.insert(profiles)
      .values(profile)
      .onConflictDoUpdate({
        target: profiles.id,
        set: updateSet,
      })
      .returning();
    return result;
  }

  async getProfilesByOrg(orgId: string): Promise<Profile[]> {
    return await db.select().from(profiles).where(eq(profiles.organizationId, orgId));
  }

  async updateProfile(id: string, updates: Partial<InsertProfile>): Promise<Profile> {
    const [result] = await db.update(profiles)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(profiles.id, id))
      .returning();
    return result;
  }

  // Merge atomico delle preferenze UI (Task #407): usa l'operatore jsonb `||`
  // direttamente in SQL così due PATCH ravvicinate (es. tema + palette) non si
  // sovrascrivono a vicenda con un read-merge-write applicativo.
  async mergeUiPrefs(id: string, patch: Record<string, unknown>): Promise<Profile> {
    const [result] = await db.update(profiles)
      .set({
        uiPrefs: sql`COALESCE(${profiles.uiPrefs}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
        updatedAt: new Date(),
      } as any)
      .where(eq(profiles.id, id))
      .returning();
    return result;
  }

  async deleteProfile(id: string): Promise<void> {
    await db.delete(profiles).where(eq(profiles.id, id));
  }

  // Organizations
  async getOrganization(id: string): Promise<Organization | undefined> {
    const [org] = await db.select().from(organizations).where(eq(organizations.id, id));
    return org;
  }

  async getOrganizations(): Promise<Organization[]> {
    return await db.select().from(organizations).orderBy(desc(organizations.createdAt));
  }

  async createOrganization(org: InsertOrganization): Promise<Organization> {
    const [result] = await db.insert(organizations).values(org).returning();
    return result;
  }

  async updateOrganization(id: string, updates: Partial<InsertOrganization>): Promise<Organization> {
    const [result] = await db.update(organizations)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(organizations.id, id))
      .returning();
    return result;
  }

  async deleteOrganization(id: string): Promise<void> {
    await db.delete(organizations).where(eq(organizations.id, id));
  }

  // === Brands (operatori telefonici, Task #277) ===
  async getBrands(): Promise<Brand[]> {
    return await db.select().from(brands).orderBy(asc(brands.name));
  }

  async getBrand(id: string): Promise<Brand | undefined> {
    const [b] = await db.select().from(brands).where(eq(brands.id, id));
    return b;
  }

  // Lookup case-insensitive per garantire l'unicità del nome (es. "WindTre"
  // vs "windtre").
  async getBrandByNameCi(name: string): Promise<Brand | undefined> {
    const [b] = await db.select().from(brands)
      .where(sql`lower(${brands.name}) = lower(${name})`);
    return b;
  }

  async createBrand(brand: InsertBrand): Promise<Brand> {
    const [result] = await db.insert(brands).values(brand).returning();
    return result;
  }

  async updateBrand(id: string, name: string): Promise<Brand> {
    const [result] = await db.update(brands)
      .set({ name })
      .where(eq(brands.id, id))
      .returning();
    return result;
  }

  // Le associazioni org↔brand cadono in cascata (FK onDelete: cascade).
  async deleteBrand(id: string): Promise<void> {
    await db.delete(brands).where(eq(brands.id, id));
  }

  async getOrganizationBrandIds(orgId: string): Promise<string[]> {
    const rows = await db.select({ brandId: organizationBrands.brandId })
      .from(organizationBrands)
      .where(eq(organizationBrands.organizationId, orgId));
    return rows.map((r) => r.brandId);
  }

  async getOrganizationBrands(orgId: string): Promise<Brand[]> {
    const rows = await db.select({ brand: brands })
      .from(organizationBrands)
      .innerJoin(brands, eq(brands.id, organizationBrands.brandId))
      .where(eq(organizationBrands.organizationId, orgId))
      .orderBy(asc(brands.name));
    return rows.map((r) => r.brand);
  }

  // Mappa orgId -> brandIds per la lista del pannello super admin (una query).
  async getAllOrganizationBrandIds(): Promise<Record<string, string[]>> {
    const rows = await db.select({
      organizationId: organizationBrands.organizationId,
      brandId: organizationBrands.brandId,
    }).from(organizationBrands);
    const map: Record<string, string[]> = {};
    for (const r of rows) {
      (map[r.organizationId] ??= []).push(r.brandId);
    }
    return map;
  }

  // Sostituisce l'insieme dei brand associati a un'org (PUT semantics).
  async setOrganizationBrands(orgId: string, brandIds: string[]): Promise<string[]> {
    const unique = Array.from(new Set(brandIds));
    await db.transaction(async (tx) => {
      await tx.delete(organizationBrands)
        .where(eq(organizationBrands.organizationId, orgId));
      if (unique.length > 0) {
        await tx.insert(organizationBrands).values(
          unique.map((brandId) => ({ organizationId: orgId, brandId })),
        );
      }
    });
    return unique;
  }

  async countBrandAssociations(brandId: string): Promise<number> {
    const [row] = await db.select({ n: sql<number>`count(*)::int` })
      .from(organizationBrands)
      .where(eq(organizationBrands.brandId, brandId));
    return row?.n ?? 0;
  }

  // Preventivi
  async getPreventivi(orgId: string): Promise<(Preventivo & { createdByName: string | null; createdByEmail: string | null })[]> {
    const rows = await db.select({
      preventivo: preventivi,
      createdByName: profiles.fullName,
      createdByEmail: profiles.email,
    }).from(preventivi)
      .leftJoin(profiles, eq(profiles.id, preventivi.createdBy))
      .where(eq(preventivi.organizationId, orgId))
      .orderBy(desc(preventivi.updatedAt));
    return rows.map((r) => ({
      ...r.preventivo,
      createdByName: r.createdByName,
      createdByEmail: r.createdByEmail,
    }));
  }

  async getPreventivo(id: string): Promise<Preventivo | undefined> {
    const [prev] = await db.select().from(preventivi).where(eq(preventivi.id, id));
    return prev;
  }

  async createPreventivo(prev: InsertPreventivo): Promise<Preventivo> {
    const [result] = await db.insert(preventivi).values(prev).returning();
    return result;
  }

  async updatePreventivo(id: string, name: string, data: any): Promise<Preventivo> {
    const [result] = await db.update(preventivi)
      .set({ name, data, updatedAt: new Date() })
      .where(eq(preventivi.id, id))
      .returning();
    return result;
  }

  async deletePreventivo(id: string): Promise<void> {
    await db.delete(preventivi).where(eq(preventivi.id, id));
  }

  // Organization Config
  async getOrgConfig(orgId: string): Promise<OrganizationConfig | undefined> {
    const [config] = await db.select().from(organizationConfig)
      .where(eq(organizationConfig.organizationId, orgId));
    return config;
  }

  async upsertOrgConfig(orgId: string, config: any, version: string, changedBy?: string | null): Promise<OrganizationConfig> {
    // Backup automatico della struttura RS/PDV (Task #339): se l'upsert
    // cambia puntiVendita e/o ragioniSociali, archivia la versione
    // PRECEDENTE in organization_config_history prima di sovrascriverla.
    try {
      const [cur] = await db.select().from(organizationConfig)
        .where(eq(organizationConfig.organizationId, orgId));
      if (cur) {
        const curCfg = (cur.config as Record<string, unknown> | null) || {};
        const nextCfg = (config as Record<string, unknown> | null) || {};
        // Confronto insensibile all'ordine delle chiavi: jsonb di Postgres
        // riordina le chiavi degli oggetti, quindi JSON.stringify "naive"
        // darebbe falsi positivi (archiviazioni spurie) a ogni save.
        const stableSer = (v: unknown): string => {
          if (v === null || v === undefined) return "null";
          if (Array.isArray(v)) return `[${v.map(stableSer).join(",")}]`;
          if (typeof v === "object") {
            const o = v as Record<string, unknown>;
            return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableSer(o[k])}`).join(",")}}`;
          }
          return JSON.stringify(v);
        };
        const changed =
          stableSer(curCfg.puntiVendita) !== stableSer(nextCfg.puntiVendita) ||
          stableSer(curCfg.ragioniSociali) !== stableSer(nextCfg.ragioniSociali);
        if (changed) {
          await db.insert(organizationConfigHistory).values({
            organizationId: orgId,
            puntiVendita: curCfg.puntiVendita ?? null,
            ragioniSociali: curCfg.ragioniSociali ?? null,
            configVersion: cur.configVersion,
            changedBy: changedBy ?? null,
          });
          // Retention: tieni solo le ultime N versioni per org.
          await db.execute(sql`
            DELETE FROM organization_config_history
             WHERE organization_id = ${orgId}
               AND id NOT IN (
                 SELECT id FROM organization_config_history
                  WHERE organization_id = ${orgId}
                  ORDER BY created_at DESC, id DESC
                  LIMIT ${ORG_CONFIG_HISTORY_RETENTION}
               )
          `);
        }
      }
    } catch (e) {
      // Il backup non deve mai bloccare il salvataggio, ma l'errore va loggato.
      console.error(`[org-config-history] archive failed (org=${orgId}):`, e);
    }
    const [result] = await db.insert(organizationConfig)
      .values({
        organizationId: orgId,
        config,
        configVersion: version,
      })
      .onConflictDoUpdate({
        target: organizationConfig.organizationId,
        set: {
          config,
          configVersion: version,
          updatedAt: new Date(),
        },
      })
      .returning();
    return result;
  }

  // Storico struttura RS/PDV (Task #339)
  async listOrgConfigHistory(orgId: string): Promise<OrganizationConfigHistory[]> {
    return await db.select().from(organizationConfigHistory)
      .where(eq(organizationConfigHistory.organizationId, orgId))
      .orderBy(desc(organizationConfigHistory.createdAt), desc(organizationConfigHistory.id));
  }

  async getOrgConfigHistoryEntry(id: string, orgId: string): Promise<OrganizationConfigHistory | undefined> {
    const [row] = await db.select().from(organizationConfigHistory)
      .where(and(eq(organizationConfigHistory.id, id), eq(organizationConfigHistory.organizationId, orgId)));
    return row;
  }

  // PDV Configurations
  async getPdvConfigurations(orgId: string): Promise<PdvConfiguration[]> {
    return await db.select().from(pdvConfigurations)
      .where(eq(pdvConfigurations.organizationId, orgId))
      .orderBy(desc(pdvConfigurations.updatedAt));
  }

  async getPdvConfiguration(id: string): Promise<PdvConfiguration | undefined> {
    const [result] = await db.select().from(pdvConfigurations)
      .where(eq(pdvConfigurations.id, id));
    return result;
  }

  async createPdvConfiguration(config: InsertPdvConfiguration): Promise<PdvConfiguration> {
    const [result] = await db.insert(pdvConfigurations).values(config).returning();
    return result;
  }

  async updatePdvConfiguration(id: string, name: string, config: any): Promise<PdvConfiguration> {
    const [result] = await db.update(pdvConfigurations)
      .set({ name, config, updatedAt: new Date() })
      .where(eq(pdvConfigurations.id, id))
      .returning();
    return result;
  }

  async deletePdvConfiguration(id: string): Promise<void> {
    await db.delete(pdvConfigurations).where(eq(pdvConfigurations.id, id));
  }

  // System Config
  async getSystemConfig(key: string): Promise<SystemConfig | undefined> {
    const [config] = await db.select().from(systemConfig).where(eq(systemConfig.key, key));
    return config;
  }

  async getAllSystemConfigs(): Promise<SystemConfig[]> {
    return await db.select().from(systemConfig);
  }

  async upsertSystemConfig(key: string, config: any, updatedBy: string | null): Promise<SystemConfig> {
    const [result] = await db.insert(systemConfig)
      .values({ key, config, updatedBy })
      .onConflictDoUpdate({
        target: systemConfig.key,
        set: { config, updatedBy, updatedAt: new Date() },
      })
      .returning();
    return result;
  }

  async deleteSystemConfig(key: string): Promise<void> {
    await db.delete(systemConfig).where(eq(systemConfig.key, key));
  }

  // BiSuite Sales
  /**
   * Upsert non distruttivo basato sull'unique constraint
   * (organization_id, bisuite_id). Aggiorna i campi mutabili dei record già
   * presenti e inserisce quelli nuovi. Restituisce conteggi separati di
   * inseriti/aggiornati usando il trick `xmax = 0` di Postgres (xmax è 0
   * per le righe appena inserite, non-zero per quelle aggiornate via
   * ON CONFLICT DO UPDATE).
   *
   * IMPORTANTE: NON cancella nulla. Se la stessa coppia (org, bisuite_id)
   * compare più volte nello stesso batch tiene l'ultima occorrenza per
   * evitare l'errore Postgres "ON CONFLICT DO UPDATE command cannot affect
   * row a second time".
   */
  async upsertBisuiteSales(
    sales: InsertBisuiteSale[],
  ): Promise<{ inserted: number; updated: number; total: number }> {
    if (sales.length === 0) return { inserted: 0, updated: 0, total: 0 };

    // Dedup intra-batch su (orgId, bisuiteId): tiene l'ultima occorrenza
    const dedupMap = new Map<string, InsertBisuiteSale>();
    for (const s of sales) {
      const key = `${s.organizationId}::${s.bisuiteId}`;
      dedupMap.set(key, s);
    }
    const deduped = Array.from(dedupMap.values());

    let inserted = 0;
    let updated = 0;
    const BATCH = 500;
    for (let i = 0; i < deduped.length; i += BATCH) {
      const batch = deduped.slice(i, i + BATCH);
      const result = await db.insert(bisuiteSales)
        .values(batch)
        .onConflictDoUpdate({
          target: [bisuiteSales.organizationId, bisuiteSales.bisuiteId],
          set: {
            dataVendita: sql`excluded.data_vendita`,
            codicePos: sql`excluded.codice_pos`,
            nomeNegozio: sql`excluded.nome_negozio`,
            ragioneSociale: sql`excluded.ragione_sociale`,
            nomeAddetto: sql`excluded.nome_addetto`,
            nomeCliente: sql`excluded.nome_cliente`,
            totale: sql`excluded.totale`,
            stato: sql`excluded.stato`,
            categorieArticoli: sql`excluded.categorie_articoli`,
            rawData: sql`excluded.raw_data`,
            fetchedAt: sql`now()`,
            lastSeenAt: sql`now()`,
          },
        })
        .returning({
          id: bisuiteSales.id,
          organizationId: bisuiteSales.organizationId,
          bisuiteId: bisuiteSales.bisuiteId,
          dataVendita: bisuiteSales.dataVendita,
          codicePos: bisuiteSales.codicePos,
          nomeNegozio: bisuiteSales.nomeNegozio,
          ragioneSociale: bisuiteSales.ragioneSociale,
          nomeAddetto: bisuiteSales.nomeAddetto,
          nomeCliente: bisuiteSales.nomeCliente,
          totale: bisuiteSales.totale,
          stato: bisuiteSales.stato,
          rawData: bisuiteSales.rawData,
          wasInserted: sql<boolean>`(xmax = 0)`,
        });
      for (const row of result) {
        if (row.wasInserted) inserted++;
        else updated++;
      }
      if (result.length > 0) {
        await syncDwForSales(result);
      }
    }
    return { inserted, updated, total: inserted + updated };
  }

  async getBisuiteSales(orgId: string, from?: Date, to?: Date, includeAnnullate: boolean = false): Promise<BisuiteSale[]> {
    const conditions = [eq(bisuiteSales.organizationId, orgId)];
    if (from) conditions.push(gte(bisuiteSales.dataVendita, from));
    if (to) conditions.push(lte(bisuiteSales.dataVendita, to));
    if (!includeAnnullate) conditions.push(sql`upper(coalesce(trim(${bisuiteSales.stato}), '')) <> 'ANNULLATA'`);
    return await db.select().from(bisuiteSales)
      .where(and(...conditions))
      .orderBy(desc(bisuiteSales.dataVendita));
  }

  /**
   * Vendite filtrate per mese/anno italiano (Europe/Rome).
   * Le date BiSuite sono salvate come wall-time italiano in colonna `timestamp`
   * (senza fuso). Estraiamo anno/mese direttamente dalla colonna senza conversioni
   * di fuso, evitando lo slittamento ±2h dell'approccio basato su from/to.
   */
  async getBisuiteSalesByItalianMonth(orgId: string, year: number, month: number, includeAnnullate: boolean = false): Promise<BisuiteSale[]> {
    const conditions = [
      eq(bisuiteSales.organizationId, orgId),
      sql`extract(year from ${bisuiteSales.dataVendita}) = ${year}`,
      sql`extract(month from ${bisuiteSales.dataVendita}) = ${month}`,
    ];
    if (!includeAnnullate) conditions.push(sql`upper(coalesce(trim(${bisuiteSales.stato}), '')) <> 'ANNULLATA'`);
    return await db.select().from(bisuiteSales)
      .where(and(...conditions))
      .orderBy(desc(bisuiteSales.dataVendita));
  }

  /**
   * Vendite filtrate per intervallo di date italiane (YYYY-MM-DD inclusi).
   * Confronta direttamente la parte data della colonna wall-time italiano,
   * senza alcuna conversione di fuso orario o widening ±2h.
   */
  async getBisuiteSalesByItalianDateRange(orgId: string, fromYMD?: string, toYMD?: string, includeAnnullate: boolean = false): Promise<BisuiteSale[]> {
    const conditions = [eq(bisuiteSales.organizationId, orgId)];
    if (fromYMD) conditions.push(sql`${bisuiteSales.dataVendita}::date >= ${fromYMD}::date`);
    if (toYMD) conditions.push(sql`${bisuiteSales.dataVendita}::date <= ${toYMD}::date`);
    if (!includeAnnullate) conditions.push(sql`upper(coalesce(trim(${bisuiteSales.stato}), '')) <> 'ANNULLATA'`);
    return await db.select().from(bisuiteSales)
      .where(and(...conditions))
      .orderBy(desc(bisuiteSales.dataVendita));
  }

  async getBisuiteRechargeSalesByPhones(orgId: string, phones: string[]): Promise<BisuiteSale[]> {
    const uniquePhones = Array.from(new Set(phones.filter(phone => /^\d{8,15}$/.test(phone))));
    if (!uniquePhones.length) return [];
    // Phones are normalized digit strings, so the alternation is safe to use
    // against digits-only article JSON and also handles formatted/+39 values.
    const phonePattern = `(${uniquePhones.join("|")})`;
    return await db.select().from(bisuiteSales)
      .where(and(
        eq(bisuiteSales.organizationId, orgId),
        sql`upper(coalesce(trim(${bisuiteSales.stato}), '')) <> 'ANNULLATA'`,
        sql`EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(${bisuiteSales.rawData}->'articoli') = 'array'
              THEN ${bisuiteSales.rawData}->'articoli'
              ELSE '[]'::jsonb
            END
          ) AS article
          WHERE upper(trim(article->'categoria'->>'nome')) = 'RICARICHE'
            AND regexp_replace(article::text, '[^0-9]', '', 'g') ~ ${phonePattern}
        )`,
      ))
      .orderBy(desc(bisuiteSales.dataVendita), desc(bisuiteSales.id));
  }

  async getBisuiteRechargeSalesPage(
    orgId: string,
    fromYMD: string,
    toYMD: string,
    page: number,
    pageSize: number,
  ): Promise<{ sales: BisuiteSale[]; hasMore: boolean }> {
    const sales = await db.select().from(bisuiteSales)
      .where(and(
        eq(bisuiteSales.organizationId, orgId),
        sql`${bisuiteSales.dataVendita} >= ${fromYMD}::date`,
        sql`${bisuiteSales.dataVendita} < ${toYMD}::date + interval '1 day'`,
        sql`upper(coalesce(trim(${bisuiteSales.stato}), '')) <> 'ANNULLATA'`,
        sql`EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(${bisuiteSales.rawData}->'articoli') = 'array'
              THEN ${bisuiteSales.rawData}->'articoli'
              ELSE '[]'::jsonb
            END
          ) AS article
          WHERE upper(trim(article->'categoria'->>'nome')) = 'RICARICHE'
        )`,
      ))
      .orderBy(desc(bisuiteSales.dataVendita), desc(bisuiteSales.id))
      .limit(pageSize + 1)
      .offset(page * pageSize);
    return {
      sales: sales.slice(0, pageSize),
      hasMore: sales.length > pageSize,
    };
  }

  async getBisuiteRechargeSalesSummary(
    orgId: string,
    fromYMD: string,
    toYMD: string,
  ): Promise<{ articleCount: number; articleAmountCents: number; saleCount: number; saleAmountCents: number }> {
    const result = await db.execute(sql`
      WITH scoped_sales AS (
        SELECT s.id, s.raw_data
        FROM ${bisuiteSales} s
        WHERE s.organization_id = ${orgId}
          AND s.data_vendita >= ${fromYMD}::date
          AND s.data_vendita < ${toYMD}::date + interval '1 day'
          AND upper(coalesce(trim(s.stato), '')) <> 'ANNULLATA'
      ),
      recharge_articles AS (
        SELECT s.id AS sale_id,
          (
            coalesce(
              nullif(article.value->'dettaglio'->'prezzo', 'null'::jsonb),
              nullif(article.value->'dettaglio'->'importo', 'null'::jsonb),
              nullif(article.value->'prezzo', 'null'::jsonb)
            )
          ) #>> '{}' AS raw_amount
        FROM scoped_sales s
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE
            WHEN jsonb_typeof(s.raw_data->'articoli') = 'array' THEN s.raw_data->'articoli'
            ELSE '[]'::jsonb
          END
        ) AS article(value)
        WHERE upper(trim(article.value->'categoria'->>'nome')) = 'RICARICHE'
      ),
      compacted AS (
        SELECT sale_id, regexp_replace(coalesce(raw_amount, ''), '[^0-9,.-]', '', 'g') AS amount_text
        FROM recharge_articles
      ),
      normalized AS (
        SELECT sale_id,
          CASE
            WHEN strpos(amount_text, ',') > 0 AND strpos(amount_text, '.') > 0 THEN
              CASE
                WHEN strpos(reverse(amount_text), ',') < strpos(reverse(amount_text), '.') THEN
                  replace(replace(amount_text, '.', ''), ',', '.')
                ELSE replace(amount_text, ',', '')
              END
            WHEN strpos(amount_text, ',') > 0 THEN replace(amount_text, ',', '.')
            ELSE amount_text
          END AS amount_text
        FROM compacted
      ),
      parsed_amounts AS (
        SELECT sale_id,
          CASE
            WHEN amount_text ~ '^-?([0-9]+([.][0-9]*)?|[.][0-9]+)$'
              THEN floor(amount_text::double precision * 100 + 0.5)::bigint
            ELSE NULL
          END AS amount_cents
        FROM normalized
      ),
      sale_amounts AS (
        SELECT sale_id, sum(coalesce(amount_cents, 0)) AS total_cents
        FROM parsed_amounts
        GROUP BY sale_id
      )
      SELECT
        (count(*) FILTER (WHERE amount_cents > 0))::text AS article_count,
        coalesce(sum(amount_cents) FILTER (WHERE amount_cents > 0), 0)::text AS article_amount_cents,
        (SELECT count(*)::text FROM sale_amounts WHERE total_cents > 0) AS sale_count,
        coalesce((SELECT sum(total_cents)::text FROM sale_amounts WHERE total_cents > 0), '0') AS sale_amount_cents
      FROM parsed_amounts
    `);
    const rows = (result as unknown as { rows?: any[] }).rows ?? (result as unknown as any[]);
    const row = rows[0] ?? {};
    return {
      articleCount: Number(row.article_count ?? 0),
      articleAmountCents: Number(row.article_amount_cents ?? 0),
      saleCount: Number(row.sale_count ?? 0),
      saleAmountCents: Number(row.sale_amount_cents ?? 0),
    };
  }

  async getBisuiteSale(id: string): Promise<BisuiteSale | undefined> {
    const [result] = await db.select().from(bisuiteSales).where(eq(bisuiteSales.id, id));
    return result;
  }

  async deleteBisuiteSalesByOrg(orgId: string): Promise<void> {
    await db.delete(bisuiteSales).where(eq(bisuiteSales.organizationId, orgId));
    await db.delete(dwDailySummary).where(eq(dwDailySummary.organizationId, orgId));
    await db.delete(bisuiteSyncMonths).where(eq(bisuiteSyncMonths.organizationId, orgId));
  }

  /**
   * Reconcile: dopo aver completato la sync di un range, elimina i record
   * dell'org la cui `data_vendita` cade in [fromYMD..toYMD] (date italiane,
   * confronto su `::date`) e che NON sono stati toccati dalla sync corrente
   * (cioè `last_seen_at < threshold`). Serve a propagare le cancellazioni
   * o gli accorpamenti effettuati lato BiSuite alla nostra copia.
   * I record con `last_seen_at` NULL (legacy, pre-Task #104) sono trattati
   * come stale e quindi eliminabili se nel range.
   */
  async reconcileBisuiteSales(
    orgId: string,
    fromYMD: string,
    toYMD: string,
    threshold: Date,
  ): Promise<{ deleted: number }> {
    const result = await db.delete(bisuiteSales).where(and(
      eq(bisuiteSales.organizationId, orgId),
      sql`${bisuiteSales.dataVendita}::date >= ${fromYMD}::date`,
      sql`${bisuiteSales.dataVendita}::date <= ${toYMD}::date`,
      sql`(${bisuiteSales.lastSeenAt} IS NULL OR ${bisuiteSales.lastSeenAt} < ${threshold.toISOString()})`,
    )).returning({ id: bisuiteSales.id, dataVendita: bisuiteSales.dataVendita });
    if (result.length > 0) {
      await syncDwAfterDeletedDates(orgId, result.map((r) => r.dataVendita));
    }
    return { deleted: result.length };
  }

  // Telegram report sends (Task #332)
  async getTelegramReportSentOrgIds(reportDate: string, timeLabel: string): Promise<Set<string>> {
    const rows = await db.select({ orgId: telegramReportSends.organizationId })
      .from(telegramReportSends)
      .where(and(
        eq(telegramReportSends.reportDate, reportDate),
        eq(telegramReportSends.timeLabel, timeLabel),
      ));
    return new Set(rows.map((r) => r.orgId));
  }

  // Tutti gli invii del giorno, per il dedup per fascia logica (Task #334):
  // se un'org cambia orario a metà giornata, il label dell'invio già fatto
  // non coincide più con lo slot corrente ma la fascia sì. Con i report
  // separati per brand ogni invio porta anche la brandKey ('' = report
  // unico legacy): il dedup è per org+fascia+brand.
  async getTelegramReportSendLabels(
    reportDate: string,
  ): Promise<Map<string, Array<{ timeLabel: string; brandKey: string }>>> {
    const rows = await db.select({
      orgId: telegramReportSends.organizationId,
      timeLabel: telegramReportSends.timeLabel,
      brandKey: telegramReportSends.brandKey,
    })
      .from(telegramReportSends)
      .where(eq(telegramReportSends.reportDate, reportDate));
    const map = new Map<string, Array<{ timeLabel: string; brandKey: string }>>();
    for (const r of rows) {
      const list = map.get(r.orgId) ?? [];
      list.push({ timeLabel: r.timeLabel, brandKey: r.brandKey ?? "" });
      map.set(r.orgId, list);
    }
    return map;
  }

  async recordTelegramReportSend(
    orgId: string,
    reportDate: string,
    timeLabel: string,
    brandKey: string = "",
  ): Promise<void> {
    await db.insert(telegramReportSends)
      .values({ organizationId: orgId, reportDate, timeLabel, brandKey })
      .onConflictDoNothing();
  }

  // Gara Config
  // Serializer stabile (chiavi ordinate): jsonb di Postgres riordina le
  // chiavi, quindi un confronto JSON.stringify naive darebbe falsi positivi.
  private stableSerGara(v: unknown): string {
    if (v === null || v === undefined) return "null";
    if (Array.isArray(v)) return `[${v.map((x) => this.stableSerGara(x)).join(",")}]`;
    if (typeof v === "object") {
      const o = v as Record<string, unknown>;
      return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${this.stableSerGara(o[k])}`).join(",")}}`;
    }
    return JSON.stringify(v);
  }

  async getGaraConfig(orgId: string, month: number, year: number): Promise<GaraConfig | undefined> {
    const [result] = await db.select().from(garaConfig)
      .where(and(
        eq(garaConfig.organizationId, orgId),
        eq(garaConfig.month, month),
        eq(garaConfig.year, year),
      ))
      .orderBy(desc(garaConfig.updatedAt))
      .limit(1);
    return result;
  }

  async getGaraConfigById(id: string): Promise<GaraConfig | undefined> {
    const [result] = await db.select().from(garaConfig)
      .where(eq(garaConfig.id, id));
    return result;
  }

  async createGaraConfig(orgId: string, month: number, year: number, name: string, config: Record<string, unknown>): Promise<GaraConfig> {
    const [result] = await db.insert(garaConfig)
      .values({ organizationId: orgId, month, year, name, config })
      .returning();
    return result;
  }

  async updateGaraConfig(id: string, config: Record<string, unknown>, name?: string, changedBy?: string | null, expectedUpdatedAt?: Date): Promise<GaraConfig | undefined> {
    return db.transaction(async (tx) => {
      const [cur] = await tx.select().from(garaConfig).where(eq(garaConfig.id, id));
      if (!cur) return undefined;

      const nextUpdatedAt = new Date(Math.max(Date.now(), (cur.updatedAt?.getTime() ?? 0) + 1));
      const updates: Record<string, unknown> = { config, updatedAt: nextUpdatedAt };
      if (name !== undefined) updates.name = name;
      const predicate = expectedUpdatedAt
        ? and(
            eq(garaConfig.id, id),
            sql`date_trunc('milliseconds', ${garaConfig.updatedAt}) = date_trunc('milliseconds', ${expectedUpdatedAt}::timestamp)`,
          )
        : eq(garaConfig.id, id);
      const [result] = await tx.update(garaConfig)
        .set(updates)
        .where(predicate)
        .returning();
      if (!result) return undefined;

      const changed =
        this.stableSerGara(cur.config) !== this.stableSerGara(config) ||
        (name !== undefined && name !== cur.name);
      if (changed) {
        await tx.insert(garaConfigHistory).values({
          organizationId: cur.organizationId,
          garaConfigId: cur.id,
          name: cur.name,
          month: cur.month,
          year: cur.year,
          config: cur.config,
          changedBy: changedBy ?? null,
        });
        await tx.execute(sql`
          DELETE FROM gara_config_history
           WHERE gara_config_id = ${id}
             AND id NOT IN (
               SELECT id FROM gara_config_history
                WHERE gara_config_id = ${id}
                ORDER BY created_at DESC, id DESC
                LIMIT ${GARA_CONFIG_HISTORY_RETENTION}
             )
        `);
      }
      return result;
    });
  }

  async listGaraConfigRevisions(orgId: string, garaConfigId: string): Promise<{ id: string; name: string | null; month: number; year: number; createdAt: Date; changedBy: string | null; changedByName: string | null }[]> {
    return db.select({
      id: garaConfigHistory.id,
      name: garaConfigHistory.name,
      month: garaConfigHistory.month,
      year: garaConfigHistory.year,
      createdAt: garaConfigHistory.createdAt,
      changedBy: garaConfigHistory.changedBy,
      changedByName: profiles.fullName,
    }).from(garaConfigHistory)
      .leftJoin(profiles, eq(garaConfigHistory.changedBy, profiles.id))
      .where(and(
        eq(garaConfigHistory.organizationId, orgId),
        eq(garaConfigHistory.garaConfigId, garaConfigId),
      ))
      .orderBy(desc(garaConfigHistory.createdAt), desc(garaConfigHistory.id));
  }

  async getGaraConfigRevision(orgId: string, revisionId: string): Promise<GaraConfigHistory | undefined> {
    const [row] = await db.select().from(garaConfigHistory)
      .where(and(
        eq(garaConfigHistory.id, revisionId),
        eq(garaConfigHistory.organizationId, orgId),
      ));
    return row;
  }

  async deleteGaraConfig(id: string): Promise<void> {
    await db.delete(garaConfig).where(eq(garaConfig.id, id));
  }

  async listGaraConfigs(orgId: string, month: number, year: number): Promise<{ id: string; name: string | null; month: number; year: number; updatedAt: Date | null; createdAt: Date | null }[]> {
    return db.select({
      id: garaConfig.id,
      name: garaConfig.name,
      month: garaConfig.month,
      year: garaConfig.year,
      updatedAt: garaConfig.updatedAt,
      createdAt: garaConfig.createdAt,
    }).from(garaConfig)
      .where(and(
        eq(garaConfig.organizationId, orgId),
        eq(garaConfig.month, month),
        eq(garaConfig.year, year),
      ))
      .orderBy(desc(garaConfig.updatedAt));
  }

  async listGaraConfigHistory(orgId: string): Promise<{ id: string; name: string | null; month: number; year: number; createdAt: Date | null; updatedAt: Date | null }[]> {
    // Record nominati e distinguibili: id+name inclusi, nessun collasso
    // per mese/anno — ogni configurazione salvata resta visibile.
    const results = await db.select({
      id: garaConfig.id,
      name: garaConfig.name,
      month: garaConfig.month,
      year: garaConfig.year,
      createdAt: garaConfig.createdAt,
      updatedAt: garaConfig.updatedAt,
    }).from(garaConfig)
      .where(eq(garaConfig.organizationId, orgId))
      .orderBy(desc(garaConfig.year), desc(garaConfig.month), desc(garaConfig.updatedAt));
    return results;
  }

  // DRMS Uploads
  // `hasOutcomeFields`: true se almeno una riga porta le chiavi di esito
  // (stessa regola di `drmsRowHasOutcomeFields` in shared/customerJourneyDrms.ts,
  // valutata in SQL sul jsonb così da non scaricare le righe per la lista).
  // Un upload senza righe non è "legacy" (nulla da ricaricare).
  private static readonly HAS_OUTCOME_FIELDS_SQL = sql<boolean>`(EXISTS (
    SELECT 1 FROM jsonb_array_elements(${drmsUploads.rows}) AS r
    WHERE r ?| ARRAY[${sql.join(DRMS_OUTCOME_FIELD_KEYS.map((k) => sql`${k}`), sql`, `)}]::text[]
  ) OR jsonb_array_length(${drmsUploads.rows}) = 0)`;

  async listDrmsUploads(orgId: string) {
    return await db.select({
      id: drmsUploads.id,
      month: drmsUploads.month,
      year: drmsUploads.year,
      period: drmsUploads.period,
      fileName: drmsUploads.fileName,
      totaleImporto: drmsUploads.totaleImporto,
      righeCount: drmsUploads.righeCount,
      uploadedBy: drmsUploads.uploadedBy,
      uploadedAt: drmsUploads.uploadedAt,
      hasOutcomeFields: DatabaseStorage.HAS_OUTCOME_FIELDS_SQL,
    }).from(drmsUploads)
      .where(eq(drmsUploads.organizationId, orgId))
      .orderBy(desc(drmsUploads.year), desc(drmsUploads.month), desc(drmsUploads.uploadedAt));
  }

  async getCjDrmsStatus(orgId: string): Promise<CjDrmsStatus> {
    const list = await db.select({
      id: drmsUploads.id,
      month: drmsUploads.month,
      year: drmsUploads.year,
      period: drmsUploads.period,
      fileName: drmsUploads.fileName,
      righeCount: drmsUploads.righeCount,
      hasOutcomeFields: DatabaseStorage.HAS_OUTCOME_FIELDS_SQL,
    }).from(drmsUploads)
      .where(eq(drmsUploads.organizationId, orgId))
      .orderBy(asc(drmsUploads.year), asc(drmsUploads.month));
    return {
      uploads: list.length,
      legacyUploads: list.filter((u) => !u.hasOutcomeFields).map((u) => ({
        uploadId: u.id, fileName: u.fileName, period: u.period, month: u.month, year: u.year, rows: u.righeCount,
      })),
    };
  }

  async getDrmsUpload(id: string): Promise<DrmsUpload | undefined> {
    const [r] = await db.select().from(drmsUploads).where(eq(drmsUploads.id, id));
    return r;
  }

  async getDrmsUploadByPeriod(orgId: string, month: number, year: number): Promise<DrmsUpload | undefined> {
    const [r] = await db.select().from(drmsUploads)
      .where(and(
        eq(drmsUploads.organizationId, orgId),
        eq(drmsUploads.month, month),
        eq(drmsUploads.year, year),
      ))
      .orderBy(desc(drmsUploads.uploadedAt))
      .limit(1);
    return r;
  }

  async createDrmsUpload(upload: InsertDrmsUpload): Promise<DrmsUpload> {
    const [r] = await db.insert(drmsUploads).values(upload).returning();
    return r;
  }

  async deleteDrmsUploadsByPeriod(orgId: string, month: number, year: number): Promise<void> {
    await db.delete(drmsUploads).where(and(
      eq(drmsUploads.organizationId, orgId),
      eq(drmsUploads.month, month),
      eq(drmsUploads.year, year),
    ));
  }

  async deleteDrmsUpload(id: string): Promise<void> {
    await db.delete(drmsUploads).where(eq(drmsUploads.id, id));
  }

  async listRicaricheAnalysisReports(orgId: string, provider: string): Promise<RicaricheAnalysisReport[]> {
    return db.select().from(ricaricheAnalysisReports)
      .where(and(
        eq(ricaricheAnalysisReports.organizationId, orgId),
        eq(ricaricheAnalysisReports.provider, provider),
      ))
      .orderBy(desc(ricaricheAnalysisReports.uploadedAt));
  }

  async getRicaricheAnalysisReport(id: string, orgId: string, provider: string): Promise<RicaricheAnalysisReport | undefined> {
    const [report] = await db.select().from(ricaricheAnalysisReports)
      .where(and(
        eq(ricaricheAnalysisReports.id, id),
        eq(ricaricheAnalysisReports.organizationId, orgId),
        eq(ricaricheAnalysisReports.provider, provider),
      ));
    return report;
  }

  async importRicaricheAnalysisReport(report: InsertRicaricheAnalysisReport): Promise<{
    report: RicaricheAnalysisReport | null;
    insertedCount: number;
    duplicatesSkipped: number;
    skippedTransactionIds: string[];
  }> {
    return db.transaction(async (tx) => {
      const lockKey = `ricariche-analysis:${report.organizationId}:${report.provider}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
      const savedReports = await tx.select({ rows: ricaricheAnalysisReports.rows })
        .from(ricaricheAnalysisReports)
        .where(and(
          eq(ricaricheAnalysisReports.organizationId, report.organizationId),
          eq(ricaricheAnalysisReports.provider, report.provider),
        ));
      const existingIds = new Set<string>();
      for (const saved of savedReports) {
        const rows = Array.isArray(saved.rows) ? saved.rows as Array<{ transactionId?: unknown }> : [];
        for (const row of rows) {
          if (typeof row.transactionId === "string" && row.transactionId.trim()) {
            existingIds.add(row.transactionId.trim());
          }
        }
      }
      const incomingRows = Array.isArray(report.rows)
        ? report.rows as Array<{ transactionId?: unknown; date?: unknown }>
        : [];
      const skippedTransactionIds = new Set<string>();
      const uniqueRows = incomingRows.filter((row) => {
        const id = typeof row.transactionId === "string" ? row.transactionId.trim() : "";
        if (!id || existingIds.has(id)) {
          if (id) skippedTransactionIds.add(id);
          return false;
        }
        existingIds.add(id);
        return true;
      });
      const duplicatesSkipped = incomingRows.length - uniqueRows.length;
      if (!uniqueRows.length) {
        return { report: null, insertedCount: 0, duplicatesSkipped, skippedTransactionIds: Array.from(skippedTransactionIds) };
      }
      const dates = uniqueRows
        .map((row) => typeof row.date === "string" ? row.date.slice(0, 10) : "")
        .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
        .sort();
      const [created] = await tx.insert(ricaricheAnalysisReports)
        .values({
          ...report,
          rows: uniqueRows as any,
          rowCount: uniqueRows.length,
          periodFrom: dates[0] ?? null,
          periodTo: dates[dates.length - 1] ?? null,
        })
        .returning();
      return {
        report: created,
        insertedCount: uniqueRows.length,
        duplicatesSkipped,
        skippedTransactionIds: Array.from(skippedTransactionIds),
      };
    });
  }

  async deleteRicaricheAnalysisReport(id: string, orgId: string): Promise<boolean> {
    return db.transaction(async (tx) => {
      const [report] = await tx.select({
        provider: ricaricheAnalysisReports.provider,
      }).from(ricaricheAnalysisReports)
        .where(and(
          eq(ricaricheAnalysisReports.id, id),
          eq(ricaricheAnalysisReports.organizationId, orgId),
        ));
      if (!report) return false;
      const lockKey = `ricariche-analysis:${orgId}:${report.provider}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
      const deleted = await tx.delete(ricaricheAnalysisReports)
        .where(and(
          eq(ricaricheAnalysisReports.id, id),
          eq(ricaricheAnalysisReports.organizationId, orgId),
          eq(ricaricheAnalysisReports.provider, report.provider),
        ))
        .returning({ id: ricaricheAnalysisReports.id });
      return deleted.length > 0;
    });
  }

  async setRicaricheAnalysisReportPeriod(
    id: string,
    orgId: string,
    provider: string,
    from: string | null,
    to: string | null,
  ): Promise<RicaricheAnalysisReport | undefined> {
    const [updated] = await db.update(ricaricheAnalysisReports)
      .set({ declaredPeriodFrom: from, declaredPeriodTo: to })
      .where(and(
        eq(ricaricheAnalysisReports.id, id),
        eq(ricaricheAnalysisReports.organizationId, orgId),
        eq(ricaricheAnalysisReports.provider, provider),
      ))
      .returning();
    return updated;
  }

  // === Gestione DTS (Task #321) ===

  async getDtsLeads(orgId: string): Promise<DtsLeadRow[]> {
    return db.select().from(dtsLeads)
      .where(eq(dtsLeads.organizationId, orgId))
      .orderBy(desc(dtsLeads.data), asc(dtsLeads.nominativo));
  }

  // Sostituzione full-file (Task #324): l'upload DTS è sempre l'export
  // completo, quindi i lead dell'org vengono rigenerati (delete+insert in
  // transazione). Così le righe legacy con la vecchia chiave di dedup non
  // creano duplicati e i lead rispecchiano esattamente il file caricato
  // (la preservazione dell'ID VENDITA sui duplicati in-file resta nella
  // logica pura di parseDtsRows/mergeDtsLeads).
  async replaceDtsLeads(orgId: string, rows: InsertDtsLeadRow[]): Promise<number> {
    const CHUNK = 200;
    return await db.transaction(async (tx) => {
      await tx.delete(dtsLeads).where(eq(dtsLeads.organizationId, orgId));
      let count = 0;
      for (let i = 0; i < rows.length; i += CHUNK) {
        const chunk = rows.slice(i, i + CHUNK);
        await tx.insert(dtsLeads).values(chunk);
        count += chunk.length;
      }
      return count;
    });
  }

  async deleteDtsLeads(orgId: string): Promise<void> {
    await db.delete(dtsLeads).where(eq(dtsLeads.organizationId, orgId));
  }

  // Incentivazione interna (gare addetto)
  // Legacy single-config accessor: ritorna la prima config del periodo
  // (la più vecchia per createdAt = quella "storica"), per back-compat.
  async getIncentivazioneConfig(orgId: string, month: number, year: number): Promise<IncentivazioneConfigRow | undefined> {
    const [r] = await db.select().from(incentivazioneConfig)
      .where(and(
        eq(incentivazioneConfig.organizationId, orgId),
        eq(incentivazioneConfig.month, month),
        eq(incentivazioneConfig.year, year),
      ))
      .orderBy(asc(incentivazioneConfig.createdAt))
      .limit(1);
    return r;
  }

  // Legacy upsert: aggiorna la prima config del periodo se esiste, altrimenti
  // ne crea una con il nome di default. Le API multi-config usano i metodi
  // dedicati sotto.
  async upsertIncentivazioneConfig(orgId: string, month: number, year: number, config: Record<string, unknown>, updatedBy: string | null): Promise<IncentivazioneConfigRow> {
    const existing = await this.getIncentivazioneConfig(orgId, month, year);
    if (existing) {
      const [r] = await db.update(incentivazioneConfig)
        .set({ config, updatedBy, updatedAt: new Date() })
        .where(eq(incentivazioneConfig.id, existing.id))
        .returning();
      return r;
    }
    const [r] = await db.insert(incentivazioneConfig)
      .values({ organizationId: orgId, month, year, config, updatedBy })
      .returning();
    return r;
  }

  async listIncentivazioneConfigs(orgId: string, month?: number, year?: number): Promise<IncentivazioneConfigRow[]> {
    const conds = [eq(incentivazioneConfig.organizationId, orgId)];
    if (month !== undefined) conds.push(eq(incentivazioneConfig.month, month));
    if (year !== undefined) conds.push(eq(incentivazioneConfig.year, year));
    return await db.select().from(incentivazioneConfig)
      .where(and(...conds))
      .orderBy(desc(incentivazioneConfig.year), desc(incentivazioneConfig.month), asc(incentivazioneConfig.createdAt));
  }

  async getIncentivazioneConfigById(orgId: string, id: string): Promise<IncentivazioneConfigRow | undefined> {
    const [r] = await db.select().from(incentivazioneConfig)
      .where(and(
        eq(incentivazioneConfig.id, id),
        eq(incentivazioneConfig.organizationId, orgId),
      ))
      .limit(1);
    return r;
  }

  async createIncentivazioneConfig(orgId: string, month: number, year: number, name: string, config: Record<string, unknown>, updatedBy: string | null): Promise<IncentivazioneConfigRow> {
    const [r] = await db.insert(incentivazioneConfig)
      .values({ organizationId: orgId, month, year, name, config, updatedBy })
      .returning();
    return r;
  }

  async updateIncentivazioneConfig(orgId: string, id: string, patch: { name?: string; config?: Record<string, unknown> }, updatedBy: string | null): Promise<IncentivazioneConfigRow | undefined> {
    const set: Record<string, unknown> = { updatedBy, updatedAt: new Date() };
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.config !== undefined) set.config = patch.config;
    const [r] = await db.update(incentivazioneConfig)
      .set(set)
      .where(and(
        eq(incentivazioneConfig.id, id),
        eq(incentivazioneConfig.organizationId, orgId),
      ))
      .returning();
    return r;
  }

  async deleteIncentivazioneConfig(orgId: string, id: string): Promise<void> {
    await db.delete(incentivazioneConfig).where(and(
      eq(incentivazioneConfig.id, id),
      eq(incentivazioneConfig.organizationId, orgId),
    ));
  }

  async listIncentivazioneValenze(orgId: string, month: number, year: number): Promise<IncentivazioneValenze[]> {
    return await db.select().from(incentivazioneValenze)
      .where(and(
        eq(incentivazioneValenze.organizationId, orgId),
        eq(incentivazioneValenze.month, month),
        eq(incentivazioneValenze.year, year),
      ));
  }

  async upsertIncentivazioneValenze(value: InsertIncentivazioneValenze): Promise<IncentivazioneValenze> {
    const [r] = await db.insert(incentivazioneValenze)
      .values(value)
      .onConflictDoUpdate({
        target: [incentivazioneValenze.organizationId, incentivazioneValenze.month, incentivazioneValenze.year, incentivazioneValenze.sectionId],
        set: {
          fileName: value.fileName,
          rows: value.rows,
          uploadedBy: value.uploadedBy ?? null,
          uploadedAt: new Date(),
        },
      })
      .returning();
    return r;
  }

  async deleteIncentivazioneValenze(orgId: string, month: number, year: number, sectionId: string): Promise<void> {
    await db.delete(incentivazioneValenze).where(and(
      eq(incentivazioneValenze.organizationId, orgId),
      eq(incentivazioneValenze.month, month),
      eq(incentivazioneValenze.year, year),
      eq(incentivazioneValenze.sectionId, sectionId),
    ));
  }

  // Aggrega Accessori/Servizi dalle vendite BiSuite per il periodo: somma il
  // `dettaglio.prezzo` di ogni articolo per categoria.id, raggruppato per
  // addetto (match case-insensitive). Esclude le vendite ANNULLATA.
  async aggregateAccessoriServizi(orgId: string, fromYMD: string, toYMD: string, accCats: number[], servCats: number[]): Promise<Array<{ name: string; acc: number; serv: number }>> {
    const toIntArr = (xs: number[]) => {
      const ints = xs.map((n) => Math.trunc(Number(n))).filter((n) => Number.isFinite(n));
      return ints.length ? ints : [-1];
    };
    const accArr = toIntArr(accCats);
    const servArr = toIntArr(servCats);
    // NB: un array JS interpolato in `sql` verrebbe espanso in più placeholder
    // (`ANY($1, $2)`) -> errore Postgres 42809. Costruiamo un vero array int[].
    const intArrayLit = (xs: number[]) => sql`ARRAY[${sql.join(xs.map((n) => sql`${n}`), sql`, `)}]::int[]`;
    const rows = await db.execute(sql`
      SELECT min(s.nome_addetto) AS name,
        coalesce(sum(CASE WHEN (a->'categoria'->>'id')::int = ANY(${intArrayLit(accArr)}) THEN (a->'dettaglio'->>'prezzo')::numeric ELSE 0 END), 0) AS acc,
        coalesce(sum(CASE WHEN (a->'categoria'->>'id')::int = ANY(${intArrayLit(servArr)}) THEN (a->'dettaglio'->>'prezzo')::numeric ELSE 0 END), 0) AS serv
      FROM ${bisuiteSales} s,
        jsonb_array_elements(s.raw_data->'articoli') a
      WHERE s.organization_id = ${orgId}
        AND s.data_vendita::date >= ${fromYMD}::date
        AND s.data_vendita::date <= ${toYMD}::date
        AND upper(coalesce(trim(s.stato), '')) <> 'ANNULLATA'
        AND s.nome_addetto IS NOT NULL AND trim(s.nome_addetto) <> ''
      GROUP BY lower(trim(s.nome_addetto))
    `);
    const out = (rows as unknown as { rows?: any[] }).rows ?? (rows as unknown as any[]);
    return (out as any[]).map((r) => ({
      name: String(r.name ?? ""),
      acc: Number(r.acc ?? 0),
      serv: Number(r.serv ?? 0),
    }));
  }

  // Data dell'ultima sincronizzazione vendite dal connettore BiSuite per l'org:
  // ogni sync aggiorna `last_seen_at` su ogni vendita vista, quindi il max è
  // l'istante dell'ultimo fetch riuscito. null se non ci sono ancora vendite.
  async getLastBisuiteSync(orgId: string): Promise<Date | null> {
    const [row] = await db
      .select({ last: sql<Date | null>`max(${bisuiteSales.lastSeenAt})` })
      .from(bisuiteSales)
      .where(eq(bisuiteSales.organizationId, orgId));
    return row?.last ? new Date(row.last) : null;
  }

  // === Plafond ricariche per RS (Task #537) ===
  // Consumo ricariche per ragione sociale GREZZA (non canonicalizzata):
  // somma dei prezzi degli articoli di categoria RICARICHE sulle vendite
  // non annullate. La canonicalizzazione raw→canonica avviene nel chiamante
  // (via cdgStorage.getRsResolver) per sommare le varianti di nome.
  // `afterWallTime` (wall-time italiano, come data_vendita) limita il consumo
  // alle vendite con data_vendita successiva: usato per ripartire dal cutoff
  // dell'ultima operazione 'imposta'. Il calcolo è derivato (mai un contatore
  // decrementato), quindi sync ripetute non producono doppie sottrazioni.
  async getRicaricheConsumoByRawRs(orgId: string, afterWallTime?: Date | null): Promise<Array<{ rs: string; consumo: number }>> {
    const cutoffClause = afterWallTime
      ? sql` AND s.data_vendita > ${afterWallTime}`
      : sql``;
    const rows = await db.execute(sql`
      SELECT coalesce(s.ragione_sociale, '') AS rs,
             coalesce(sum((a->'dettaglio'->>'prezzo')::numeric), 0) AS consumo
        FROM ${bisuiteSales} s,
             jsonb_array_elements(s.raw_data->'articoli') a
       WHERE s.organization_id = ${orgId}
         AND upper(coalesce(trim(s.stato), '')) <> 'ANNULLATA'
         AND upper(coalesce(trim(a->'categoria'->>'nome'), '')) = 'RICARICHE'
         ${cutoffClause}
       GROUP BY coalesce(s.ragione_sociale, '')
    `);
    const out = (rows as unknown as { rows?: any[] }).rows ?? (rows as unknown as any[]);
    return (out as any[]).map((r) => ({ rs: String(r.rs ?? ""), consumo: Number(r.consumo ?? 0) }));
  }

  // Task #544 — consumo ricariche per CODICE POS (grezzo): la chiave contabile
  // del plafond è il codice dealer, risolto dal chiamante via mappa POS→dealer
  // della Struttura. `rs` resta come informazione di fallback per i POS non
  // presenti in Struttura (righe legacy per RS).
  async getRicaricheConsumoByPos(orgId: string, afterWallTime?: Date | null): Promise<Array<{ pos: string; rs: string; consumo: number }>> {
    const cutoffClause = afterWallTime
      ? sql` AND s.data_vendita > ${afterWallTime}`
      : sql``;
    const rows = await db.execute(sql`
      SELECT coalesce(s.codice_pos, '') AS pos,
             coalesce(s.ragione_sociale, '') AS rs,
             coalesce(sum((a->'dettaglio'->>'prezzo')::numeric), 0) AS consumo
        FROM ${bisuiteSales} s,
             jsonb_array_elements(s.raw_data->'articoli') a
       WHERE s.organization_id = ${orgId}
         AND upper(coalesce(trim(s.stato), '')) <> 'ANNULLATA'
         AND upper(coalesce(trim(a->'categoria'->>'nome'), '')) = 'RICARICHE'
         ${cutoffClause}
       GROUP BY coalesce(s.codice_pos, ''), coalesce(s.ragione_sociale, '')
    `);
    const out = (rows as unknown as { rows?: any[] }).rows ?? (rows as unknown as any[]);
    return (out as any[]).map((r) => ({ pos: String(r.pos ?? ""), rs: String(r.rs ?? ""), consumo: Number(r.consumo ?? 0) }));
  }

  // Task #544 — codici POS (raw) su cui gli addetti indicati hanno vendite:
  // scopa la lettura plafond degli operatori ai soli dealer di pertinenza.
  async getPosForAddetti(orgId: string, addetti: string[]): Promise<string[]> {
    if (addetti.length === 0) return [];
    const arr = sql`ARRAY[${sql.join(addetti.map((a) => sql`${a}`), sql`, `)}]::text[]`;
    const rows = await db.execute(sql`
      SELECT DISTINCT coalesce(s.codice_pos, '') AS pos
        FROM ${bisuiteSales} s
       WHERE s.organization_id = ${orgId}
         AND lower(trim(coalesce(s.nome_addetto, ''))) = ANY(${arr})
    `);
    const out = (rows as unknown as { rows?: any[] }).rows ?? (rows as unknown as any[]);
    return (out as any[]).map((r) => String(r.pos ?? "")).filter(Boolean);
  }

  // Task #544 — assegna a un dealer le operazioni plafond storiche registrate
  // per RS (codice_dealer NULL). Nessuna duplicazione: le stesse righe vengono
  // ripuntate, il registro resta append-only per importi e saldi.
  async assignPlafondOpsDealer(orgId: string, ragioneSocialeId: string, codiceDealer: string): Promise<number> {
    const rows = await db.execute(sql`
      UPDATE ${plafondRicaricheOps}
         SET codice_dealer = ${codiceDealer}
       WHERE organization_id = ${orgId}
         AND ragione_sociale_id = ${ragioneSocialeId}
         AND codice_dealer IS NULL
    `);
    return Number((rows as unknown as { rowCount?: number }).rowCount ?? 0);
  }

  // Task #537 — RS (raw) su cui i nominativi addetti indicati hanno vendite:
  // usato per scopare la lettura del plafond degli operatori alle sole RS di
  // loro pertinenza (stessa semantica del filtro addetti di /api/bisuite-sales).
  async getRsForAddetti(orgId: string, addetti: string[]): Promise<string[]> {
    if (addetti.length === 0) return [];
    const arr = sql`ARRAY[${sql.join(addetti.map((a) => sql`${a}`), sql`, `)}]::text[]`;
    const rows = await db.execute(sql`
      SELECT DISTINCT coalesce(s.ragione_sociale, '') AS rs
        FROM ${bisuiteSales} s
       WHERE s.organization_id = ${orgId}
         AND lower(trim(coalesce(s.nome_addetto, ''))) = ANY(${arr})
    `);
    const out = (rows as unknown as { rows?: any[] }).rows ?? (rows as unknown as any[]);
    return (out as any[]).map((r) => String(r.rs ?? "")).filter(Boolean);
  }

  async listPlafondRicaricheOps(orgId: string): Promise<PlafondRicaricheOp[]> {
    return db.select().from(plafondRicaricheOps)
      .where(eq(plafondRicaricheOps.organizationId, orgId))
      .orderBy(asc(plafondRicaricheOps.createdAt), asc(plafondRicaricheOps.id));
  }

  async insertPlafondRicaricheOp(op: InsertPlafondRicaricheOp): Promise<PlafondRicaricheOp> {
    const [row] = await db.insert(plafondRicaricheOps).values(op).returning();
    return row;
  }

  // Password Reset Tokens
  async createPasswordResetToken(email: string, token: string, expiresAt: Date): Promise<PasswordResetToken> {
    const [result] = await db.insert(passwordResetTokens)
      .values({ email, token, expiresAt })
      .returning();
    return result;
  }

  async getValidResetToken(token: string): Promise<PasswordResetToken | undefined> {
    const [result] = await db.select().from(passwordResetTokens)
      .where(
        and(
          eq(passwordResetTokens.token, token),
          isNull(passwordResetTokens.usedAt)
        )
      );
    if (result && result.expiresAt > new Date()) {
      return result;
    }
    return undefined;
  }

  async markTokenUsed(token: string): Promise<void> {
    await db.update(passwordResetTokens)
      .set({ usedAt: new Date() })
      .where(eq(passwordResetTokens.token, token));
  }

  // FinPlan Data
  async getFinplanData(orgId: string): Promise<FinplanData | undefined> {
    const [row] = await db.select().from(finplanData).where(eq(finplanData.organizationId, orgId));
    return row;
  }

  async upsertFinplanData(orgId: string, data: any, updatedBy: string | null): Promise<FinplanData> {
    const [row] = await db.insert(finplanData)
      .values({ organizationId: orgId, data, updatedBy })
      .onConflictDoUpdate({
        target: finplanData.organizationId,
        set: { data, updatedBy, updatedAt: new Date() },
      })
      .returning();
    return row;
  }

  // === Customer Journey (Task #158) ===

  async listCustomerJourneys(orgId: string, addettiFilter?: string[] | null): Promise<CustomerJourney[]> {
    // `addettiFilter == null` => nessun filtro (admin/super_admin vedono tutto).
    // `addettiFilter` array (anche vuoto) => filtro operatore: un array vuoto
    // significa "nessun addetto associato" e DEVE restituire [] (no leakage).
    if (addettiFilter != null) {
      // L'operatore vede solo le journey che contengono almeno un item
      // gestito da uno dei suoi nominativi addetto (case-insensitive).
      const lower = addettiFilter.map((a) => a.toLowerCase().trim()).filter(Boolean);
      if (lower.length === 0) return [];
      const rows = await db.selectDistinct({ cj: customerJourneys })
        .from(customerJourneys)
        .innerJoin(customerJourneyItems, eq(customerJourneyItems.journeyId, customerJourneys.id))
        .where(and(
          eq(customerJourneys.organizationId, orgId),
          inArray(sql`lower(trim(${customerJourneyItems.addetto}))`, lower),
        ))
        .orderBy(desc(customerJourneys.openedAt));
      return rows.map((r) => r.cj);
    }
    return await db.select().from(customerJourneys)
      .where(eq(customerJourneys.organizationId, orgId))
      .orderBy(desc(customerJourneys.openedAt));
  }

  async getCustomerJourney(id: string, orgId: string): Promise<CustomerJourney | undefined> {
    // Consultazione in sola lettura: riallineamento solo esplicito/schedulato.
    const [row] = await db.select().from(customerJourneys)
      .where(and(eq(customerJourneys.id, id), eq(customerJourneys.organizationId, orgId)));
    return row;
  }

  async getCustomerJourneyItems(journeyId: string): Promise<CustomerJourneyItem[]> {
    return await db.select().from(customerJourneyItems)
      .where(eq(customerJourneyItems.journeyId, journeyId))
      // Tie-break stabile sull'id: a parità di data_inserimento (es. vendita
      // multi-articolo) Postgres non garantisce l'ordine e ogni consumer
      // (timeline, export, report) potrebbe vedere sequenze diverse.
      .orderBy(desc(customerJourneyItems.dataInserimento), asc(customerJourneyItems.id));
  }

  // Riepilogo driver per-journey per la lista (schede cliente): recupera in
  // una sola query (driver, state) di tutti gli item delle journey indicate,
  // li raggruppa per journeyId e calcola il riepilogo driver con la stessa
  // logica del dettaglio (`summarizeDrivers`). Evita una query per scheda.
  async getCustomerJourneyDriverSummaries(
    journeyIds: string[],
    opts?: { openedAt?: Map<string, Date | null>; myAddetti?: string[] | null },
  ): Promise<Map<string, CjDriverSummary[]>> {
    const out = new Map<string, CjDriverSummary[]>();
    if (journeyIds.length === 0) return out;
    // Oltre a driver/stato leggiamo data attivazione/inserimento e addetto: con
    // `opts` (lista schede) arricchiamo ogni driver con la `phase` (periodo /
    // altrui / precedente) per colorare le pastiglie. `eventDate` = data
    // attivazione con fallback data inserimento (stesso criterio del report).
    const rows = await db.select({
      journeyId: customerJourneyItems.journeyId,
      id: customerJourneyItems.id,
      iccid: customerJourneyItems.iccid,
      cjTriggerMobile: customerJourneyItems.cjTriggerMobile,
      bisuiteSaleId: customerJourneyItems.bisuiteSaleId,
      bisuiteArticleId: customerJourneyItems.bisuiteArticleId,
      codiceContratto: customerJourneyItems.codiceContratto,
      driver: customerJourneyItems.driver,
      categoria: customerJourneyItems.categoria,
      tipologia: customerJourneyItems.tipologia,
      descrizione: customerJourneyItems.descrizione,
      state: customerJourneyItems.state,
      economicState: customerJourneyItems.economicState,
      dataAttivazione: customerJourneyItems.dataAttivazione,
      dataInserimento: customerJourneyItems.dataInserimento,
      addetto: customerJourneyItems.addetto,
    }).from(customerJourneyItems)
      .where(inArray(customerJourneyItems.journeyId, journeyIds));
    type PhaseItem = { id: string; iccid: string | null; cjTriggerMobile: boolean; bisuiteSaleId: string | null; bisuiteArticleId: number | null; codiceContratto: string | null; driver: CjDriver; state: CjItemState; economicState: string | null; eventDate: string | null; addetto: string | null; categoria: string | null; tipologia: string | null; descrizione: string | null };
    const byJourney = new Map<string, PhaseItem[]>();
    for (const r of rows) {
      const list = byJourney.get(r.journeyId) ?? [];
      const evt = r.dataAttivazione ?? r.dataInserimento ?? null;
      list.push({
        id: r.id, iccid: r.iccid, cjTriggerMobile: r.cjTriggerMobile,
        bisuiteSaleId: r.bisuiteSaleId, bisuiteArticleId: r.bisuiteArticleId, codiceContratto: r.codiceContratto,
        driver: r.driver as CjDriver,
        categoria: r.categoria, tipologia: r.tipologia, descrizione: r.descrizione,
        state: r.state as CjItemState,
        economicState: r.economicState ?? null,
        eventDate: evt ? evt.toISOString() : null,
        addetto: r.addetto ?? null,
      });
      byJourney.set(r.journeyId, list);
    }
    const myAddetti = opts?.myAddetti ?? null;
    for (const id of journeyIds) {
      const items = byJourney.get(id) ?? [];
      if (opts) {
        const openedAt = opts.openedAt?.get(id) ?? null;
        const t0Month = cjT0Month(openedAt ? openedAt.toISOString() : null, items);
        out.set(id, summarizeDriversWithPhase(items, { t0Month, myAddetti }));
      } else {
        out.set(id, summarizeDrivers(items));
      }
    }
    return out;
  }

  // Valore cliente per-journey: somma degli importi degli item della journey.
  // Usato dalla lista (schede cliente) per l'ordinamento per "valore cliente".
  // `importo` è una colonna testuale (numeric as string) ⇒ parse con parseFloat.
  async getCustomerJourneyValues(journeyIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (journeyIds.length === 0) return out;
    const rows = await db.select({
      journeyId: customerJourneyItems.journeyId,
      importo: customerJourneyItems.importo,
    }).from(customerJourneyItems)
      .where(inArray(customerJourneyItems.journeyId, journeyIds));
    for (const r of rows) {
      const v = r.importo != null ? parseFloat(String(r.importo)) : NaN;
      if (!Number.isFinite(v)) continue;
      out.set(r.journeyId, (out.get(r.journeyId) ?? 0) + v);
    }
    return out;
  }

  // Facet per-journey (negozio/addetto/stato distinti fra gli item) per i
  // filtri della lista schede cliente (Task #187). Una sola query per tutte le
  // journey indicate; i valori vuoti sono scartati.
  async getCustomerJourneyItemFacets(
    orgId: string,
    journeyIds: string[],
    addettiFilter?: string[] | null,
  ): Promise<Map<string, CjJourneyFacets>> {
    const out = new Map<string, CjJourneyFacets>();
    if (journeyIds.length === 0) return out;
    // Isolamento operatore identico a listCustomerJourneys/getCustomerJourneyReportRows:
    // `addettiFilter != null` => solo gli item dei propri nominativi addetto
    // (array vuoto => nessun item, niente facet del tenant); `null` => tutti.
    let whereClause = and(
      eq(customerJourneyItems.organizationId, orgId),
      inArray(customerJourneyItems.journeyId, journeyIds),
    )!;
    if (addettiFilter != null) {
      const lower = addettiFilter.map((a) => a.toLowerCase().trim()).filter(Boolean);
      if (lower.length === 0) return out;
      whereClause = and(
        eq(customerJourneyItems.organizationId, orgId),
        inArray(customerJourneyItems.journeyId, journeyIds),
        inArray(sql`lower(trim(${customerJourneyItems.addetto}))`, lower),
      )!;
    }
    const rows = await db.select({
      journeyId: customerJourneyItems.journeyId,
      bisuiteSaleId: customerJourneyItems.bisuiteSaleId,
      effectiveDestinationRaw: bisuiteSales.rawData,
      pdvDestinazione: customerJourneyItems.pdvDestinazione,
      pdvOrigine: customerJourneyItems.pdvOrigine,
      addetto: customerJourneyItems.addetto,
      state: customerJourneyItems.state,
      economicState: customerJourneyItems.economicState,
    }).from(customerJourneyItems)
      .leftJoin(bisuiteSales, and(
        eq(customerJourneyItems.bisuiteSaleId, bisuiteSales.id),
        eq(customerJourneyItems.organizationId, bisuiteSales.organizationId),
      ))
      .where(whereClause);
    const tmp = new Map<string, {
      pdvs: Set<string>;
      pdvOrigini: Set<string>;
      pdvDestinazioni: Set<string>;
      addetti: Set<string>;
      states: Set<string>;
    }>();
    for (const r of rows) {
      let e = tmp.get(r.journeyId);
      if (!e) {
        e = {
          pdvs: new Set(), pdvOrigini: new Set(), pdvDestinazioni: new Set(),
          addetti: new Set(), states: new Set(),
        };
        tmp.set(r.journeyId, e);
      }
      const pdv = (r.pdvOrigine || "").trim();
      if (pdv) e.pdvs.add(pdv);
      const pdvOrigine = (r.pdvOrigine || "").trim();
      if (pdvOrigine) e.pdvOrigini.add(pdvOrigine);
      const destRef = extractPdvDestinazione(r.effectiveDestinationRaw);
      const pdvDestinazione = (destRef?.nomeNegozio || destRef?.codicePos || "").trim();
      e.pdvDestinazioni.add(pdvDestinazione || CJ_NO_DESTINATION_FILTER_VALUE);
      const addetto = (r.addetto || "").trim();
      if (addetto) e.addetti.add(addetto);
      // Il filtro "stato" della lista copre sia gli stati operativi sia quelli
      // economici: entrambi entrano nelle facet.
      if (r.state) e.states.add(r.state);
      if (r.economicState) e.states.add(r.economicState);
    }
    for (const id of journeyIds) {
      const e = tmp.get(id);
      out.set(id, {
        pdvs: e ? Array.from(e.pdvs) : [],
        pdvOrigini: e ? Array.from(e.pdvOrigini) : [],
        pdvDestinazioni: e ? Array.from(e.pdvDestinazioni) : [],
        addetti: e ? Array.from(e.addetti) : [],
        states: e ? Array.from(e.states) : [],
      });
    }
    return out;
  }

  async getCustomerJourneyItemDestinations(
    orgId: string,
    journeyId: string,
    addettiFilter?: string[] | null,
  ): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    const conditions = [
      eq(customerJourneyItems.organizationId, orgId),
      eq(customerJourneyItems.journeyId, journeyId),
    ];
    if (addettiFilter != null) {
      const lower = addettiFilter.map((a) => a.toLowerCase().trim()).filter(Boolean);
      if (lower.length === 0) return out;
      conditions.push(inArray(sql`lower(trim(${customerJourneyItems.addetto}))`, lower));
    }
    const rows = await db.select({
      itemId: customerJourneyItems.id,
      rawData: bisuiteSales.rawData,
    }).from(customerJourneyItems)
      .leftJoin(bisuiteSales, and(
        eq(customerJourneyItems.bisuiteSaleId, bisuiteSales.id),
        eq(customerJourneyItems.organizationId, bisuiteSales.organizationId),
      ))
      .where(and(...conditions));
    for (const row of rows) {
      const destination = extractPdvDestinazione(row.rawData);
      out.set(row.itemId, (destination?.nomeNegozio || destination?.codicePos || "").trim() || null);
    }
    return out;
  }

  // Righe item-level per la pagina Reportistica (Task #187). Una riga per
  // contratto arricchita con l'anagrafica della journey. Isolamento per
  // operatore: `addettiFilter != null` restituisce solo gli item dei propri
  // nominativi addetto (array vuoto => [] per non far trapelare il tenant);
  // `null` (admin/super_admin) restituisce tutti gli item dell'org.
  async getCustomerJourneyReportRows(
    orgId: string,
    addettiFilter?: string[] | null,
    readOnly = false,
    executor: DbExecutor | typeof db = db,
  ): Promise<CjReportRow[]> {
    // Anche gli export/report ordinari sono letture, mai reconcile implicito.
    let cond;
    if (addettiFilter != null) {
      const lower = addettiFilter.map((a) => a.toLowerCase().trim()).filter(Boolean);
      if (lower.length === 0) return [];
      cond = and(
        eq(customerJourneys.organizationId, orgId),
        eq(customerJourneyItems.organizationId, orgId),
        inArray(sql`lower(trim(${customerJourneyItems.addetto}))`, lower),
      );
    } else {
      cond = and(
        eq(customerJourneys.organizationId, orgId),
        eq(customerJourneyItems.organizationId, orgId),
      );
    }
    const rows = await executor.select({
      itemId: customerJourneyItems.id,
      bisuiteId: customerJourneyItems.bisuiteId,
      iccid: customerJourneyItems.iccid,
      cjTriggerMobile: customerJourneyItems.cjTriggerMobile,
      bisuiteSaleId: customerJourneyItems.bisuiteSaleId,
      bisuiteArticleId: customerJourneyItems.bisuiteArticleId,
      codiceContratto: customerJourneyItems.codiceContratto,
      economicStateManual: customerJourneyItems.economicStateManual,
      drmsOutcomeState: customerJourneyItems.drmsOutcomeState,
      gettoneConfirmed: customerJourneyItems.gettoneConfirmed,
      journeyId: customerJourneys.id,
      customerKey: customerJourneys.customerKey,
      customerType: customerJourneys.customerType,
      nome: customerJourneys.nome,
      cognome: customerJourneys.cognome,
      ragioneSociale: customerJourneys.ragioneSociale,
      nominativo: customerJourneys.nominativo,
      openedAt: customerJourneys.openedAt,
      triggerBisuiteId: customerJourneys.triggerBisuiteId,
      categoria: customerJourneyItems.categoria,
      tipologia: customerJourneyItems.tipologia,
      descrizione: customerJourneyItems.descrizione,
      pdvDestinazione: customerJourneyItems.pdvDestinazione,
      canone: customerJourneyItems.canone,
      effectiveDestinationRaw: bisuiteSales.rawData,
      pdvOrigine: customerJourneyItems.pdvOrigine,
      addetto: customerJourneyItems.addetto,
      state: customerJourneyItems.state,
      economicState: customerJourneyItems.economicState,
      driver: customerJourneyItems.driver,
      importo: customerJourneyItems.importo,
      dataAttivazione: customerJourneyItems.dataAttivazione,
      dataInserimento: customerJourneyItems.dataInserimento,
    }).from(customerJourneyItems)
      .innerJoin(customerJourneys, eq(customerJourneyItems.journeyId, customerJourneys.id))
      .leftJoin(bisuiteSales, and(
        eq(customerJourneyItems.bisuiteSaleId, bisuiteSales.id),
        eq(bisuiteSales.organizationId, customerJourneyItems.organizationId),
        eq(bisuiteSales.organizationId, orgId),
      ))
      .where(cond).orderBy(customerJourneyItems.id);

    return rows.map((r) => {
      const referente = [r.nome, r.cognome].filter(Boolean).join(" ").trim();
      const cliente = r.customerType === "azienda"
        ? (r.ragioneSociale || referente || r.nominativo || r.customerKey)
        : (referente || r.nominativo || r.customerKey);
      const v = r.importo != null ? parseFloat(String(r.importo)) : NaN;
      const destinationRef = extractPdvDestinazione(r.effectiveDestinationRaw);
      const pdvDestinazioneEffettiva = (destinationRef?.nomeNegozio || destinationRef?.codicePos || "").trim() || null;
      return {
        itemId: r.itemId,
        bisuiteId: r.bisuiteId,
        iccid: r.iccid, cjTriggerMobile: r.cjTriggerMobile,
        bisuiteSaleId: r.bisuiteSaleId, bisuiteArticleId: r.bisuiteArticleId,
        codiceContratto: r.codiceContratto, economicStateManual: r.economicStateManual,
        drmsOutcomeState: r.drmsOutcomeState as CjEconomicState | null,
        gettoneConfirmed: r.gettoneConfirmed,
        journeyId: r.journeyId,
        categoria: r.categoria, tipologia: r.tipologia, descrizione: r.descrizione,
        canone: r.canone,
        customerKey: r.customerKey,
        customerType: r.customerType,
        cliente,
        ragioneSociale: r.ragioneSociale ?? null,
        pdv: (r.pdvOrigine || "").trim(),
        pdvOrigine: (r.pdvOrigine || "").trim() || null,
        pdvDestinazioneEffettiva,
        pdvDestinazione: (r.pdvDestinazione || "").trim() || null,
        addetto: (r.addetto || "").trim(),
        state: r.state as CjItemState,
        economicState: (r.economicState as CjEconomicState | null) ?? null,
        driver: r.driver as CjDriver,
        valore: Number.isFinite(v) ? v : 0,
        openedAt: r.openedAt ? r.openedAt.toISOString() : null,
        triggerBisuiteId: r.triggerBisuiteId,
        eventDate: r.dataAttivazione
          ? r.dataAttivazione.toISOString()
          : (r.dataInserimento ? r.dataInserimento.toISOString() : null),
        insertedAt: r.dataInserimento ? r.dataInserimento.toISOString() : null,
      };
    });
  }

  async *getCustomerJourneyMobileSourceBatches(
    orgId: string, addettiFilter: string[] | null, from: string, to: string,
    executor: DbExecutor | typeof db = db,
  ): AsyncGenerator<CjMobileSource[]> {
    const allowed = addettiFilter?.map(a => a.trim().toLowerCase()).filter(Boolean);
    if (allowed != null && allowed.length === 0) return;
    const categories = sql.join([...MOBILE_CATEGORIES].map(c => sql`${c}`), sql`, `);
    // Same trim/uppercase normalization as driverFromCategory, before materializing JSON.
    const mobileArticles = sql`SELECT article FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(${bisuiteSales.rawData}->'articoli') = 'array'
        THEN ${bisuiteSales.rawData}->'articoli' ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS a(article, ordinal)
      WHERE upper(trim(article->'categoria'->>'nome')) IN (${categories}) ORDER BY ordinal`;
    let after: string | undefined;
    while (true) {
    // Project only the fields needed by diagnostics; never return raw sale data.
    const sales = await executor.select({
      id: bisuiteSales.id, bisuiteId: bisuiteSales.bisuiteId, date: bisuiteSales.dataVendita,
      pdv: bisuiteSales.nomeNegozio, addetto: bisuiteSales.nomeAddetto,
      stato: bisuiteSales.stato, cliente: bisuiteSales.nomeCliente,
      articles: sql<any[]>`(SELECT jsonb_agg(article) FROM (${mobileArticles}) mobile)`,
      identity: sql<any>`${bisuiteSales.rawData}->'cliente'`,
      rawAddetto: sql<string>`${bisuiteSales.rawData}->'addetto'->>'nominativo'`,
      rawPdv: sql<string>`${bisuiteSales.rawData}->'attivita'->>'nominativo'`,
    }).from(bisuiteSales).where(and(eq(bisuiteSales.organizationId, orgId),
      from ? sql`${bisuiteSales.dataVendita} >= ${from}::timestamp` : undefined,
      to ? sql`${bisuiteSales.dataVendita} < ${to}::timestamp + interval '1 day'` : undefined,
      after ? sql`${bisuiteSales.id} > ${after}` : undefined,
      sql`EXISTS (${mobileArticles})`,
      allowed == null ? undefined : inArray(sql`lower(trim(COALESCE(${bisuiteSales.rawData}->'addetto'->>'nominativo', ${bisuiteSales.nomeAddetto})))`, allowed),
    )).orderBy(bisuiteSales.id).limit(500);
    if (!sales.length) return;
    const result: CjMobileSource[] = [];
    for (const s of sales) {
      const c = s.identity ?? {};
      const cf = String(c.codiceFiscale || "").trim().toUpperCase();
      const piva = String(c.piva || "").trim().toUpperCase();
      const business = ["GIURIDICA", "PROFESSIONISTA"].includes(String(c.clienteTipo || "").trim().toUpperCase());
      const customerKey = business && piva ? piva : cf || piva;
      const customerType = business && piva || !cf && piva ? "azienda" : "privato";
      for (const a of Array.isArray(s.articles) ? s.articles : []) {
        if (driverFromCategory(a?.categoria?.nome) !== "mobile") continue;
        result.push({
          saleId: s.id, bisuiteId: s.bisuiteId, articleId: a.id != null ? Number(a.id) : null,
          categoria: a.categoria?.nome ?? "", tipologia: a.tipologia?.nome ?? "",
          descrizione: a.descrizione ?? "", insertedAt: s.date?.toISOString() ?? null,
          customerKey, customerType, cliente: s.cliente || [c.nome, c.cognome].filter(Boolean).join(" "),
          pdv: (s.rawPdv ?? s.pdv ?? "").trim(), addetto: (s.rawAddetto ?? s.addetto ?? "").trim(),
          cancelled: String(s.stato || "").toUpperCase().includes("ANNULL"),
          contract: parseVenditaInfo(a.dettaglio).codiceContratto ?? "",
        });
      }
    }
    yield result;
    if (sales.length < 500) return;
    after = sales[sales.length - 1].id;
    }
  }

  async getCustomerJourneyItem(id: string, orgId: string): Promise<CustomerJourneyItem | undefined> {
    const [row] = await db.select().from(customerJourneyItems)
      .where(and(eq(customerJourneyItems.id, id), eq(customerJourneyItems.organizationId, orgId)));
    return row;
  }

  async getCustomerJourneyCohortRows(orgId: string, addettiFilter?: string[] | null): Promise<CjCohortData> {
    // Start from the same tenant/operator isolation as the existing report.
    // Never expand an operator's authorized rows to colleagues' contracts.
    const report = await this.getCustomerJourneyReportRows(orgId, addettiFilter);
    const empty: CjCohortData = { rows: [], legacyUploads: 0, ambiguousItems: 0, operatorScoped: addettiFilter != null };
    if (!report.length) return empty;
    const ids = report.map(r => r.itemId!).filter(Boolean);
    const items = await db.select({
      id: customerJourneyItems.id, driver: customerJourneyItems.driver,
      codiceContratto: customerJourneyItems.codiceContratto, cf: customerJourneyItems.cf,
      piva: customerJourneyItems.piva, pod: customerJourneyItems.pod, pdr: customerJourneyItems.pdr,
      dataInserimento: customerJourneyItems.dataInserimento,
      economicState: customerJourneyItems.economicState,
      economicStateManual: customerJourneyItems.economicStateManual,
      economicStateUpdatedAt: customerJourneyItems.economicStateUpdatedAt,
      stateManual: customerJourneyItems.stateManual,
      stateUpdatedAt: customerJourneyItems.stateUpdatedAt,
    }).from(customerJourneyItems).where(and(
      eq(customerJourneyItems.organizationId, orgId), inArray(customerJourneyItems.id, ids),
    ));
    // SQL projects only the fields used by the engine, not complete jsonb
    // uploads. Missing legacy keys remain absent (not fabricated as null).
    const keys = [...DRMS_OUTCOME_FIELD_KEYS, "SEQ_ID", "NATURA", "TIPO_FONIA", "COMPETENZA",
      "CODICE_CONTRATTO", "P_IVA_CLIENTE", "IMPORTO_NUM", "IMPORTO", "DATA_EVENTO",
      "TIPO_TRANSAZIONE", "DESCRIZIONE_EVENTO"];
    const keySql = sql.join(keys.map(k => sql`${k}`), sql`, `);
    const projected = await db.execute(sql`
      SELECT u.id AS upload_id,
        COALESCE((SELECT jsonb_object_agg(k, v) FROM jsonb_each(
          CASE WHEN jsonb_typeof(e.value) = 'object' THEN e.value ELSE '{}'::jsonb END
        ) AS f(k,v)
          WHERE k = ANY(ARRAY[${keySql}]::text[])), '{}'::jsonb) AS row
      FROM drms_uploads u
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(u.rows) = 'array' THEN u.rows ELSE '[]'::jsonb END
      ) AS e(value)
      WHERE u.organization_id = ${orgId} AND jsonb_typeof(e.value) = 'object'
    `);
    const inputs: DrmsOutcomeItem[] = items.map(it => ({
      ...it, dataInserimento: it.dataInserimento?.toISOString() ?? null,
    }));
    const drmsRows: DrmsOutcomeRow[] = (projected.rows as { upload_id: string; row: DrmsOutcomeRow }[])
      .map(p => ({ ...p.row, __UPLOAD_ID: p.upload_id }));
    const { outcomes, summary } = computeDrmsOutcomes(drmsRows, inputs);
    const byId = new Map(items.map(it => [it.id, it]));
    const rows: CjCohortRow[] = report.map(r => {
      const it = byId.get(r.itemId!)!;
      const outcome = outcomes.get(it.id);
      let economicHistory: CjCohortRow["economicHistory"] = outcome?.history
        .map(h => ({ month: h.competenza, state: h.state, source: "drms" as const })) ?? [];
      let historyIncomplete = !!it.economicState && !economicHistory.length;
      if (it.economicStateManual) {
        // Only the latest manual decision is persisted. Do not invent a
        // historical sequence or silently use the conflicting DRMS result.
        historyIncomplete = true;
        const date = it.economicStateUpdatedAt?.toISOString().slice(0, 7);
        economicHistory = date && it.economicState
          ? [{ month: date, state: it.economicState as CjEconomicState, source: "manuale" }] : [];
      } else if (CJ_PRESUMED_PAID_DRIVERS.has(r.driver) && !economicHistory.length && !it.economicState) {
        const date = r.insertedAt?.slice(0, 7);
        economicHistory = date ? [{ month: date, state: "pagato", source: "presunto" }] : [];
        historyIncomplete = !date;
      }
      const { codiceContratto: _contract, ...publicRow } = r;
      return {
        ...publicRow, itemId: it.id, economicHistory, historyIncomplete,
        ...(r.driver === "mobile" ? {
          simContract: it.codiceContratto ?? null,
          operativeDecisionAt: it.stateManual ? it.stateUpdatedAt?.toISOString() ?? null : null,
        } : {}),
      };
    });
    return {
      rows, legacyUploads: summary.legacyUploads.length,
      ambiguousItems: summary.ambiguous, operatorScoped: addettiFilter != null,
    };
  }

  async updateCustomerJourneyItemState(id: string, orgId: string, state: CjItemState, userId: string | null): Promise<CustomerJourneyItem> {
    const [row] = await db.update(customerJourneyItems)
      .set({
        state,
        stateManual: true,
        stateUpdatedAt: new Date(),
        stateUpdatedBy: userId,
        updatedAt: new Date(),
      })
      .where(and(eq(customerJourneyItems.id, id), eq(customerJourneyItems.organizationId, orgId)))
      .returning();
    return row;
  }

  async setCustomerJourneyItemGettone(id: string, orgId: string, confirmed: boolean, userId: string | null): Promise<CustomerJourneyItem> {
    const [row] = await db.update(customerJourneyItems)
      .set({
        gettoneConfirmed: confirmed,
        gettoneConfirmedAt: confirmed ? new Date() : null,
        gettoneConfirmedBy: confirmed ? userId : null,
        updatedAt: new Date(),
      })
      .where(and(eq(customerJourneyItems.id, id), eq(customerJourneyItems.organizationId, orgId)))
      .returning();
    return row;
  }

  async updateCustomerJourneyItemDetails(id: string, orgId: string, details: CjItemDetailsUpdate, userId: string | null): Promise<CustomerJourneyItem> {
    // Aggiorna solo i campi forniti (undefined => non toccato; null => azzera).
    const set: Record<string, unknown> = {
      detailsManual: true,
      detailsUpdatedAt: new Date(),
      detailsUpdatedBy: userId,
      updatedAt: new Date(),
    };
    if (details.dataAttivazione !== undefined) set.dataAttivazione = details.dataAttivazione;
    if (details.pdvDestinazione !== undefined) set.pdvDestinazione = details.pdvDestinazione;
    if (details.imei !== undefined) set.imei = details.imei;
    if (details.rata !== undefined) set.rata = details.rata;
    const [row] = await db.update(customerJourneyItems)
      .set(set)
      .where(and(eq(customerJourneyItems.id, id), eq(customerJourneyItems.organizationId, orgId)))
      .returning();
    return row;
  }

  // Salva la ragione sociale del cliente business inserita/corretta a mano.
  // Marca `ragioneSocialeManual` così il reconcile non la sovrascrive più con
  // il suggerimento derivato dall'email. Un valore vuoto azzera sia il campo
  // sia il flag, ripristinando il suggerimento automatico al prossimo reconcile.
  async updateCustomerJourneyRagioneSociale(id: string, orgId: string, ragioneSociale: string | null): Promise<CustomerJourney | undefined> {
    const trimmed = ragioneSociale != null ? String(ragioneSociale).trim() : "";
    const isManual = trimmed !== "";
    const [row] = await db.update(customerJourneys)
      .set({
        ragioneSociale: isManual ? trimmed : null,
        ragioneSocialeManual: isManual,
        updatedAt: new Date(),
      })
      .where(and(eq(customerJourneys.id, id), eq(customerJourneys.organizationId, orgId)))
      .returning();
    return row;
  }

  /**
   * Motore di reconcile: deriva le customer journey dalle vendite BiSuite
   * dell'organizzazione. Una journey si apre quando un cliente registra una
   * nuova attivazione di pista mobile dalla data trigger configurata per
   * l'organizzazione (fallback {@link CJ_DEFAULT_TRIGGER_DATE}). Per i
   * clienti con journey aperta materializza un item per ogni articolo-driver
   * (mobile/fisso/energia/assicurazioni/telefono/protetti) di TUTTE le sue
   * vendite (anche precedenti al trigger), così da mostrare il quadro
   * completo del cross-sell. Lo stato auto (inserito/attivato/stornato) deriva
   * dallo `stato` della vendita; gli stati impostati manualmente
   * (`state_manual`) e le conferme gettone non vengono mai sovrascritti.
   */
  async getCustomerJourneyTriggerDate(orgId: string): Promise<Date> {
    const cfg = await this.getOrgConfig(orgId);
    const raw = (cfg?.config as Record<string, unknown> | null | undefined)?.customerJourneyTriggerDate;
    return parseCjTriggerDate(raw) ?? CJ_DEFAULT_TRIGGER_DATE;
  }

  private readonly cjSimDiagnosticCache = new CjSimDiagnosticCache();

  /** Internal short-lived validation token, NOT the public content version.
   * xmin + ctid identifies each visible tuple version, even for direct SQL writes
   * that do not touch updated_at. Ordered membership detects inserts/deletes.
   * No payload JSON is read. Conservatively covers all sales in the requested
   * insertion period and all CJ/config rows in the tenant: unrelated
   * edits can cause a miss but cannot leak data or permit stale pages.
   * Never persist this token: transaction IDs are not permanent watermarks.
   */
  private async getCjSimDiagnosticToken(tx: DbExecutor, orgId: string, from: string, to: string): Promise<string> {
    const parts = [];
    for (const table of [bisuiteSales, customerJourneyItems, customerJourneys, organizationConfig]) {
      const result = await tx.execute(sql`
        SELECT encode(sha256(convert_to(COALESCE(string_agg(
          id::text || ':' || xmin::text || ':' || ctid::text, ',' ORDER BY id), ''), 'UTF8')), 'hex') AS token
        FROM ${table} WHERE organization_id = ${orgId}
        ${table === bisuiteSales && from ? sql`AND data_vendita >= ${from}::timestamp` : sql``}
        ${table === bisuiteSales && to ? sql`AND data_vendita < ${to}::timestamp + interval '1 day'` : sql``}`);
      parts.push(result.rows[0].token);
    }
    return JSON.stringify(parts);
  }

  /** One MVCC snapshot per request, no reconciliation and no retained raw sale payloads.
   * Hash every authorized input, not counts/max dates: equal-size replacements and
   * economic/manual changes must invalidate older pages too.
   */
  async getCustomerJourneySimDiagnosticPage(
    orgId: string, addettiFilter: string[] | null, filters: CjListFilters,
    from: string, to: string, page: number, detail: boolean,
  ): Promise<CjSimDiagnosticPage> {
    return db.transaction(async tx => {
      const key = JSON.stringify({ orgId, addettiFilter, filters, from, to });
      const token = await this.getCjSimDiagnosticToken(tx, orgId, from, to);
      const cached = this.cjSimDiagnosticCache.get(key, token, page, detail);
      if (cached) return cached;
      const collector = this.cjSimDiagnosticCache.collector();
      const rows = await this.getCustomerJourneyReportRows(orgId, addettiFilter, true, tx);
      const [cfg] = await tx.select({ config: organizationConfig.config }).from(organizationConfig)
        .where(eq(organizationConfig.organizationId, orgId));
      const trigger = formatCjTriggerDate(parseCjTriggerDate(
        (cfg?.config as Record<string, unknown> | undefined)?.customerJourneyTriggerDate,
      ) ?? CJ_DEFAULT_TRIGGER_DATE);
      const selected = filterGettoneByInsertDate(filterGettoneByDate(
        filterGettoneJourneysByFilters(rows, buildGettoneJourneys(rows), filters), trigger, null,
      ), from || null, to || null);
      const hash = createHash("sha256");
      hash.update(JSON.stringify({ orgId, addettiFilter, filters, from, to, trigger, rows }));
      const batches = this.getCustomerJourneyMobileSourceBatches(orgId, addettiFilter, from, to, tx);
      async function* versionedBatches() {
        for await (const batch of batches) {
          // Frame individual sources, independent of DB batch boundaries.
          for (const source of batch) hash.update(JSON.stringify(source) + "\n");
          yield batch;
        }
      }
      const result = await paginateCjMobileSources(
        versionedBatches(), rows, selected, filters, from, to, page, 50, detail,
        collector.add,
      );
      const diagnostics = reconcileCjMobile([], rows, selected, filters, from, to);
      diagnostics.counts = result.counts;
      diagnostics.sourceTotal = result.sourceTotal;
      diagnostics.discrepancy = diagnostics.period - result.counts.admitted;
      const version = hash.digest("hex");
      this.cjSimDiagnosticCache.put(key, token, { ...result, version, diagnostics }, collector.finish());
      return {
        ...result, version,
        // The client must not combine sales with a separately fetched CJ report.
        ...(!detail ? { diagnostics } : {}),
      };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  async setCustomerJourneyTriggerDate(orgId: string, date: string | null): Promise<Date> {
    const parsed = date ? parseCjTriggerDate(date) : null;
    const formatted = parsed ? formatCjTriggerDate(parsed) : null;
    // Serializzato col reconcile (stesso advisory lock per org): un reconcile
    // partito con il trigger precedente non può terminare DOPO questo save e
    // riscrivere un watermark "fresco" (o potare con il perimetro vecchio).
    // Un cambio di data trigger cambia il perimetro delle journey (quali si
    // aprono e quali vanno rimosse) senza che le vendite locali siano
    // cambiate: azzeriamo il watermark così il prossimo caricamento della
    // lista rilancia il reconcile invece di considerarsi "già allineato".
    // Aggiornamento jsonb atomico (niente read-modify-write dell'intera config).
    await db.transaction(async (tx) => {
      await this.lockCustomerJourneyOrg(tx, orgId);
      const patch = formatted
        ? sql`jsonb_build_object('customerJourneyTriggerDate', ${formatted}::text)`
        : sql`'{}'::jsonb`;
      await tx.execute(sql`
        INSERT INTO organization_config (organization_id, config, config_version)
        VALUES (${orgId}, ${patch}, '2.0')
        ON CONFLICT (organization_id) DO UPDATE
          SET config = ((COALESCE(organization_config.config, '{}'::jsonb)
                          - 'customerJourneyReconciledAt' - 'customerJourneyTriggerDate') || ${patch}),
              updated_at = now()`);
    });
    return this.getCustomerJourneyTriggerDate(orgId);
  }

  // Advisory lock transazionale per org: serializza fra loro i reconcile
  // (manuali, post-fetch, stale-check al load pagina) e i cambi di trigger
  // date. Il reconcile ora ELIMINA righe, quindi due snapshot concorrenti non
  // devono mai potare/riscrivere con perimetri diversi.
  private async lockCustomerJourneyOrg(tx: DbExecutor, orgId: string): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`customer-journey:${orgId}`}))`);
  }

  async reconcileCustomerJourneys(orgId: string): Promise<CjReconcileResult> {
    // Tutto il reconcile (lettura trigger + vendite, upsert, pulizia,
    // watermark) gira in UNA transazione sotto advisory lock per org: la data
    // trigger letta qui è garantita corrente per tutta la durata, e un
    // cambio trigger concorrente attende la fine (e poi azzera il watermark).
    return db.transaction(async (tx) => {
      await this.lockCustomerJourneyOrg(tx, orgId);
      return this.reconcileCustomerJourneysLocked(tx, orgId);
    });
  }

  private async reconcileCustomerJourneysLocked(tx: DbExecutor, orgId: string): Promise<CjReconcileResult> {
    const [cfgRow] = await tx.select({ config: organizationConfig.config }).from(organizationConfig)
      .where(eq(organizationConfig.organizationId, orgId));
    const triggerDate = parseCjTriggerDate((cfgRow?.config as Record<string, unknown> | null | undefined)?.customerJourneyTriggerDate)
      ?? CJ_DEFAULT_TRIGGER_DATE;
    // Il watermark va catturato PRIMA di leggere le vendite: se un fetch
    // BiSuite atterra mentre il reconcile è in corso, le vendite arrivate dopo
    // questa lettura hanno un last_seen_at più recente del watermark e
    // verranno riprese dal prossimo stale-check, invece di restare invisibili
    // fino al fetch successivo.
    const [syncRow] = await tx
      .select({ last: sql<Date | null>`max(${bisuiteSales.lastSeenAt})` })
      .from(bisuiteSales)
      .where(eq(bisuiteSales.organizationId, orgId));
    const salesSnapshotAt = syncRow?.last ? new Date(syncRow.last) : null;
    // Scarti visibili: vendite senza CF/P.IVA non possono essere agganciate a
    // nessun cliente. Contiamo separatamente quelle che contengono almeno un
    // articolo di una pista tracciata (le uniche che avrebbero prodotto un
    // contratto in journey), così il numero non viene gonfiato da ricariche,
    // assistenza e accessori dei clienti anonimi.
    let skippedNoIdentity = 0;
    let skippedNoIdentityWithDriver = 0;

    type Anag = {
      customerKey: string; customerType: string;
      nome: string | null; cognome: string | null; ragioneSociale: string | null;
      nominativo: string | null; telefono: string | null; codiceCliente: string | null;
    };
    type Candidate = {
      anag: Anag;
      hasTrigger: boolean;
      triggerSaleId: string | null; triggerBisuiteId: number | null; openedAt: Date | null;
      items: InsertCustomerJourneyItem[];
    };
    const byCustomer = new Map<string, Candidate>();

    // Lettura paginata per keyset su (organization_id, bisuite_id) con proiezione
    // dei soli sotto-campi JSONB usati dal reconcile: evita di caricare in RAM
    // centinaia di MB di raw_data in un colpo solo (su org con ~100k vendite
    // sforava max_memory_restart di PM2 causando 502 Bad Gateway).
    const SALES_BATCH_SIZE = 2000;
    let lastBisuiteId: number | null = null;
    while (true) {
      const salesBatch = await tx
        .select({
          id: bisuiteSales.id,
          bisuiteId: bisuiteSales.bisuiteId,
          dataVendita: bisuiteSales.dataVendita,
          stato: bisuiteSales.stato,
          nomeAddetto: bisuiteSales.nomeAddetto,
          nomeNegozio: bisuiteSales.nomeNegozio,
          cliente: sql<any>`${bisuiteSales.rawData}->'cliente'`,
          articoli: sql<any>`${bisuiteSales.rawData}->'articoli'`,
          addettoNominativo: sql<string | null>`${bisuiteSales.rawData}->'addetto'->>'nominativo'`,
          attivitaNominativo: sql<string | null>`${bisuiteSales.rawData}->'attivita'->>'nominativo'`,
          importoScontrino: sql<string | null>`${bisuiteSales.rawData}->>'importoScontrino'`,
        })
        .from(bisuiteSales)
        .where(
          lastBisuiteId !== null
            ? and(eq(bisuiteSales.organizationId, orgId), gt(bisuiteSales.bisuiteId, lastBisuiteId))
            : eq(bisuiteSales.organizationId, orgId),
        )
        .orderBy(asc(bisuiteSales.bisuiteId))
        .limit(SALES_BATCH_SIZE);

      if (salesBatch.length === 0) break;
      lastBisuiteId = salesBatch[salesBatch.length - 1].bisuiteId;

      for (const sale of salesBatch) {
        const cliente: any = sale.cliente || {};
        const cf = String(cliente.codiceFiscale || "").toUpperCase().trim();
        const piva = String(cliente.piva || "").toUpperCase().trim();
        const tipo = String(cliente.clienteTipo || "").toUpperCase().trim();
        const isAzienda = tipo === "GIURIDICA" || tipo === "PROFESSIONISTA";
        let customerKey = "";
        let customerType = "privato";
        if (isAzienda && piva) { customerKey = piva; customerType = "azienda"; }
        else if (cf) { customerKey = cf; customerType = "privato"; }
        else if (piva) { customerKey = piva; customerType = "azienda"; }
        else {
          // cliente non identificabile: impossibile collegare
          skippedNoIdentity += 1;
          const arts: any[] = Array.isArray(sale.articoli) ? sale.articoli : [];
          if (arts.some((a) => driverFromCategory(a?.categoria?.nome ?? null) != null)) {
            skippedNoIdentityWithDriver += 1;
          }
          continue;
        }

        // BiSuite non fornisce la ragione sociale del cliente in modo
        // strutturato (i campi cliente.ragioneSociale/denominazione sono vuoti
        // o stringhe vuote; il top-level rawData.ragioneSociale è quello del
        // dealer, non del cliente). Per i business proponiamo un suggerimento
        // ricavato dalla parte locale dell'email, che l'operatore può correggere
        // a mano. Normalizziamo i campi testuali: blank/whitespace ⇒ null, così
        // una stringa vuota non blocca il fallback all'email.
        const normStr = (v: unknown): string | null =>
          typeof v === "string" && v.trim() !== "" ? v.trim() : null;
        const ragioneSocialeSuggerita = customerType === "azienda"
          ? (normStr(cliente.ragioneSociale) ?? normStr(cliente.denominazione)
              ?? suggestRagioneSocialeFromEmail(cliente.email))
          : (normStr(cliente.ragioneSociale) ?? normStr(cliente.denominazione));

        const anag: Anag = {
          customerKey, customerType,
          nome: cliente.nome ?? null,
          cognome: cliente.cognome ?? null,
          ragioneSociale: ragioneSocialeSuggerita,
          nominativo: cliente.nominativo ?? cliente.denominazione ?? cliente.ragioneSociale ?? null,
          telefono: cliente.tel1 ?? cliente.tel2 ?? null,
          codiceCliente: cliente.codiceEsterno != null ? String(cliente.codiceEsterno) : null,
        };

        // L'addetto vendita è per-vendita, non è un campo anagrafico del cliente.
        const saleAddetto: string | null = sale.addettoNominativo ?? sale.nomeAddetto ?? null;

        let cand = byCustomer.get(customerKey);
        if (!cand) {
          cand = { anag, hasTrigger: false, triggerSaleId: null, triggerBisuiteId: null, openedAt: null, items: [] };
          byCustomer.set(customerKey, cand);
        } else {
          // mantieni l'anagrafica più completa
          cand.anag = { ...cand.anag, ...Object.fromEntries(Object.entries(anag).filter(([, v]) => v != null && v !== "")) } as Anag;
        }

        const saleDate: Date | null = sale.dataVendita ?? null;
        const stato = String(sale.stato || "").toUpperCase();
        // Un contratto semplicemente letto dalle vendite BiSuite parte da
        // "inserito", il primo stato del processo di tracking: l'avanzamento
        // (in_lavorazione/attivato/pagato/...) è gestito a mano dall'operatore.
        // Le SIM annullate nelle vendite non appartengono alla CJ, neppure
        // come cadute: sono diverse dalle perdite economiche DRMS/manuali.
        // Per gli altri driver resta invariata la gestione dell'annullamento.
        const isAnnullata = stato.includes("ANNULL");
        const autoState: CjItemState = "inserito";
        const autoEconomicState: CjEconomicState | null = isAnnullata ? "annullato" : null;

        const articoli: any[] = Array.isArray(sale.articoli) ? [...sale.articoli].sort((a, b) => Number(a?.id) - Number(b?.id)) : [];
        for (const art of articoli) {
          const categoria = art?.categoria?.nome ?? null;
          const tipologia = art?.tipologia?.nome ?? null;
          const driver = driverFromCategory(categoria);
          if (!driver) continue;
          if (driver === "mobile" && isAnnullata) continue;

          // Trigger journey: nuova attivazione mobile dalla data configurata.
          if (driver === "mobile" && isCjMobileEligible({ categoria, tipologia, descrizione: art?.descrizione })
              && !isAnnullata && saleDate && saleDate >= triggerDate) {
            // Tie-break deterministico a parità di data (l'ordine di lettura
            // delle vendite non è garantito): vince il bisuiteId più basso.
            const candBid = sale.bisuiteId ?? Number.MAX_SAFE_INTEGER;
            const curBid = cand.triggerBisuiteId ?? Number.MAX_SAFE_INTEGER;
            const earlier = !!cand.openedAt && (
              saleDate.getTime() < cand.openedAt.getTime() ||
              (saleDate.getTime() === cand.openedAt.getTime() && candBid < curBid)
            );
            if (!cand.hasTrigger || earlier) {
              cand.hasTrigger = true;
              cand.triggerSaleId = sale.id;
              cand.triggerBisuiteId = sale.bisuiteId ?? null;
              cand.openedAt = saleDate;
            }
          }

          const dett: any = art?.dettaglio || {};
          const parsed = parseVenditaInfo(dett);
          const sub = energiaSubtype(tipologia);
          let pod: string | null = null;
          let pdr: string | null = null;
          if (parsed.podPdr) {
            if (sub === "gas") pdr = parsed.podPdr;
            else if (sub === "luce") pod = parsed.podPdr;
            else pod = parsed.podPdr;
          }
          const modVendita = dett.tipologiaVendita ?? null;

          cand.items.push({
            journeyId: "", // riempito dopo aver creato/recuperato la journey
            organizationId: orgId,
            driver,
            bisuiteSaleId: sale.id,
            bisuiteId: sale.bisuiteId ?? null,
            bisuiteArticleId: art?.id != null ? Number(art.id) : null,
            iccid: parsed.iccid ?? null,
            nome: cliente.nome ?? null,
            cognome: cliente.cognome ?? null,
            cf: cf || null,
            piva: piva || null,
            telefono: cliente.tel1 ?? null,
            codiceCliente: anag.codiceCliente,
            codiceContratto: parsed.codiceContratto ?? null,
            categoria,
            tipologia,
            descrizione: art?.descrizione ?? null,
            canone: dett.canone != null ? String(dett.canone) : null,
            dataInserimento: saleDate,
            dataAttivazione: null,
            addetto: saleAddetto,
            pdvOrigine: sale.attivitaNominativo ?? sale.nomeNegozio ?? null,
            pdvDestinazione: null,
            pod, pdr,
            imei: parsed.imei ?? null,
            importo: dett.prezzo != null ? String(dett.prezzo) : (sale.importoScontrino ?? null),
            // RATA non è disponibile da BiSuite: `importoFinanziato` è il valore
            // totale finanziato del prodotto, NON la rata mensile. Lasciamo il
            // campo vuoto (solo-manuale, come DATA ATTIVAZIONE e PDV DESTINAZIONE).
            rata: null,
            modVendita,
            state: autoState,
            economicState: autoEconomicState,
          });
        }
      }

      if (salesBatch.length < SALES_BATCH_SIZE) break;
    }

    // Upsert in BATCH invece di una query per journey + una per item: su org
    // con molte vendite il loop sequenziale faceva centinaia/migliaia di
    // round-trip al DB, rendendo lento il reconcile (che ora gira anche al load
    // della pagina). Raggruppiamo gli insert in chunk per non superare il
    // limite di parametri di Postgres (~65535).
    const candidates = Array.from(byCustomer.values()).filter((c) => c.hasTrigger);
    byCustomer.clear();
    for (const cand of candidates) {
      const unique = new Map<string, InsertCustomerJourneyItem>();
      for (const it of cand.items) {
        const key = `${it.bisuiteSaleId}:${it.bisuiteArticleId}`;
        const previous = unique.get(key);
        if (!previous) unique.set(key, it);
        else if (previous.iccid !== it.iccid || previous.tipologia !== it.tipologia || previous.driver !== it.driver) {
          previous.iccid = null; // conflicting copies cannot establish a certain association
        }
      }
      cand.items = [...unique.values()];
      const trigger = cand.items.filter(it => it.bisuiteSaleId === cand.triggerSaleId
        && it.driver === "mobile" && isCjMobileEligible(it))
        .sort((a, b) => (a.bisuiteArticleId ?? Number.MAX_SAFE_INTEGER) - (b.bisuiteArticleId ?? Number.MAX_SAFE_INTEGER))[0];
      for (const it of cand.items) it.cjTriggerMobile = it === trigger;
    }
    const chunk = <T>(arr: T[], size: number): T[][] => {
      const out: T[][] = [];
      for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
      return out;
    };

    // 1) Journey: una sola query per chunk. `.returning()` ritorna gli id anche
    // per le righe in conflitto (DO UPDATE), così possiamo collegare gli item.
    const keyToJourneyId = new Map<string, string>();
    // T0 delle journey già esistenti, PRIMA dell'upsert: serve a contare quante
    // journey cambiano data di apertura in questo giro (il T0 è ricalcolato
    // integralmente dalle vendite: se compare una SIM valida più vecchia, o
    // la data trigger è cambiata, la journey NON deve restare bloccata sul
    // trigger con cui era nata).
    const existingT0 = await tx.select({
      customerKey: customerJourneys.customerKey,
      openedAt: customerJourneys.openedAt,
    }).from(customerJourneys).where(eq(customerJourneys.organizationId, orgId));
    const existingT0ByKey = new Map(existingT0.map((r) => [r.customerKey, r.openedAt]));
    let t0MovedBack = 0;
    let t0MovedForward = 0;
    for (const cand of candidates) {
      if (!existingT0ByKey.has(cand.anag.customerKey)) continue;
      const prev = existingT0ByKey.get(cand.anag.customerKey) ?? null;
      const next = cand.openedAt;
      if (!prev || !next) continue;
      if (next.getTime() < prev.getTime()) t0MovedBack += 1;
      else if (next.getTime() > prev.getTime()) t0MovedForward += 1;
    }
    for (const part of chunk(candidates, 500)) {
      const rows = await tx.insert(customerJourneys)
        .values(part.map((cand) => ({
          organizationId: orgId,
          customerKey: cand.anag.customerKey,
          customerType: cand.anag.customerType,
          nome: cand.anag.nome,
          cognome: cand.anag.cognome,
          ragioneSociale: cand.anag.ragioneSociale,
          nominativo: cand.anag.nominativo,
          telefono: cand.anag.telefono,
          codiceCliente: cand.anag.codiceCliente,
          triggerSaleId: cand.triggerSaleId,
          triggerBisuiteId: cand.triggerBisuiteId,
          openedAt: cand.openedAt,
          status: "aperta" as const,
        })))
        .onConflictDoUpdate({
          target: [customerJourneys.organizationId, customerJourneys.customerKey],
          set: {
            customerType: sql`excluded.customer_type`,
            nome: sql`excluded.nome`,
            cognome: sql`excluded.cognome`,
            // Preserva la ragione sociale inserita/corretta a mano; altrimenti
            // aggiorna con il suggerimento derivato da BiSuite/email.
            ragioneSociale: sql`CASE WHEN ${customerJourneys.ragioneSocialeManual} THEN ${customerJourneys.ragioneSociale} ELSE excluded.ragione_sociale END`,
            nominativo: sql`excluded.nominativo`,
            telefono: sql`excluded.telefono`,
            codiceCliente: sql`excluded.codice_cliente`,
            // T0 e vendita trigger seguono SEMPRE la prima attivazione mobile
            // valida (>= data trigger) trovata ora nelle vendite: una journey
            // nata quando quella SIM non era ancora scaricata (o con un'altra
            // data trigger) non deve restare congelata sulla SIM più tarda.
            triggerSaleId: sql`excluded.trigger_sale_id`,
            triggerBisuiteId: sql`excluded.trigger_bisuite_id`,
            openedAt: sql`excluded.opened_at`,
            updatedAt: new Date(),
          },
        })
        .returning({ id: customerJourneys.id, customerKey: customerJourneys.customerKey });
      for (const r of rows) keyToJourneyId.set(r.customerKey, r.id);
    }
    const journeyCount = candidates.length;

    // 2) Item: collega ogni item alla sua journey e deduplica per chiave di
    // conflitto (org, sale, articolo). In un singolo INSERT Postgres non può
    // aggiornare due volte la stessa riga in conflitto, quindi teniamo l'ultima.
    const itemByKey = new Map<string, InsertCustomerJourneyItem>();
    for (const cand of candidates) {
      const journeyId = keyToJourneyId.get(cand.anag.customerKey);
      if (!journeyId) continue;
      for (const item of cand.items) {
        if (item.bisuiteArticleId == null) continue; // serve per la unique key
        item.journeyId = journeyId;
        itemByKey.set(`${item.bisuiteSaleId}::${item.bisuiteArticleId}`, item);
      }
    }
    const allItems = Array.from(itemByKey.values());
    for (const part of chunk(allItems, 500)) {
      await tx.insert(customerJourneyItems)
        .values(part)
        .onConflictDoUpdate({
          target: [customerJourneyItems.organizationId, customerJourneyItems.bisuiteSaleId, customerJourneyItems.bisuiteArticleId],
          set: {
            journeyId: sql`excluded.journey_id`,
            driver: sql`excluded.driver`,
            bisuiteId: sql`excluded.bisuite_id`,
            nome: sql`excluded.nome`,
            cognome: sql`excluded.cognome`,
            cf: sql`excluded.cf`,
            piva: sql`excluded.piva`,
            telefono: sql`excluded.telefono`,
            codiceCliente: sql`excluded.codice_cliente`,
            codiceContratto: sql`excluded.codice_contratto`,
            categoria: sql`excluded.categoria`,
            tipologia: sql`excluded.tipologia`,
            iccid: sql`excluded.iccid`,
            cjTriggerMobile: sql`excluded.cj_trigger_mobile`,
            descrizione: sql`excluded.descrizione`,
            canone: sql`excluded.canone`,
            dataInserimento: sql`excluded.data_inserimento`,
            addetto: sql`excluded.addetto`,
            pdvOrigine: sql`excluded.pdv_origine`,
            pod: sql`excluded.pod`,
            pdr: sql`excluded.pdr`,
            // IMEI e RATA possono essere compilati a mano (BiSuite non li
            // fornisce in modo affidabile): se l'item è stato modificato
            // manualmente, il reconcile li preserva. data_attivazione e
            // pdv_destinazione sono esclusi dall'upsert per lo stesso motivo.
            imei: sql`CASE WHEN ${customerJourneyItems.detailsManual} THEN ${customerJourneyItems.imei} ELSE excluded.imei END`,
            importo: sql`excluded.importo`,
            rata: sql`CASE WHEN ${customerJourneyItems.detailsManual} THEN ${customerJourneyItems.rata} ELSE excluded.rata END`,
            modVendita: sql`excluded.mod_vendita`,
            // Preserva lo stato impostato manualmente; altrimenti aggiorna
            // con lo stato auto derivato dal connettore.
            state: sql`CASE WHEN ${customerJourneyItems.stateManual} THEN ${customerJourneyItems.state} ELSE excluded.state END`,
            // Stato economico: mai azzerato dal reconcile. L'"annullato" da
            // BiSuite riempie solo un item senza esito e non manuale.
            economicState: sql`CASE WHEN ${customerJourneyItems.economicStateManual} THEN ${customerJourneyItems.economicState} ELSE COALESCE(${customerJourneyItems.economicState}, excluded.economic_state) END`,
            updatedAt: new Date(),
          },
        });
    }
    const itemCount = allItems.length;

    // 3) Pulizia delle journey/item NON più qualificati. Il reconcile è
    // derivato integralmente dalla copia locale delle vendite BiSuite (che
    // propaga anche le cancellazioni), quindi tutto ciò che non è stato
    // toccato in questo giro non ha più diritto di esistere: tipicamente
    // journey aperte con una data trigger precedente (es. schede di giugno
    // dopo lo spostamento del trigger a luglio) o item di vendite rimosse
    // lato BiSuite. Senza questa pulizia la lista Schede continuava a
    // mostrare journey che l'Analisi gettoni escludeva già col floor.
    // I dati manuali (stato, IMEI/RATA, ragione sociale) restano intatti
    // sulle journey ancora qualificate: qui si toccano SOLO righe fuori
    // perimetro. Tutto rigorosamente scoped su organization_id.
    const pruned = await this.pruneStaleCustomerJourneys(
      tx,
      orgId,
      Array.from(keyToJourneyId.values()),
      allItems.map((it) => `${it.bisuiteSaleId}::${it.bisuiteArticleId}`),
    );

    // Salva il "watermark" dell'ultima riconciliazione = istante dell'ultima
    // vendita vista (max last_seen_at). Serve a `reconcileCustomerJourneysIfStale`
    // per capire se le vendite locali sono cambiate dall'ultimo reconcile e
    // ricostruire le journey automaticamente, senza che l'utente debba premere
    // "Rigenera da BiSuite".
    // Scritto nella stessa transazione (jsonb atomico): se il commit non
    // avviene, nemmeno il watermark avanza.
    await tx.execute(sql`
      INSERT INTO organization_config (organization_id, config, config_version)
      VALUES (${orgId}, ${salesSnapshotAt ? sql`jsonb_build_object('customerJourneyReconciledAt', ${salesSnapshotAt.toISOString()}::text)` : sql`'{}'::jsonb`}, '2.0')
      ON CONFLICT (organization_id) DO UPDATE
        SET config = ((COALESCE(organization_config.config, '{}'::jsonb) - 'customerJourneyReconciledAt')
                      || ${salesSnapshotAt ? sql`jsonb_build_object('customerJourneyReconciledAt', ${salesSnapshotAt.toISOString()}::text)` : sql`'{}'::jsonb`}),
            updated_at = now()`);
    await tx.execute(sql`UPDATE organization_config
      SET config = config || '{"customerJourneyEligibilityVersion":3}'::jsonb
      WHERE organization_id = ${orgId}`);

    return {
      journeys: journeyCount,
      items: itemCount,
      skippedNoIdentity,
      skippedNoIdentityWithDriver,
      removedJourneys: pruned.journeys,
      removedItems: pruned.items,
      t0MovedBack,
      t0MovedForward,
    };
  }

  /**
   * Elimina, per la sola org indicata, le journey il cui id NON è fra quelle
   * appena riconciliate e gli item (delle journey sopravvissute) la cui
   * chiave (sale::article) non è fra quelle appena riconciliate. Gli item
   * delle journey eliminate cadono per FK ON DELETE CASCADE (conteggiati).
   */
  private async pruneStaleCustomerJourneys(
    tx: DbExecutor,
    orgId: string,
    keepJourneyIds: string[],
    keepItemKeys: string[],
  ): Promise<{ journeys: number; items: number }> {
    // Le liste da conservare viaggiano come UN solo parametro JSON: su org
    // grandi sono migliaia di chiavi e un placeholder per valore sfonderebbe
    // il limite di parametri di Postgres.
    const keepJourneys = JSON.stringify(keepJourneyIds);
    // Gli item delle journey eliminate cadono per FK cascade: contali PRIMA,
    // altrimenti il conteggio `removedItems` li ometterebbe.
    const [cascade] = await tx.select({ n: sql<number>`count(*)::int` }).from(customerJourneyItems)
      .where(and(
        eq(customerJourneyItems.organizationId, orgId),
        sql`${customerJourneyItems.journeyId} IN (
          SELECT ${customerJourneys.id} FROM ${customerJourneys}
           WHERE ${customerJourneys.organizationId} = ${orgId}
             AND ${customerJourneys.id} NOT IN (SELECT jsonb_array_elements_text(${keepJourneys}::jsonb)))`,
      ));
    const cascadedItems = Number(cascade?.n ?? 0);
    const removedJourneys = await tx.delete(customerJourneys)
      .where(and(
        eq(customerJourneys.organizationId, orgId),
        sql`${customerJourneys.id} NOT IN (SELECT jsonb_array_elements_text(${keepJourneys}::jsonb))`,
      ))
      .returning({ id: customerJourneys.id });

    const keepItems = JSON.stringify(keepItemKeys);
    const removedItems = await tx.delete(customerJourneyItems)
      .where(and(
        eq(customerJourneyItems.organizationId, orgId),
        sql`(COALESCE(${customerJourneyItems.bisuiteSaleId}, '') || '::' || COALESCE(${customerJourneyItems.bisuiteArticleId}::text, '')) NOT IN (SELECT jsonb_array_elements_text(${keepItems}::jsonb))`,
      ))
      .returning({ id: customerJourneyItems.id });

    return { journeys: removedJourneys.length, items: cascadedItems + removedItems.length };
  }

  // Watermark dell'ultimo reconcile (ISO string in org config). null se mai.
  async getCustomerJourneyReconciledAt(orgId: string): Promise<Date | null> {
    const cfg = await this.getOrgConfig(orgId);
    const raw = (cfg?.config as Record<string, unknown> | null | undefined)?.customerJourneyReconciledAt;
    if (typeof raw !== "string" || !raw) return null;
    const d = new Date(raw);
    return isNaN(d.getTime()) ? null : d;
  }

  async setCustomerJourneyReconciledAt(orgId: string, at: Date | null): Promise<void> {
    const cfg = await this.getOrgConfig(orgId);
    const config: Record<string, unknown> = { ...((cfg?.config as Record<string, unknown> | null) || {}) };
    if (at) config.customerJourneyReconciledAt = at.toISOString();
    else delete config.customerJourneyReconciledAt;
    await this.upsertOrgConfig(orgId, config, cfg?.configVersion || "2.0");
  }

  // Riconcilia le journey solo se le vendite locali sono cambiate dall'ultimo
  // reconcile (confronto fra max last_seen_at e il watermark salvato). Così le
  // vendite già presenti nel DB perché scaricate da altre pagine compaiono
  // automaticamente nella Customer Journey, senza un reconcile a ogni load.
  async reconcileCustomerJourneysIfStale(orgId: string): Promise<{ reconciled: boolean }> {
    const lastSync = await this.getLastBisuiteSync(orgId);
    if (!lastSync) return { reconciled: false }; // nessuna vendita: niente da fare
    const watermark = await this.getCustomerJourneyReconciledAt(orgId);
    const cfg = await this.getOrgConfig(orgId);
    const eligibilityCurrent = (cfg?.config as any)?.customerJourneyEligibilityVersion === 3;
    if (eligibilityCurrent && watermark && lastSync.getTime() <= watermark.getTime()) {
      return { reconciled: false }; // già allineato
    }
    await this.reconcileCustomerJourneys(orgId);
    return { reconciled: true };
  }

  // Customer Journey: marker persistito "Esita da DRMS in corso"
  async markCjDrmsOutcomeRunStarted(orgId: string, reason: string): Promise<void> {
    await db.insert(cjDrmsOutcomeRuns)
      .values({ organizationId: orgId, reason, startedAt: new Date() })
      .onConflictDoUpdate({ target: cjDrmsOutcomeRuns.organizationId, set: { reason, startedAt: new Date() } });
  }

  async clearCjDrmsOutcomeRun(orgId: string): Promise<void> {
    await db.delete(cjDrmsOutcomeRuns).where(eq(cjDrmsOutcomeRuns.organizationId, orgId));
  }

  async hasCjDrmsOutcomeRun(orgId: string): Promise<boolean> {
    const [row] = await db.select({ organizationId: cjDrmsOutcomeRuns.organizationId })
      .from(cjDrmsOutcomeRuns).where(eq(cjDrmsOutcomeRuns.organizationId, orgId)).limit(1);
    return !!row;
  }

  async listCjDrmsOutcomeRuns(): Promise<CjDrmsOutcomeRun[]> {
    return await db.select().from(cjDrmsOutcomeRuns).orderBy(asc(cjDrmsOutcomeRuns.startedAt));
  }

  // BiSuite Sync Notifications
  async createBisuiteSyncNotification(notif: InsertBisuiteSyncNotification): Promise<BisuiteSyncNotification> {
    const [result] = await db.insert(bisuiteSyncNotifications).values(notif).returning();
    return result;
  }

  async listBisuiteSyncNotifications(
    orgId: string,
    opts: { unreadOnly?: boolean; limit?: number } = {},
  ): Promise<BisuiteSyncNotification[]> {
    const where = opts.unreadOnly
      ? and(eq(bisuiteSyncNotifications.organizationId, orgId), isNull(bisuiteSyncNotifications.readAt))
      : eq(bisuiteSyncNotifications.organizationId, orgId);
    const q = db.select().from(bisuiteSyncNotifications)
      .where(where)
      .orderBy(desc(bisuiteSyncNotifications.createdAt));
    if (opts.limit && opts.limit > 0) {
      return await q.limit(opts.limit);
    }
    return await q;
  }

  async countUnreadBisuiteSyncNotifications(orgId: string): Promise<number> {
    const [row] = await db.select({ c: sql<number>`count(*)::int` })
      .from(bisuiteSyncNotifications)
      .where(and(
        eq(bisuiteSyncNotifications.organizationId, orgId),
        isNull(bisuiteSyncNotifications.readAt),
      ));
    return row?.c ?? 0;
  }

  async markBisuiteSyncNotificationRead(id: string, orgId: string): Promise<void> {
    await db.update(bisuiteSyncNotifications)
      .set({ readAt: new Date() })
      .where(and(
        eq(bisuiteSyncNotifications.id, id),
        eq(bisuiteSyncNotifications.organizationId, orgId),
      ));
  }

  async markAllBisuiteSyncNotificationsRead(orgId: string): Promise<void> {
    await db.update(bisuiteSyncNotifications)
      .set({ readAt: new Date() })
      .where(and(
        eq(bisuiteSyncNotifications.organizationId, orgId),
        isNull(bisuiteSyncNotifications.readAt),
      ));
  }

  /**
   * Cancella le notifiche di sync BiSuite già lette (`read_at` non null) la
   * cui `read_at` è più vecchia di `olderThan`. Le notifiche non lette non
   * vengono mai toccate. Usata dal job notturno per evitare crescita
   * indefinita della tabella.
   */
  async deleteOldReadBisuiteSyncNotifications(olderThan: Date): Promise<{ deleted: number }> {
    const result = await db.delete(bisuiteSyncNotifications)
      .where(and(
        isNotNull(bisuiteSyncNotifications.readAt),
        lt(bisuiteSyncNotifications.readAt, olderThan),
      ))
      .returning({ id: bisuiteSyncNotifications.id });
    return { deleted: result.length };
  }

  // Stato ECONOMICO manuale. `state = null` rimuove l'impostazione manuale e
  // torna all'esito DRMS calcolato (se presente).
  async updateCustomerJourneyItemEconomicState(id: string, orgId: string, state: CjEconomicState | null, userId: string | null): Promise<CustomerJourneyItem> {
    const [cur] = await db.select({
      drmsOutcomeState: customerJourneyItems.drmsOutcomeState,
    }).from(customerJourneyItems)
      .where(and(eq(customerJourneyItems.id, id), eq(customerJourneyItems.organizationId, orgId)));
    const drmsState = cur?.drmsOutcomeState ?? null;
    const manual = state != null;
    const [row] = await db.update(customerJourneyItems)
      .set({
        economicState: manual ? state : drmsState,
        economicStateManual: manual,
        economicStateUpdatedAt: new Date(),
        economicStateUpdatedBy: userId,
        drmsMismatch: manual && drmsState != null && drmsState !== state,
        updatedAt: new Date(),
      })
      .where(and(eq(customerJourneyItems.id, id), eq(customerJourneyItems.organizationId, orgId)))
      .returning();
    return row;
  }

  // Motore di esito DRMS → stato economico (docs/customer-journey.md). Legge
  // TUTTI gli upload DRMS dell'org e tutti gli item CJ, calcola l'esito con la
  // logica pura di shared/customerJourneyDrms.ts e aggiorna gli item: l'esito
  // calcolato e la competenza vengono scritti sempre; lo stato economico solo
  // se non manuale; `drmsMismatch` quando manuale ≠ DRMS. Lo stato operativo
  // NON viene toccato.
  //
  // Performance: NON carica il jsonb `rows` intero (in prod ~50k righe per
  // decine di MB): proietta in SQL solo le colonne usate dal motore
  // (jsonb_array_elements + ->>), così Postgres fa il parsing in C e in Node
  // arrivano solo stringhe corte. La presenza delle CHIAVI di esito (non il
  // valore) è preservata via `?|` per la rilevazione degli upload legacy.
  async applyDrmsOutcomes(orgId: string): Promise<CjDrmsApplySummary> {
    const t0 = Date.now();
    const uploads = await db.select({
      id: drmsUploads.id,
      fileName: drmsUploads.fileName, period: drmsUploads.period, month: drmsUploads.month, year: drmsUploads.year,
    }).from(drmsUploads).where(eq(drmsUploads.organizationId, orgId));
    const rows: DrmsOutcomeRow[] = [];
    if (uploads.length > 0) {
      const outcomeKeys = sql.join([...DRMS_OUTCOME_FIELD_KEYS].map((k) => sql`${k}`), sql`, `);
      const projected = await db.execute(sql`
        SELECT u.id AS upload_id,
               e.value ->> 'SEQ_ID' AS seq_id,
               e.value ->> 'NATURA' AS natura,
               e.value ->> 'TIPO_FONIA' AS tipo_fonia,
               e.value ->> 'COMPETENZA' AS competenza,
               e.value ->> 'CODICE_CONTRATTO' AS codice_contratto,
               e.value ->> 'FISCAL_CODE' AS fiscal_code,
               e.value ->> 'P_IVA_CLIENTE' AS p_iva_cliente,
               e.value ->> 'POD_PDR' AS pod_pdr,
               e.value ->> 'CAUSALE_STORNO' AS causale_storno,
               e.value ->> 'IMPORTO_NUM' AS importo_num,
               e.value ->> 'IMPORTO' AS importo,
               e.value ->> 'DATA_EVENTO' AS data_evento,
               e.value ->> 'TIPO_TRANSAZIONE' AS tipo_transazione,
               e.value ->> 'DESCRIZIONE_EVENTO' AS descrizione_evento,
               (jsonb_typeof(e.value) = 'object' AND e.value ?| ARRAY[${outcomeKeys}]::text[]) AS has_outcome_fields
        FROM drms_uploads u
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(u.rows) = 'array' THEN u.rows ELSE '[]'::jsonb END
        ) AS e(value)
        WHERE u.organization_id = ${orgId}
      `);
      type ProjectedRow = {
        upload_id: string; seq_id: string | null; natura: string | null; tipo_fonia: string | null;
        competenza: string | null; codice_contratto: string | null; fiscal_code: string | null;
        p_iva_cliente: string | null; pod_pdr: string | null; causale_storno: string | null;
        importo_num: string | null; importo: string | null; data_evento: string | null;
        tipo_transazione: string | null; descrizione_evento: string | null; has_outcome_fields: boolean | null;
      };
      for (const p of projected.rows as ProjectedRow[]) {
        const row: DrmsOutcomeRow = {
          SEQ_ID: p.seq_id, NATURA: p.natura, TIPO_FONIA: p.tipo_fonia, COMPETENZA: p.competenza,
          CODICE_CONTRATTO: p.codice_contratto, P_IVA_CLIENTE: p.p_iva_cliente,
          IMPORTO_NUM: p.importo_num, IMPORTO: p.importo, DATA_EVENTO: p.data_evento,
          TIPO_TRANSAZIONE: p.tipo_transazione, DESCRIZIONE_EVENTO: p.descrizione_evento,
          __UPLOAD_ID: p.upload_id,
        };
        // Le chiavi di esito vengono materializzate SOLO se la riga originale
        // le aveva: `drmsRowHasOutcomeFields` ragiona su hasOwnProperty.
        if (p.has_outcome_fields) {
          row.FISCAL_CODE = p.fiscal_code;
          row.POD_PDR = p.pod_pdr;
          row.CAUSALE_STORNO = p.causale_storno;
        }
        rows.push(row);
      }
    }
    const tLoad = Date.now();
    const items = await db.select({
      id: customerJourneyItems.id,
      driver: customerJourneyItems.driver,
      codiceContratto: customerJourneyItems.codiceContratto,
      cf: customerJourneyItems.cf,
      piva: customerJourneyItems.piva,
      pod: customerJourneyItems.pod,
      pdr: customerJourneyItems.pdr,
      dataInserimento: customerJourneyItems.dataInserimento,
      economicState: customerJourneyItems.economicState,
      economicStateManual: customerJourneyItems.economicStateManual,
      drmsOutcomeState: customerJourneyItems.drmsOutcomeState,
      drmsOutcomeSeqId: customerJourneyItems.drmsOutcomeSeqId,
      drmsOutcomeUploadId: customerJourneyItems.drmsOutcomeUploadId,
      drmsCompetenza: customerJourneyItems.drmsCompetenza,
      drmsMismatch: customerJourneyItems.drmsMismatch,
    }).from(customerJourneyItems).where(eq(customerJourneyItems.organizationId, orgId));
    const inputs: DrmsOutcomeItem[] = items.map((it) => ({
      id: it.id,
      driver: it.driver,
      codiceContratto: it.codiceContratto,
      cf: it.cf,
      piva: it.piva,
      pod: it.pod,
      pdr: it.pdr,
      dataInserimento: it.dataInserimento ? it.dataInserimento.toISOString() : null,
    }));
    const { outcomes, summary } = computeDrmsOutcomes(rows, inputs);
    const tCompute = Date.now();
    let updated = 0;
    let mismatches = 0;
    const now = new Date();
    // Update batch: un solo UPDATE ... FROM jsonb_to_recordset per blocco di
    // item cambiati (in prod via tunnel il round-trip per riga dominava la
    // fase "update"). `touch_ts` replica la semantica precedente: timestamp/autore
    // dello stato economico aggiornati SOLO quando lo stato non manuale cambia.
    type DrmsBatchRow = {
      id: string;
      economic_state: string | null;
      touch_ts: boolean;
      drms_competenza: string | null;
      drms_outcome_state: string | null;
      drms_outcome_competenza: string | null;
      drms_outcome_causale: string | null;
      drms_outcome_importo: string | null;
      drms_outcome_seq_id: string | null;
      drms_outcome_upload_id: string | null;
      drms_outcome_match: string | null;
      has_outcome: boolean;
      drms_mismatch: boolean;
    };
    const pending: DrmsBatchRow[] = [];
    for (const it of items) {
      const out = outcomes.get(it.id) ?? null;
      const next = applyOutcomeToState(
        { economicState: it.economicState, economicStateManual: it.economicStateManual, drmsOutcomeState: it.drmsOutcomeState },
        out,
      );
      if (next.mismatch) mismatches += 1;
      const outState = out?.state ?? null;
      const outSeq = out?.seqId ?? null;
      const outUpload = out?.uploadId ?? null;
      const outCompetenza = out?.competenza ?? null;
      const unchanged =
        it.economicState === next.economicState &&
        it.drmsMismatch === next.mismatch &&
        it.drmsOutcomeState === outState &&
        it.drmsOutcomeSeqId === outSeq &&
        it.drmsOutcomeUploadId === outUpload &&
        it.drmsCompetenza === outCompetenza;
      if (unchanged) continue;
      pending.push({
        id: it.id,
        economic_state: next.economicState,
        // Stato scritto dal DRMS (non manuale): tracciamo l'istante.
        touch_ts: !it.economicStateManual && it.economicState !== next.economicState,
        drms_competenza: outCompetenza,
        drms_outcome_state: outState,
        drms_outcome_competenza: out?.outcomeCompetenza ?? null,
        drms_outcome_causale: out?.causale ?? null,
        drms_outcome_importo: out ? String(out.importo) : null,
        drms_outcome_seq_id: outSeq,
        drms_outcome_upload_id: outUpload,
        drms_outcome_match: out?.matchBy ?? null,
        has_outcome: out != null,
        drms_mismatch: next.mismatch,
      });
    }
    const BATCH = 2000;
    for (let i = 0; i < pending.length; i += BATCH) {
      const chunk = pending.slice(i, i + BATCH);
      const res = await db.execute(sql`
        UPDATE customer_journey_items AS c
        SET economic_state = v.economic_state,
            economic_state_updated_at = CASE WHEN v.touch_ts THEN ${now.toISOString()}::timestamp ELSE c.economic_state_updated_at END,
            economic_state_updated_by = CASE WHEN v.touch_ts THEN NULL ELSE c.economic_state_updated_by END,
            drms_competenza = v.drms_competenza,
            drms_outcome_state = v.drms_outcome_state,
            drms_outcome_competenza = v.drms_outcome_competenza,
            drms_outcome_causale = v.drms_outcome_causale,
            drms_outcome_importo = v.drms_outcome_importo,
            drms_outcome_seq_id = v.drms_outcome_seq_id,
            drms_outcome_upload_id = v.drms_outcome_upload_id,
            drms_outcome_match = v.drms_outcome_match,
            drms_outcome_at = CASE WHEN v.has_outcome THEN ${now.toISOString()}::timestamp ELSE NULL END,
            drms_mismatch = v.drms_mismatch,
            updated_at = ${now.toISOString()}::timestamp
        FROM jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb) AS v(
          id text, economic_state text, touch_ts boolean,
          drms_competenza text, drms_outcome_state text, drms_outcome_competenza text,
          drms_outcome_causale text, drms_outcome_importo text, drms_outcome_seq_id text,
          drms_outcome_upload_id text, drms_outcome_match text, has_outcome boolean,
          drms_mismatch boolean
        )
        WHERE c.id = v.id AND c.organization_id = ${orgId}
      `);
      updated += Number(res.rowCount ?? chunk.length);
    }
    const byId = new Map(uploads.map((u) => [u.id, u]));
    const legacyUploads: CjDrmsLegacyUploadInfo[] = summary.legacyUploads.map((l) => {
      const u = byId.get(l.uploadId);
      return {
        uploadId: l.uploadId, rows: l.rows,
        fileName: u?.fileName ?? "", period: u?.period ?? "", month: u?.month ?? 0, year: u?.year ?? 0,
      };
    }).sort((a, b) => a.year - b.year || a.month - b.month);
    if (legacyUploads.length > 0) {
      console.warn(`[cj] applyDrmsOutcomes org=${orgId}: ${legacyUploads.length} upload DRMS senza campi di esito (${summary.legacyRows} righe ignorate per POD/CF): ${legacyUploads.map((l) => `${l.period} ${l.fileName}`).join("; ")}`);
    }
    const tEnd = Date.now();
    console.log(
      `[cj] applyDrmsOutcomes org=${orgId}: uploads=${uploads.length} righe=${rows.length} item=${items.length} ` +
      `esitati=${summary.matched} aggiornati=${updated} — load=${tLoad - t0}ms compute=${tCompute - tLoad}ms update=${tEnd - tCompute}ms totale=${tEnd - t0}ms`,
    );
    return { ...summary, legacyUploads, updated, mismatches, uploads: uploads.length, drmsRows: rows.length };
  }

  // Migrazione one-shot (idempotente) dei valori economici legacy del campo
  // `state` (pagato/annullato/stornato/riaccreditato) nel nuovo campo
  // `economic_state`: operativo = attivato per pagato/riaccreditato, inserito
  // per annullato/stornato; il flag manuale segue quello dello stato.
  async migrateLegacyCustomerJourneyStates(): Promise<number> {
    const legacy = [...CJ_ECONOMIC_STATES];
    const res = await db.execute(sql`
      UPDATE customer_journey_items
      SET economic_state = state,
          economic_state_manual = state_manual,
          economic_state_updated_at = state_updated_at,
          economic_state_updated_by = state_updated_by,
          state = CASE WHEN state IN ('pagato', 'riaccreditato') THEN 'attivato' ELSE 'inserito' END,
          updated_at = now()
      WHERE state IN (${sql.join(legacy.map((v) => sql`${v}`), sql`, `)})
    `);
    return Number((res as unknown as { rowCount?: number }).rowCount ?? 0);
  }
}

export const storage = new DatabaseStorage();
