/**
 * Script CLI di backfill idempotente e paginato a bassa RAM per popolare il
 * mini Data Warehouse BiSuite (`dw_sales`, `dw_sale_items`, `dw_daily_summary`,
 * `bisuite_sync_months`) dallo storico già salvato in `bisuite_sales`.
 *
 * Uso:
 *   npx tsx scripts/backfill-dw.ts                 # tutte le organizzazioni
 *   npx tsx scripts/backfill-dw.ts <orgId>         # singola organizzazione
 */
import { db } from "../server/db";
import { organizations } from "@shared/schema";
import { backfillDwForOrg } from "../server/bisuiteDataWarehouse";

async function main() {
  const targetOrgId = process.argv[2]?.trim();
  const orgIds = targetOrgId
    ? [targetOrgId]
    : (await db.select({ id: organizations.id }).from(organizations)).map((o) => o.id);

  console.log(`[dw-backfill] avvio backfill su ${orgIds.length} organizzazioni...`);
  for (const orgId of orgIds) {
    const t0 = Date.now();
    const res = await backfillDwForOrg(orgId, { batchSize: 400 });
    const ms = Date.now() - t0;
    console.log(
      `[dw-backfill] org=${orgId} vendite=${res.salesProcessed} articoli=${res.itemsProcessed} ` +
        `giorni=${res.daysRebuilt} mesi_chiusi=${res.closedMonthsMarked.length} (${ms}ms)`,
    );
  }
  console.log("[dw-backfill] completato.");
  process.exit(0);
}

main().catch((err) => {
  console.error("[dw-backfill] ERRORE:", err);
  process.exit(1);
});
