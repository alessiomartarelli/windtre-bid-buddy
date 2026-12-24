/**
 * Script CLI per popolare il mini Data Warehouse BiSuite dallo storico già
 * salvato in `bisuite_sales`, a batch a bassa RAM.
 *
 * Uso (con `[orgId]` opzionale; senza, tutte le organizzazioni):
 *   npx tsx scripts/backfill-dw.ts [orgId]            # ricostruisce tutto e chiude i mesi storici
 *   npx tsx scripts/backfill-dw.ts --missing [orgId]  # solo vendite mancanti/vecchie (usato dal deploy)
 *   npx tsx scripts/backfill-dw.ts --check [orgId]    # solo verifica, non scrive nulla
 *
 * `--missing` e `--check` escono con errore se resta anche una sola vendita
 * senza proiezione. Se cambia il contenuto della proiezione serve la
 * ricostruzione completa: `--missing` non rigenera le righe già presenti.
 */
import { db, pool } from "../server/db";
import { organizations } from "@shared/schema";
import {
  backfillDwForOrg,
  countDwPendingSales,
  prepareDwHistory,
} from "../server/bisuiteDataWarehouse";

async function main() {
  const args = process.argv.slice(2).map((a) => a.trim()).filter(Boolean);
  const flags = args.filter((a) => a.startsWith("--"));
  const unknown = flags.filter((f) => f !== "--missing" && f !== "--check");
  // Un flag sbagliato non deve far partire per errore la ricostruzione completa.
  if (unknown.length > 0) throw new Error(`opzione sconosciuta: ${unknown.join(" ")}`);
  const checkOnly = flags.includes("--check");
  const missingOnly = flags.includes("--missing");
  const targetOrgId = args.find((a) => !a.startsWith("--"));

  if (!checkOnly) {
    const orgIds = targetOrgId
      ? [targetOrgId]
      : (await db.select({ id: organizations.id }).from(organizations)).map((o) => o.id);

    console.log(`[dw-backfill] avvio su ${orgIds.length} organizzazioni...`);
    for (const orgId of orgIds) {
      const t0 = Date.now();
      if (missingOnly) {
        const synced = await prepareDwHistory(orgId);
        if (synced > 0) {
          console.log(`[dw-backfill] org=${orgId} preparate=${synced} (${Date.now() - t0}ms)`);
        }
      } else {
        const res = await backfillDwForOrg(orgId, { batchSize: 400 });
        console.log(
          `[dw-backfill] org=${orgId} vendite=${res.salesProcessed} articoli=${res.itemsProcessed} ` +
            `giorni=${res.daysRebuilt} mesi_chiusi=${res.closedMonthsMarked.length} (${Date.now() - t0}ms)`,
        );
      }
    }
  }

  if (checkOnly || missingOnly) {
    const pending = await countDwPendingSales(targetOrgId);
    for (const p of pending) {
      console.error(`[dw-backfill] org=${p.orgId} vendite SENZA proiezione: ${p.pending}`);
    }
    if (pending.length > 0) throw new Error("verifica fallita");
    console.log("[dw-backfill] verifica ok: nessuna vendita senza proiezione.");
  }
  console.log("[dw-backfill] completato.");
}

main()
  .then(() => pool.end())
  .catch((err) => {
    console.error("[dw-backfill] ERRORE:", err);
    process.exit(1);
  });
