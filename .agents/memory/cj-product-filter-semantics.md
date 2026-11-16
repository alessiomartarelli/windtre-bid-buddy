---
name: Filtri articoli nelle Schede Customer Journey
description: Scelta di granularità per categoria, tipologia, etichetta e canone negli elenchi clienti
---

I filtri articolo delle Schede clienti selezionano i clienti, senza eliminare gli altri articoli dalla loro journey. I valori nello stesso campo sono alternativi; campi diversi devono coincidere sullo stesso articolo. “Etichetta venduta” indica la descrizione BiSuite, non un nuovo campo inventato.

**Why:** l'utente vuole ricerche più specifiche dei KPI, anche multiselezione per canone se disponibile. Incrociare valori presi da articoli diversi produrrebbe falsi risultati; troncare la journey altererebbe i KPI e gli export del cliente.

**How to apply:** usare solo gli articoli già autorizzati per il ruolo corrente per opzioni e corrispondenze; mantenere le schede complete e i filtri KPI cumulabili. Il canone assente non equivale a zero. Questi filtri sono locali alle Schede, non ai report autonomi.

Le opzioni devono essere a cascata: Categoria → Tipologia → Etichetta → Canone. Un menu dipende dai campi precedenti, non dalla propria selezione o dai campi successivi. Cambiare un campo rimuove solo le selezioni successive incompatibili, conservando quelle ancora valide.

**Why:** l'utente ha chiesto che la categoria limiti le tipologie e a seguire etichette e canoni; mostrare sempre tutte le opzioni produce combinazioni inutilizzabili.

**How to apply:** mantenere la multiselezione in ogni campo e lasciare i menu a monte espandibili anche con selezioni più specifiche a valle.
