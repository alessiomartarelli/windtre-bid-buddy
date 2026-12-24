---
name: Deploy prod (incentive-w3) — staged bash, not workflow
description: How to deploy to the prod VPS reliably given tool constraints
---

Deploy `incentive-w3` to the prod VPS by running `scripts/deploy-prod.sh`'s
steps **manually in separate bash calls**, each well under the 120s bash
timeout. Do NOT rely on a temporary workflow.

**Why:** 
- `configureWorkflow` is blocked by a stale server-side counter ("Workflow
  limit exceeded 16/10") that lists already-removed workflows. `restart:true`
  on the code notebook does NOT clear it. Even *updating* an existing workflow
  name trips it. So the "run deploy via temp workflow" trick is unreliable.
- The old fear that `npm run build` exceeds 120s is outdated — build is ~27s.
  The only reason the full `deploy-prod.sh` in one bash call times out is the
  cumulative network steps (scp + schema sync + restart), not the build.

**How to apply (staged, each its own bash call, using $VPS_PASSWORD env):**
1. Build + it also packs: `npm run build` then `tar czf /tmp/incentivew3-deploy.tgz -C dist public index.cjs` (~30s). dist has `index.cjs` + `public/`.
2. scp tarball to `root@85.215.124.207:/tmp/incentivew3-deploy.tgz` (~4s).
3. Schema sync — **OBBLIGATORIO, MAI saltarlo**, anche se "questo deploy non
   tocca il DB": il rischio è proprio dimenticare modifiche a shared/schema.ts
   merge-ate da altri task (è così che sono "sparite le vendite": colonna
   alias RS mai applicata a prod). Open SSH tunnel `-N -L 15432:localhost:5432`,
   read prod DATABASE_URL from `/var/www/incentive-w3/ecosystem.config.cjs`
   (grep the `DATABASE_URL: '...'` line — there is NO .env, app doesn't use
   dotenv), rewrite host→`127.0.0.1:15432`,
   `DATABASE_URL=... npx drizzle-kit push --force`, THEN
   `DATABASE_URL=... npx tsx scripts/verify-prod-schema.ts` (fails on any
   table/column the code expects but prod lacks — deploy must stop if it
   fails), kill tunnel (~10s). pkill of the tunnel makes bash exit 143 —
   harmless.
1b. Don't forget `node scripts/precompress-dist.mjs` BEFORE the tar, or prod
   boot recompresses assets (~15s) instead of loading sidecars (94ms).
3b. Proiezione Vendite: con lo stesso DATABASE_URL tunnelato, `npx tsx scripts/backfill-dw.ts --missing` prima dello swap e di nuovo dopo il restart (riaprire il tunnel). Deve chiudere con "verifica ok", o gli utenti pagano l'attesa alla prima apertura dello storico. Il primo passaggio completo (oltre 100k vendite) può superare il timeout di una chiamata bash: lancialo in background.
4. Swap + restart: `ssh ... "cd /var/www/incentive-w3 && rm -rf dist_old && mv dist dist_old && mkdir dist && tar xzf /tmp/incentivew3-deploy.tgz -C dist && pm2 restart incentive-w3 --update-env"`.
5. Verify: `curl -s -o /dev/null -w '%{http_code}' http://localhost:3001/mystoredesk/` on the VPS ⇒ 200 (root `/` ⇒ 302; old `/incentivew3/*` ⇒ 301 to `/mystoredesk/*`, both in Express and in Nginx). `pm2 list` must show ONLY incentive-w3 (id 15, era 13) restarted; NEVER touch easycashflows (id 9), protecta (id 12), easystripe (id 14).
5b. Nginx: le location `/mystoredesk` devono avere `client_max_body_size 50M;`
   (default 1M ⇒ 413 su salvataggi grandi tipo DRMS ~13MB, la richiesta muore
   in nginx e nei log app non appare nulla — cerca in
   /var/log/nginx/error.log "client intended to send too large body").
   Log app prod: /var/log/incentive-w3/{out,error}.log (non ~/.pm2/logs).
6. Public base path is `/mystoredesk` since the MyStoreDesk rebrand; the app's nginx `location` blocks live in BOTH `/etc/nginx/sites-enabled/incentive-w3` (IP vhost) and `/etc/nginx/sites-enabled/onetapp.it` — keep them in sync, `nginx -t && systemctl reload nginx`.

7. Drift watch: il server prod ricontrolla lo schema al boot e
   ogni giorno alle 07:00 Roma (server/schemaDriftScheduler.ts). La notifica
   Telegram è stata DISATTIVATA su richiesta dell'utente (17 ago 2026):
   le chiavi `TELEGRAM_BOT_TOKEN`/`TELEGRAM_CHAT_ID` sono state RIMOSSE da
   ecosystem.config.cjs (backup in /root/ecosystem.config.cjs.bak-*).
   Il drift viene solo loggato nei log app. NON ri-aggiungere le chiavi
   nei deploy futuri a meno che l'utente non lo chieda.

8. Script Node temporanei eseguiti da `/tmp` sul VPS non risolvono automaticamente
   i moduli dell'app anche se il comando fa `cd` nella directory applicativa:
   impostare `NODE_PATH=/var/www/incentive-w3/node_modules`. Con AES-GCM leggere
   l'auth tag solo dopo `cipher.final()`.
   **Why:** la risoluzione CommonJS parte dalla directory del file script, non dal cwd,
   e `getAuthTag()` prima di `final()` fallisce senza eseguire alcuna scrittura.
   **How to apply:** vale per script di riparazione una tantum caricati in `/tmp`;
   non inserirvi segreti, passarli solo via stdin e verificare il round-trip sul VPS.

To free workflow slots you may `removeWorkflow` finished test workflows; they
are also validation commands, so restore them afterward with
`setValidationCommand({name, command})` (not subject to the workflow limit).
The `deploy-prod.sh` quality gate calls the test scripts directly, so removing
the workflow/validation registrations does NOT weaken the gate.

Per verificare una correzione nel bundle pubblicato, cercare marcatori di
versione o stringhe/regex caratteristiche, non il nome originale dell'helper.
**Why:** la build minifica i nomi delle funzioni; cercare il nome originale
ha dato un falso negativo anche con il codice corretto già pubblicato.
**How to apply:** controlli post-deploy sul bundle, da affiancare a verifiche
dei dati o del comportamento effettivo.

Le richieste frontend devono restare sotto `/mystoredesk/api/`: nel vhost
onetapp.it, `/api/` appartiene a easycashflows, non a incentive-w3.
**Why:** una richiesta CJ senza prefisso ha restituito HTTP 200 con HTML
dell'altra applicazione, causando un errore di parsing presentato come report
non disponibile. Il solo controllo dello status HTTP non rileva questo errore.
**How to apply:** verificare anche content-type e percorso effettivo; per i
test componenti che usano il base path, definire esplicitamente
`import.meta.env.PROD` e coprire almeno il percorso di produzione.
