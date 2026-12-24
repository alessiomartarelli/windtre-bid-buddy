---
name: Proiezione leggera Vendite BiSuite
description: L'elenco Vendite non riceve raw_data ma una proiezione salvata nel DW; un campo nuovo va aggiunto lì e le righe rigenerate.
---

L'elenco di Vendite BiSuite classifica lato client una proiezione ridotta di `raw_data`, salvata dalla sync del Data Warehouse. Il grezzo completo arriva solo col dettaglio del singolo scontrino.

**Why:** un campo letto dall'elenco ma assente dalla proiezione non dà errori: risulta vuoto e altera conteggi o export in silenzio. Le righe già salvate non si rigenerano da sole (l'auto-riallineamento copre solo righe mancanti o più vecchie del fetch).

**How to apply:** quando cambiano classificatori, viste PDV o export della pagina, aggiorna la proiezione e prevedi il rebuild (es. script di backfill) anche in produzione; verifica la parità grezzo/proiezione su dati reali.
