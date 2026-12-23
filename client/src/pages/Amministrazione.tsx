import { useState, useMemo, useEffect, useDeferredValue, lazy, Suspense } from "react";
// Note: lazy/Suspense usati per code-splitting di FinplanApp (~200KB) in modo che il
// bundle iniziale di Amministrazione non lo trascini quando l'utente non apre Analisi.
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { apiUrl } from "@/lib/basePath";
import { AppNavbar } from "@/components/AppNavbar";
import { PageLoadingSkeleton, DataTableSkeleton } from "@/components/skeletons";
import {
  emptyIncassoTotals,
  INCASSO_ITEMS_CONFIG,
  toNum,
  type IncassoTotals,
  type IvaCategoria,
} from "@/lib/incassoUtils";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { FilterBar, FilterField } from "@/components/ui/filter-bar";
import { ScrollableTable } from "@/components/ui/scrollable-table";
import { MultiSelectFilter } from "@/components/ui/multi-select-filter";
import {
  BookOpen, Receipt, Loader2, Download, Search, AlertTriangle, HelpCircle, FileText,
  Calendar, CalendarDays, Store, Building2, RefreshCw, Wallet,
  LineChart, Database,
} from "lucide-react";
import { BASE_PATH } from "@/lib/basePath";
import * as XLSX from "xlsx";
import {
  buildBilancioIvaSheet,
  BILANCIO_IVA_SHEET_NAME,
  type CreditoStatus,
} from "@shared/bilancioIvaExport";
import { normalizeRsName } from "@shared/ragioneSociale";
import ControlloGestione from "@/pages/ControlloGestione";
import { useEnabledModules } from "@/hooks/useEnabledModules";
import { FinPlanSetupWizard } from "@/components/FinPlanSetupWizard";
// Shell React di FinPlan (Task #142-#148): default del tab Analisi dopo il
// cutover finale. L'iframe HTML standalone è stato rimosso.
const FinplanApp = lazy(() => import("@/components/finplan/FinplanApp"));

type TabKey = "contabile" | "iva" | "controllo" | "analisi";
const TAB_KEYS: TabKey[] = ["contabile", "iva", "controllo", "analisi"];
function isTabKey(v: string): v is TabKey {
  return (TAB_KEYS as string[]).includes(v);
}

function pad2(n: number) { return String(n).padStart(2, "0"); }

/** Primo/ultimo giorno del mese di una data, come YYYY-MM-DD. */
function currentMonthRangeYMD(): { from: string; to: string } {
  const d = new Date();
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const first = `${y}-${pad2(m)}-01`;
  const lastDay = new Date(y, m, 0).getDate();
  const last = `${y}-${pad2(m)}-${pad2(lastDay)}`;
  return { from: first, to: last };
}

/** "DD/MM/YYYY" da una stringa YYYY-MM-DD. */
function ymdToItalian(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

const fmtCurrency = (v: number) =>
  v.toLocaleString("it-IT", { style: "currency", currency: "EUR" });

const fmtDate = (s: string | null) => {
  if (!s) return "";
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  return d.toLocaleDateString("it-IT");
};

/**
 * Estrae anno/mese/giorno della data nel fuso orario italiano (Europe/Rome),
 * indipendentemente dal fuso del browser/server. Restituisce null se invalida.
 * Necessario perché BiSuite invia timestamp wall-time italiani che, una volta
 * passati per JS Date, possono ricadere nel giorno precedente in altri fusi.
 */
function italianYMD(dateStr: string | null | undefined): { year: number; month: number; day: number } | null {
  if (!dateStr) return null;
  // Caso 1: stringa "naive" (senza Z né offset, es. "2026-04-01T00:15:00" o
  // "2026-04-01 00:15:00"). I timestamp BiSuite sono wall-time italiani:
  // estraiamo Y-M-D direttamente dalla stringa, senza far passare da Date()
  // che li interpreterebbe nel fuso del browser/server.
  const naive = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?)?$/.exec(dateStr);
  if (naive) {
    return { year: +naive[1], month: +naive[2], day: +naive[3] };
  }
  // Caso 2: ISO con TZ ("...Z" o "...+02:00"). Convertiamo in Europe/Rome.
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Rome",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => parseInt(parts.find(p => p.type === t)?.value || "0", 10);
  const year = get("year");
  const month = get("month");
  const day = get("day");
  if (!year || !month || !day) return null;
  return { year, month, day };
}

interface IvaRow {
  saleId: string;
  bisuiteId: number;
  data: string | null;
  dataMs: number;
  codicePos: string;
  nomeNegozio: string;
  ragioneSociale: string;
  nomeCliente: string;
  codiceArticolo: string;
  categoria: string;
  tipologia: string;
  descrizione: string;
  tipo: string;
  /** Aliquota normalizzata (4/5/10/22 se standard, valore esatto se non std). */
  aliquota: number;
  /** Aliquota grezza calcolata dagli importi, prima dello snap. */
  aliquotaCalcolata: number;
  imponibile: number;
  imposta: number;
  lordo: number;
  fiscalCategory: IvaCategoria;
  naturaCode: string | null;
}

const FISCAL_CATEGORY_LABELS: Record<IvaCategoria, string> = {
  standard: "Standard",
  non_standard: "Non standard",
  natura: "Non imponibile",
  da_verificare: "Da verificare",
  fuori_scontrino: "Fuori scontrino",
};

const FISCAL_CATEGORY_BADGE: Record<IvaCategoria, "default" | "secondary" | "destructive" | "outline"> = {
  standard: "default",
  non_standard: "destructive",
  natura: "secondary",
  da_verificare: "destructive",
  fuori_scontrino: "outline",
};

const FISCAL_CATEGORY_SHORT: Record<IvaCategoria, string> = {
  standard: "STD",
  non_standard: "N-STD",
  natura: "N.IMP",
  da_verificare: "VRF",
  fuori_scontrino: "F.SC",
};

interface RiepilogoBucket {
  pezzi: number;
  imponibile: number;
  imposta: number;
  lordo: number;
}

interface IvaRiepilogo {
  standardArr: Array<{ aliquota: number } & RiepilogoBucket>;
  nonStandardArr: Array<{ aliquota: number } & RiepilogoBucket>;
  naturaArr: Array<{ code: string } & RiepilogoBucket>;
  daVerificare: RiepilogoBucket;
  fuoriScontrino: RiepilogoBucket;
}

interface ContabileAggRow {
  key: string;
  dataDay: string;
  dataMs: number;
  codicePos: string;
  nomeNegozio: string;
  scontrini: number;
  totale: number;
  incasso: IncassoTotals;
}

interface PrimaNotaRsGroup {
  rs: string;
  salesCount: number;
  contabileAggRows: ContabileAggRow[];
  contabileTotals: {
    totale: number;
    incasso: IncassoTotals;
    counts: IncassoTotals;
  };
  ivaRiepilogo: IvaRiepilogo;
  ivaTotals: {
    imponibile: number;
    imposta: number;
    lordo: number;
    pezzi: number;
  };
  ivaTotalCount: number;
  ivaFilteredCount: number;
  ivaRows: IvaRow[];
}

interface PrimaNotaResponse {
  pdvOptions: Array<[string, string]>;
  rsOptions: string[];
  rsGroups: PrimaNotaRsGroup[];
  totalSalesCount: number;
  contabileTotals: {
    totale: number;
    incasso: IncassoTotals;
    counts: IncassoTotals;
  };
  ivaRiepilogo: IvaRiepilogo;
  ivaTotals: {
    imponibile: number;
    imposta: number;
    lordo: number;
    pezzi: number;
  };
  ivaAlerts: {
    nonStandard: { scontrini: number; lordo: number };
    daVerificare: { scontrini: number; lordo: number };
  };
  ivaTotalCount: number;
  ivaFilteredCount: number;
  bilancioIvaDebitoByRs: Array<{ rs: string; debito: number }>;
  coverage: {
    closedMonths: string[];
    openMonths: string[];
    totalRequestedMonths: number;
    allClosed: boolean;
  };
}

const EMPTY_IVA_RIEPILOGO: IvaRiepilogo = {
  standardArr: [],
  nonStandardArr: [],
  naturaArr: [],
  daVerificare: { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 },
  fuoriScontrino: { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 },
};

const EMPTY_IVA_TOTALS = { imponibile: 0, imposta: 0, lordo: 0, pezzi: 0 };

const EMPTY_CONTABILE_TOTALS = {
  totale: 0,
  incasso: emptyIncassoTotals(),
  counts: emptyIncassoTotals(),
};

const EMPTY_IVA_ALERTS = {
  nonStandard: { scontrini: 0, lordo: 0 },
  daVerificare: { scontrini: 0, lordo: 0 },
};

interface IvaExportRow {
  Data: string;
  "ID Scontrino": number;
  "Codice POS": string;
  "Punto Vendita": string;
  "Ragione Sociale": string;
  Cliente: string;
  "Codice Articolo": string;
  Categoria: string;
  Tipologia: string;
  Descrizione: string;
  Tipo: string;
  "Categoria Fiscale": string;
  Natura: string;
  "Aliquota %": number | string;
  "Aliquota Calcolata %": number | string;
  Imponibile: number | string;
  Imposta: number | string;
  Lordo: number | string;
}

interface RiepilogoIvaRow {
  Gruppo: string;
  Pezzi: number;
  Imponibile: number | string;
  Imposta: number | string;
  Lordo: number | string;
}

export default function Amministrazione() {
  const { profile, loading } = useAuth();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const initialRange = useMemo(() => currentMonthRangeYMD(), []);
  const [fromDate, setFromDate] = useState<string>(initialRange.from);
  const [toDate, setToDate] = useState<string>(initialRange.to);
  const [filterPdv, setFilterPdv] = useState<string[]>([]);
  const [filterRs, setFilterRs] = useState<string>("all");
  const [search, setSearch] = useState("");
  // useDeferredValue per il typing fluido nel campo Cerca: il filtro pesante
  // viene applicato con priorità più bassa, mentre l'input mantiene il focus.
  const deferredSearch = useDeferredValue(search);
  const [tab, setTab] = useState<TabKey>(() => {
    if (typeof window !== "undefined") {
      const h = window.location.hash.replace(/^#/, "");
      if (isTabKey(h)) return h as TabKey;
    }
    return "contabile";
  });
  const { isEnabled: isModEnabled } = useEnabledModules();
  const cdgEnabled = isModEnabled('controllo_gestione');
  const amministrazioneEnabled = isModEnabled('amministrazione');
  useEffect(() => {
    if (typeof window === "undefined") return;
    const newHash = tab === "contabile" ? "" : `#${tab}`;
    if (window.location.hash !== newHash) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search + newHash);
    }
  }, [tab]);
  // Se l'utente atterra su #controllo ma il modulo è disabilitato, ripiega su contabile.
  // Viceversa, se è abilitato solo controllo_gestione (non amministrazione),
  // forza il tab a "controllo" così l'utente vede CdG senza tab BiSuite vuote.
  useEffect(() => {
    if (tab === "controllo" && !cdgEnabled) setTab("contabile");
    else if (!amministrazioneEnabled && cdgEnabled && tab !== "controllo" && tab !== "analisi") setTab("controllo");
  }, [tab, cdgEnabled, amministrazioneEnabled]);
  const [escludiZero, setEscludiZero] = useState<boolean>(false);
  const [ivaCategoryFilter, setIvaCategoryFilter] = useState<IvaCategoria | "all">("all");
  const [selectedRs, setSelectedRs] = useState<string>("all");
  // ── FinPlan setup wizard (Task #131) ──
  // La prima volta che un'org senza preload e senza dati FinPlan apre il
  // tab Analisi, mostriamo un wizard di import iniziale al posto della
  // shell React. Si dismette via "Salta" o al completamento del salvataggio
  // (flag in localStorage scoped per orgId). Per le org Cms Group (con
  // preload) non viene mai mostrato.
  const [finplanSetupDismissed, setFinplanSetupDismissed] = useState(false);
  // Query keys org-scoped: switch utente/org nella stessa sessione non
  // riusa lo stato di gating dell'org precedente (staleTime: Infinity
  // sul queryClient di default).
  const finplanDataQuery = useQuery<{ data: unknown; updatedAt: string | null }>({
    queryKey: ["/api/finplan", profile?.organizationId],
    queryFn: async () => {
      const res = await fetch(`${BASE_PATH}/api/finplan`, { credentials: "include" });
      if (!res.ok) throw new Error(`${res.status}`);
      return res.json();
    },
    enabled: tab === "analisi" && !!profile?.organizationId,
  });
  // Post Task #148 (cutover): niente più preload status query. Il wizard
  // si decide solo da `updatedAt` su /api/finplan + flag di dismiss locale.
  const finplanNeedsSetup = (() => {
    if (tab !== "analisi") return false;
    if (!profile?.organizationId) return false;
    if (finplanSetupDismissed) return false;
    // Una volta marcato come "fatto"/"saltato" in localStorage non
    // rimostriamo il wizard nelle sessioni successive.
    try {
      const k1 = `finplan_setup_done__org_${profile.organizationId}`;
      const k2 = `finplan_setup_skipped__org_${profile.organizationId}`;
      if (localStorage.getItem(k1) || localStorage.getItem(k2)) return false;
    } catch { /* ignore */ }
    if (finplanDataQuery.isLoading) return false;
    // Se la query è in errore (rete giù, 5xx) NON mostriamo il wizard:
    // meglio lasciare la shell React attiva che sovrapporre un wizard
    // a un'org che potrebbe già avere dati salvati.
    if (finplanDataQuery.isError) return false;
    if (finplanDataQuery.data?.updatedAt) return false;
    return true;
  })();
  // Finché la query di gating non è risolta (loading) non vogliamo
  // mostrare la shell React né il wizard. In caso di errore lasciamo
  // passare la shell React come fallback sicuro.
  const finplanGatingResolved =
    tab !== "analisi" ||
    !profile?.organizationId ||
    !finplanDataQuery.isLoading ||
    finplanDataQuery.isError;

  const orgId = profile?.organizationId || "";
  const isAuthorized = !!profile && ["admin", "super_admin"].includes(profile.role);
  const queryClient = useQueryClient();
  const [exportingIva, setExportingIva] = useState(false);

  const refreshMutation = useMutation({
    mutationFn: async (force?: boolean) => {
      const res = await fetch(apiUrl("/api/bisuite-fetch"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          start_date: fromDate,
          end_date: toDate,
          force: force === true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Errore durante l'aggiornamento");
      return data as {
        count?: number;
        totalFromApi?: number;
        message?: string;
        partial?: boolean;
        failedMonths?: string[];
        skippedMonths?: string[];
      };
    },
    onSuccess: (data) => {
      const partial = !!data.partial;
      const failedMonths = Array.isArray(data.failedMonths) ? data.failedMonths : [];
      if (partial) {
        toast({
          title: "Sync parziale",
          description:
            (data.message || `Importate ${data.count ?? 0} vendite da BiSuite`) +
            (failedMonths.length > 0
              ? ` Mesi non aggiornati: ${failedMonths.join(", ")}. Premi di nuovo "Aggiorna" per riprovare.`
              : ""),
          className: "bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950 dark:border-amber-900 dark:text-amber-300",
        });
      } else {
        toast({
          title: "Dati aggiornati",
          description: data.message || `Importate ${data.count ?? 0} vendite da BiSuite`,
        });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/bisuite-dw/prima-nota"] });
      queryClient.invalidateQueries({ queryKey: ["/api/bisuite-sales"] });
    },
    onError: (err: Error) => {
      toast({
        title: "Errore aggiornamento",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  useEffect(() => {
    if (!loading && profile && !isAuthorized) {
      toast({
        title: "Accesso non autorizzato",
        description: "Solo amministratori possono accedere alla pagina Amministrazione.",
        variant: "destructive",
      });
      setLocation("/");
    }
  }, [loading, profile, isAuthorized, toast, setLocation]);

  const filterPdvParam = useMemo(() => filterPdv.join(","), [filterPdv]);

  const { data: primaNota, isLoading } = useQuery<PrimaNotaResponse>({
    queryKey: [
      "/api/bisuite-dw/prima-nota",
      orgId,
      fromDate,
      toDate,
      filterPdvParam,
      filterRs,
      deferredSearch,
      escludiZero,
      ivaCategoryFilter,
    ],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (orgId) params.set("organization_id", orgId);
      params.set("from", fromDate);
      params.set("to", toDate);
      if (filterPdvParam) params.set("pdv", filterPdvParam);
      if (filterRs !== "all") params.set("rs", filterRs);
      if (deferredSearch) params.set("search", deferredSearch);
      params.set("escludiZero", escludiZero ? "true" : "false");
      if (ivaCategoryFilter !== "all") params.set("ivaCategory", ivaCategoryFilter);
      const res = await fetch(apiUrl(`/api/bisuite-dw/prima-nota?${params.toString()}`), {
        credentials: "include",
      });
      if (!res.ok) throw new Error("Errore nel caricamento Prima Nota");
      return res.json();
    },
    enabled: !!orgId && isAuthorized && !!fromDate && !!toDate,
    placeholderData: (prev) => prev,
  });

  // ── Spese CdG del periodo (per il Bilancio IVA debito/credito) ──
  // Criterio lato spese: data di PAGAMENTO nel range Dal–Al (coerente col
  // registro per cassa). 401/403 (modulo CdG non accessibile) => sezione
  // senza credito, senza rompere la pagina.
  const cdgSpeseBilancioQ = useQuery<Array<{ ragioneSociale?: string | null; iva?: string | number | null }> | null>({
    queryKey: ["/api/cdg/spese", "bilancio-iva", orgId, fromDate, toDate],
    queryFn: async () => {
      const params = new URLSearchParams({ from: fromDate, to: toDate });
      const res = await fetch(apiUrl(`/api/cdg/spese?${params.toString()}`), { credentials: "include" });
      if (res.status === 401 || res.status === 403) return null; // niente accesso CdG
      if (!res.ok) throw new Error("Errore nel caricamento spese CdG");
      return res.json();
    },
    enabled: !!orgId && isAuthorized && !!fromDate && !!toDate,
  });

  const pdvOptions = useMemo(() => primaNota?.pdvOptions ?? [], [primaNota]);

  // Opzioni per il selettore multi-PDV condiviso (Task #466).
  const pdvMultiOptions = useMemo(
    () => pdvOptions.map(([code, name]) => ({ value: code, label: `${name} (${code})` })),
    [pdvOptions],
  );

  const rsOptions = useMemo(() => primaNota?.rsOptions ?? [], [primaNota]);
  const rsGroups = useMemo(() => primaNota?.rsGroups ?? [], [primaNota]);
  const totalSalesCount = primaNota?.totalSalesCount ?? 0;
  const contabileTotals = primaNota?.contabileTotals ?? EMPTY_CONTABILE_TOTALS;
  const ivaRiepilogo = primaNota?.ivaRiepilogo ?? EMPTY_IVA_RIEPILOGO;
  const ivaTotals = primaNota?.ivaTotals ?? EMPTY_IVA_TOTALS;
  const ivaAlerts = primaNota?.ivaAlerts ?? EMPTY_IVA_ALERTS;
  const ivaTotalCount = primaNota?.ivaTotalCount ?? 0;
  const ivaFilteredCount = primaNota?.ivaFilteredCount ?? 0;
  const dwCoverage = primaNota?.coverage ?? null;

  const ivaRows = useMemo(
    () => rsGroups.flatMap((g) => g.ivaRows),
    [rsGroups],
  );

  const goToIvaCategory = (cat: IvaCategoria) => {
    setIvaCategoryFilter(cat);
    setTab("iva");
  };

  // ── Bilancio IVA per Ragione Sociale: debito (imposta vendite da DW) vs credito
  // (IVA spese CdG). Join per nome normalizzato (trim/case/spazi); RS presenti
  // solo da un lato compaiono con l'altro valore a 0.
  const bilancioIva = useMemo(() => {
    const norm = normalizeRsName;
    const SENZA_RS = "— Senza Ragione Sociale —";
    const map = new Map<string, { rs: string; debito: number; credito: number }>();
    const ensure = (name: string | null | undefined) => {
      const display = (name || "").trim() || SENZA_RS;
      const key = norm(display);
      let e = map.get(key);
      if (!e) { e = { rs: display, debito: 0, credito: 0 }; map.set(key, e); }
      return e;
    };
    for (const r of primaNota?.bilancioIvaDebitoByRs ?? []) ensure(r.rs).debito += r.debito;
    for (const s of cdgSpeseBilancioQ.data ?? []) ensure(s.ragioneSociale).credito += toNum(s.iva);
    let rows = Array.from(map.values()).map((e) => ({ ...e, saldo: e.debito - e.credito }));
    if (selectedRs !== "all") rows = rows.filter((e) => norm(e.rs) === norm(selectedRs));
    rows.sort((a, b) => a.rs.localeCompare(b.rs));
    const tot = rows.reduce(
      (acc, e) => ({ debito: acc.debito + e.debito, credito: acc.credito + e.credito, saldo: acc.saldo + e.saldo }),
      { debito: 0, credito: 0, saldo: 0 },
    );
    return { rows, tot, cdgNonAccessibile: cdgSpeseBilancioQ.data === null };
  }, [primaNota?.bilancioIvaDebitoByRs, cdgSpeseBilancioQ.data, selectedRs]);

  const displayedRsGroups = useMemo(
    () => (selectedRs === "all" ? rsGroups : rsGroups.filter((g) => normalizeRsName(g.rs) === normalizeRsName(selectedRs))),
    [rsGroups, selectedRs],
  );

  useEffect(() => {
    if (selectedRs !== "all" && !rsGroups.some((g) => normalizeRsName(g.rs) === normalizeRsName(selectedRs))) {
      setSelectedRs("all");
    }
  }, [rsGroups, selectedRs]);

  const fetchFullIvaRowsForExport = async (): Promise<IvaRow[]> => {
    if (ivaFilteredCount <= ivaRows.length) return ivaRows;
    const params = new URLSearchParams();
    if (orgId) params.set("organization_id", orgId);
    params.set("from", fromDate);
    params.set("to", toDate);
    if (filterPdvParam) params.set("pdv", filterPdvParam);
    if (filterRs !== "all") params.set("rs", filterRs);
    if (deferredSearch) params.set("search", deferredSearch);
    params.set("escludiZero", escludiZero ? "true" : "false");
    if (ivaCategoryFilter !== "all") params.set("ivaCategory", ivaCategoryFilter);
    const res = await fetch(apiUrl(`/api/bisuite-dw/prima-nota/iva-export?${params.toString()}`), {
      credentials: "include",
    });
    if (!res.ok) throw new Error("Errore nel recupero dettaglio IVA per l'export");
    const json = (await res.json()) as { rows: IvaRow[] };
    return json.rows ?? [];
  };

  const periodSuffix = `${fromDate}_${toDate}`;

  const buildContabileAggregato = () => {
    type AggExportRow = Record<string, string | number>;

    const COLUMNS = [
      "Data", "Ragione Sociale", "PDV", "Codice POS", "Scontrini", "Totale",
      "Contanti", "POS", "Finanziato", "VAR",
      "Non scontrino Cont./POS",
      "Bonifici", "Assegni", "Buoni", "Coupon", "Altri",
    ] as const;

    const emptyRow = (): AggExportRow =>
      Object.fromEntries(COLUMNS.map((c) => [c, ""])) as AggExportRow;

    const sheet: AggExportRow[] = [];

    // Aggregato per giorno × PDV all'interno di ogni Ragione Sociale,
    // più una riga subtotale per RS. Rispetta i filtri attivi (filteredSales).
    const grandTotals = {
      scontrini: 0,
      totale: 0,
      incasso: Object.fromEntries(INCASSO_ITEMS_CONFIG.map((c) => [c.key, 0])) as Record<keyof IncassoTotals, number>,
    };

    for (const g of rsGroups) {
      for (const a of g.contabileAggRows) {
        const row = emptyRow();
        row["Data"] = fmtDate(a.dataDay);
        row["Ragione Sociale"] = g.rs;
        row["PDV"] = a.nomeNegozio;
        row["Codice POS"] = a.codicePos;
        row["Scontrini"] = a.scontrini;
        row["Totale"] = a.totale;
        row["Contanti"] = a.incasso.contanti;
        row["POS"] = a.incasso.pos;
        row["Finanziato"] = a.incasso.finanziato;
        row["VAR"] = a.incasso.var;
        row["Non scontrino Cont./POS"] = (a.incasso.nonScontrinato || 0) + (a.incasso.nonScontrinatoPos || 0);
        row["Bonifici"] = a.incasso.bonifici;
        row["Assegni"] = a.incasso.assegni;
        row["Buoni"] = a.incasso.buoni;
        row["Coupon"] = a.incasso.coupon;
        row["Altri"] = a.incasso.altriPagamenti;
        sheet.push(row);
      }

      // Subtotale per Ragione Sociale
      const sub = emptyRow();
      sub["Data"] = "TOTALE RS";
      sub["Ragione Sociale"] = g.rs;
      sub["Scontrini"] = g.salesCount;
      sub["Totale"] = g.contabileTotals.totale;
      sub["Contanti"] = g.contabileTotals.incasso.contanti;
      sub["POS"] = g.contabileTotals.incasso.pos;
      sub["Finanziato"] = g.contabileTotals.incasso.finanziato;
      sub["VAR"] = g.contabileTotals.incasso.var;
      sub["Non scontrino Cont./POS"] =
        (g.contabileTotals.incasso.nonScontrinato || 0) + (g.contabileTotals.incasso.nonScontrinatoPos || 0);
      sub["Bonifici"] = g.contabileTotals.incasso.bonifici;
      sub["Assegni"] = g.contabileTotals.incasso.assegni;
      sub["Buoni"] = g.contabileTotals.incasso.buoni;
      sub["Coupon"] = g.contabileTotals.incasso.coupon;
      sub["Altri"] = g.contabileTotals.incasso.altriPagamenti;
      sheet.push(sub);

      grandTotals.scontrini += g.salesCount;
      grandTotals.totale += g.contabileTotals.totale;
      for (const cfg of INCASSO_ITEMS_CONFIG) {
        grandTotals.incasso[cfg.key] += g.contabileTotals.incasso[cfg.key] || 0;
      }
    }

    // Totale generale
    if (rsGroups.length > 0) {
      const tot = emptyRow();
      tot["Data"] = "TOTALE GENERALE";
      tot["Scontrini"] = grandTotals.scontrini;
      tot["Totale"] = grandTotals.totale;
      tot["Contanti"] = grandTotals.incasso.contanti;
      tot["POS"] = grandTotals.incasso.pos;
      tot["Finanziato"] = grandTotals.incasso.finanziato;
      tot["VAR"] = grandTotals.incasso.var;
      tot["Non scontrino Cont./POS"] =
        (grandTotals.incasso.nonScontrinato || 0) + (grandTotals.incasso.nonScontrinatoPos || 0);
      tot["Bonifici"] = grandTotals.incasso.bonifici;
      tot["Assegni"] = grandTotals.incasso.assegni;
      tot["Buoni"] = grandTotals.incasso.buoni;
      tot["Coupon"] = grandTotals.incasso.coupon;
      tot["Altri"] = grandTotals.incasso.altriPagamenti;
      sheet.push(tot);
    }

    return { sheet, COLUMNS: COLUMNS as unknown as string[] };
  };

  const exportContabile = () => {
    const { sheet, COLUMNS } = buildContabileAggregato();
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(sheet, { header: COLUMNS });
    XLSX.utils.book_append_sheet(wb, ws, "Aggregato Giornaliero");
    XLSX.writeFile(wb, `prima_nota_contabile_aggregato_${periodSuffix}.xlsx`);
  };

  const exportContabileCsv = () => {
    const { sheet, COLUMNS } = buildContabileAggregato();
    const escapeCsv = (v: string | number) => {
      let s: string;
      if (typeof v === "number") {
        if (!Number.isFinite(v)) s = "";
        else if (Number.isInteger(v)) s = String(v);
        else s = v.toFixed(2).replace(".", ",");
      } else {
        s = v ?? "";
      }
      if (/[";\n\r]/.test(s)) {
        s = `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };
    const lines: string[] = [];
    lines.push(COLUMNS.map((c) => escapeCsv(c)).join(";"));
    for (const row of sheet) {
      lines.push(COLUMNS.map((c) => escapeCsv(row[c] ?? "")).join(";"));
    }
    const csv = "\uFEFF" + lines.join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `prima_nota_contabile_aggregato_${periodSuffix}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const exportIva = async () => {
    setExportingIva(true);
    try {
      const fullRows = await fetchFullIvaRowsForExport();
      const wb = XLSX.utils.book_new();
      const isFiscalAmount = (cat: IvaCategoria) =>
        cat === "standard" || cat === "non_standard" || cat === "natura";

      const dettaglio: IvaExportRow[] = fullRows.map((r) => ({
        "Data": fmtDate(r.data),
        "ID Scontrino": r.bisuiteId,
        "Codice POS": r.codicePos,
        "Punto Vendita": r.nomeNegozio,
        "Ragione Sociale": r.ragioneSociale,
        "Cliente": r.nomeCliente,
        "Codice Articolo": r.codiceArticolo,
        "Categoria": r.categoria,
        "Tipologia": r.tipologia,
        "Descrizione": r.descrizione,
        "Tipo": r.tipo,
        "Categoria Fiscale": FISCAL_CATEGORY_LABELS[r.fiscalCategory],
        "Natura": r.naturaCode || "",
        "Aliquota %":
          r.fiscalCategory === "standard" || r.fiscalCategory === "non_standard"
            ? r.aliquota
            : "",
        "Aliquota Calcolata %":
          r.fiscalCategory === "standard" || r.fiscalCategory === "non_standard"
            ? Math.round(r.aliquotaCalcolata * 100) / 100
            : "",
        "Imponibile": isFiscalAmount(r.fiscalCategory) ? r.imponibile : "",
        "Imposta": r.fiscalCategory === "standard" || r.fiscalCategory === "non_standard" ? r.imposta : "",
        "Lordo": isFiscalAmount(r.fiscalCategory) ? r.lordo : "",
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dettaglio), "Prima Nota IVA");

      const riepilogo: RiepilogoIvaRow[] = [];
      for (const e of ivaRiepilogo.standardArr) {
        riepilogo.push({
          "Gruppo": `IVA ${e.aliquota}%`,
          "Pezzi": e.pezzi,
          "Imponibile": e.imponibile,
          "Imposta": e.imposta,
          "Lordo": e.lordo,
        });
      }
      for (const e of ivaRiepilogo.nonStandardArr) {
        riepilogo.push({
          "Gruppo": `Non standard ${e.aliquota}%`,
          "Pezzi": e.pezzi,
          "Imponibile": e.imponibile,
          "Imposta": e.imposta,
          "Lordo": e.lordo,
        });
      }
      for (const e of ivaRiepilogo.naturaArr) {
        riepilogo.push({
          "Gruppo": `Non imponibile ${e.code}`,
          "Pezzi": e.pezzi,
          "Imponibile": e.imponibile,
          "Imposta": 0,
          "Lordo": e.lordo,
        });
      }
      if (ivaRiepilogo.daVerificare.pezzi > 0) {
        riepilogo.push({
          "Gruppo": "Da verificare",
          "Pezzi": ivaRiepilogo.daVerificare.pezzi,
          "Imponibile": "",
          "Imposta": "",
          "Lordo": ivaRiepilogo.daVerificare.lordo,
        });
      }
      if (ivaRiepilogo.fuoriScontrino.pezzi > 0) {
        riepilogo.push({
          "Gruppo": "Fuori scontrino",
          "Pezzi": ivaRiepilogo.fuoriScontrino.pezzi,
          "Imponibile": "",
          "Imposta": "",
          "Lordo": "",
        });
      }
      riepilogo.push({
        "Gruppo": "TOTALE IVA",
        "Pezzi": ivaTotals.pezzi,
        "Imponibile": ivaTotals.imponibile,
        "Imposta": ivaTotals.imposta,
        "Lordo": ivaTotals.lordo,
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(riepilogo), "Riepilogo IVA");

      if (bilancioIva.rows.length > 0) {
        const creditoStatus: CreditoStatus = cdgSpeseBilancioQ.isError
          ? "error"
          : bilancioIva.cdgNonAccessibile
            ? "no_access"
            : "ok";
        const bilancio = buildBilancioIvaSheet(bilancioIva.rows, bilancioIva.tot, creditoStatus);
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(bilancio), BILANCIO_IVA_SHEET_NAME);
      }

      XLSX.writeFile(wb, `prima_nota_iva_${periodSuffix}.xlsx`);
    } catch (err: unknown) {
      toast({
        title: "Errore esportazione IVA",
        description: err instanceof Error ? err.message : "Errore durante l'esportazione",
        variant: "destructive",
      });
    } finally {
      setExportingIva(false);
    }
  };

  const exportRegistroCorrispettivi = async () => {
    setExportingIva(true);
    let exportRows: IvaRow[];
    try {
      exportRows = await fetchFullIvaRowsForExport();
    } catch (err: unknown) {
      setExportingIva(false);
      toast({
        title: "Errore esportazione Registro Corrispettivi",
        description: err instanceof Error ? err.message : "Errore durante l'esportazione",
        variant: "destructive",
      });
      return;
    }
    setExportingIva(false);
    const SEP = ";";
    const fmtNum = (v: number) =>
      (Math.round(v * 100) / 100).toLocaleString("it-IT", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
        useGrouping: false,
      });
    const csvCell = (v: string | number) => {
      const s = String(v ?? "");
      if (s.includes(SEP) || s.includes('"') || s.includes("\n")) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };
    const row = (...cells: (string | number)[]) =>
      cells.map(csvCell).join(SEP);

    interface AliquotaBucket {
      pezzi: number;
      imponibile: number;
      imposta: number;
      lordo: number;
    }
    interface NaturaBucket {
      pezzi: number;
      lordo: number;
    }
    interface DayBucket {
      dataMs: number;
      dataLabel: string;
      aliquote: Map<number, AliquotaBucket>;
      natura: Map<string, NaturaBucket>;
    }

    const days = new Map<string, DayBucket>();
    const ensureDay = (r: IvaRow): DayBucket => {
      const key = r.data ? r.data.slice(0, 10) : "N/D";
      let d = days.get(key);
      if (!d) {
        d = {
          dataMs: r.dataMs,
          dataLabel: fmtDate(r.data),
          aliquote: new Map(),
          natura: new Map(),
        };
        days.set(key, d);
      }
      return d;
    };
    const ensureAliquota = (d: DayBucket, a: number): AliquotaBucket => {
      let b = d.aliquote.get(a);
      if (!b) { b = { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 }; d.aliquote.set(a, b); }
      return b;
    };
    const ensureNatura = (d: DayBucket, code: string): NaturaBucket => {
      let b = d.natura.get(code);
      if (!b) { b = { pezzi: 0, lordo: 0 }; d.natura.set(code, b); }
      return b;
    };

    for (const r of exportRows) {
      if (r.fiscalCategory === "standard" || r.fiscalCategory === "non_standard") {
        const d = ensureDay(r);
        const b = ensureAliquota(d, r.aliquota);
        b.pezzi++;
        b.imponibile += r.imponibile;
        b.imposta += r.imposta;
        b.lordo += r.lordo;
      } else if (r.fiscalCategory === "natura") {
        const d = ensureDay(r);
        const b = ensureNatura(d, r.naturaCode || "N/D");
        b.pezzi++;
        b.lordo += r.lordo;
      }
    }

    const sortedDays = Array.from(days.values()).sort((a, b) => a.dataMs - b.dataMs);

    const lines: string[] = [];
    lines.push(row("Registro Corrispettivi"));
    lines.push(row(`Periodo: dal ${ymdToItalian(fromDate)} al ${ymdToItalian(toDate)}`));
    if (filterPdv.length > 0) {
      const labels = filterPdv.map((code) => {
        const pdv = pdvOptions.find(([c]) => c === code);
        return pdv ? `${pdv[1]} (${pdv[0]})` : code;
      });
      lines.push(row(`Punto Vendita: ${labels.join("; ")}`));
    }
    if (filterRs !== "all") {
      lines.push(row(`Ragione Sociale: ${filterRs}`));
    }
    lines.push("");

    lines.push(row(
      "Data", "Aliquota %", "Pezzi", "Imponibile", "Imposta", "Lordo",
    ));

    const totGen: AliquotaBucket = { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 };
    const totPerAliquota = new Map<number, AliquotaBucket>();

    for (const d of sortedDays) {
      const aliquoteSorted = Array.from(d.aliquote.entries()).sort((a, b) => a[0] - b[0]);
      if (aliquoteSorted.length === 0) continue;
      const dayTot: AliquotaBucket = { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 };
      for (const [aliquota, b] of aliquoteSorted) {
        lines.push(row(
          d.dataLabel,
          fmtNum(aliquota),
          b.pezzi,
          fmtNum(b.imponibile),
          fmtNum(b.imposta),
          fmtNum(b.lordo),
        ));
        dayTot.pezzi += b.pezzi;
        dayTot.imponibile += b.imponibile;
        dayTot.imposta += b.imposta;
        dayTot.lordo += b.lordo;
        let tot = totPerAliquota.get(aliquota);
        if (!tot) { tot = { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 }; totPerAliquota.set(aliquota, tot); }
        tot.pezzi += b.pezzi;
        tot.imponibile += b.imponibile;
        tot.imposta += b.imposta;
        tot.lordo += b.lordo;
      }
      lines.push(row(
        `Totale ${d.dataLabel}`,
        "",
        dayTot.pezzi,
        fmtNum(dayTot.imponibile),
        fmtNum(dayTot.imposta),
        fmtNum(dayTot.lordo),
      ));
      totGen.pezzi += dayTot.pezzi;
      totGen.imponibile += dayTot.imponibile;
      totGen.imposta += dayTot.imposta;
      totGen.lordo += dayTot.lordo;
    }

    lines.push("");
    lines.push(row("Riepilogo per Aliquota"));
    lines.push(row("Aliquota %", "Pezzi", "Imponibile", "Imposta", "Lordo"));
    const aliquoteAll = Array.from(totPerAliquota.entries()).sort((a, b) => a[0] - b[0]);
    for (const [aliquota, b] of aliquoteAll) {
      lines.push(row(
        fmtNum(aliquota),
        b.pezzi,
        fmtNum(b.imponibile),
        fmtNum(b.imposta),
        fmtNum(b.lordo),
      ));
    }
    lines.push(row(
      "TOTALE",
      totGen.pezzi,
      fmtNum(totGen.imponibile),
      fmtNum(totGen.imposta),
      fmtNum(totGen.lordo),
    ));

    const naturaPerCode = new Map<string, NaturaBucket>();
    const naturaDailyLines: string[] = [];
    for (const d of sortedDays) {
      const naturaSorted = Array.from(d.natura.entries()).sort((a, b) => a[0].localeCompare(b[0]));
      for (const [code, b] of naturaSorted) {
        naturaDailyLines.push(row(
          d.dataLabel,
          code,
          b.pezzi,
          fmtNum(b.lordo),
        ));
        let tot = naturaPerCode.get(code);
        if (!tot) { tot = { pezzi: 0, lordo: 0 }; naturaPerCode.set(code, tot); }
        tot.pezzi += b.pezzi;
        tot.lordo += b.lordo;
      }
    }

    if (naturaDailyLines.length > 0) {
      lines.push("");
      lines.push(row("Operazioni Non Imponibili / Esenti / Fuori Campo (Natura N1-N7)"));
      lines.push(row("Data", "Natura", "Pezzi", "Lordo"));
      for (const l of naturaDailyLines) lines.push(l);
      lines.push("");
      lines.push(row("Riepilogo per Natura"));
      lines.push(row("Natura", "Pezzi", "Lordo"));
      const naturaAll = Array.from(naturaPerCode.entries()).sort((a, b) => a[0].localeCompare(b[0]));
      let totNatura: NaturaBucket = { pezzi: 0, lordo: 0 };
      for (const [code, b] of naturaAll) {
        lines.push(row(code, b.pezzi, fmtNum(b.lordo)));
        totNatura.pezzi += b.pezzi;
        totNatura.lordo += b.lordo;
      }
      lines.push(row("TOTALE", totNatura.pezzi, fmtNum(totNatura.lordo)));
    }

    const csv = "\uFEFF" + lines.join("\r\n") + "\r\n";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `registro_corrispettivi_${periodSuffix}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (loading || !isAuthorized) {
    return <PageLoadingSkeleton />;
  }

  return (
    <div className="min-h-screen flex flex-col">
      <AppNavbar />
      <main className="flex-1 container mx-auto px-3 sm:px-6 py-4 sm:py-6 space-y-4 min-w-0 max-w-full">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2" data-testid="text-page-title">
              <BookOpen className="h-6 w-6 text-primary" />
              Amministrazione
            </h1>
            <p className="text-sm text-muted-foreground">
              Prima Nota Contabile e Prima Nota IVA dalle vendite BiSuite
            </p>
          </div>
        </div>

        {!(tab === "controllo" && cdgEnabled) && tab !== "analisi" && (
        <FilterBar
          activeCount={
            (filterPdv.length > 0 ? 1 : 0) +
            (filterRs !== "all" ? 1 : 0) +
            (search.trim() ? 1 : 0)
          }
          onReset={() => { setFilterPdv([]); setFilterRs("all"); setSearch(""); }}
        >
          <FilterField label="Dal" icon={Calendar}>
            <Input
              type="date"
              value={fromDate}
              max={toDate || undefined}
              onChange={(e) => setFromDate(e.target.value)}
              data-testid="input-from-date"
            />
          </FilterField>
          <FilterField label="Al" icon={CalendarDays}>
            <Input
              type="date"
              value={toDate}
              min={fromDate || undefined}
              onChange={(e) => setToDate(e.target.value)}
              data-testid="input-to-date"
            />
          </FilterField>
          <FilterField label="Punto Vendita" icon={Store}>
            <MultiSelectFilter
              values={filterPdv}
              onChange={setFilterPdv}
              options={pdvMultiOptions}
              allLabel="Tutti i PDV"
              countLabel={(n) => `${n} PDV selezionati`}
              searchPlaceholder="Cerca PDV..."
              emptyText="Nessun PDV trovato."
              testid="select-pdv"
            />
          </FilterField>
          <FilterField label="Ragione Sociale" icon={Building2}>
            <Select value={filterRs} onValueChange={setFilterRs}>
              <SelectTrigger data-testid="select-rs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Tutte le RS</SelectItem>
                {rsOptions.map((rs) => (
                  <SelectItem key={rs} value={rs}>{rs}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FilterField>
          <FilterField label="Cerca" icon={Search} htmlFor="search">
            <div className="relative">
              <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
              <Input
                id="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="PDV, cliente, addetto..."
                className="pl-8"
                data-testid="input-search"
              />
            </div>
          </FilterField>
        </FilterBar>
        )}

        {tab === "analisi" ? (
          <Tabs value={tab} onValueChange={(v) => { if (isTabKey(v)) setTab(v); }} className="space-y-4">
            <TabsList className="h-auto flex-wrap justify-start">
              {amministrazioneEnabled && (
                <>
                  <TabsTrigger value="contabile" data-testid="tab-contabile-top2"><BookOpen className="h-4 w-4 mr-2" />Prima Nota Contabile</TabsTrigger>
                  <TabsTrigger value="iva" data-testid="tab-iva-top2"><Receipt className="h-4 w-4 mr-2" />Prima Nota IVA</TabsTrigger>
                </>
              )}
              {cdgEnabled && (
                <TabsTrigger value="controllo" data-testid="tab-controllo-top2"><Wallet className="h-4 w-4 mr-2" />Controllo di Gestione</TabsTrigger>
              )}
              <TabsTrigger value="analisi" data-testid="tab-analisi-top"><LineChart className="h-4 w-4 mr-2" />Analisi</TabsTrigger>
            </TabsList>
            {/* La shell React FinPlan è renderizzata fuori da questo blocco
                (vedi `finplan-react-mount` in fondo al file) per evitare
                il rimontaggio ad ogni cambio tab. */}
          </Tabs>
        ) : tab === "controllo" && cdgEnabled ? (
          <Tabs value={tab} onValueChange={(v) => { if (isTabKey(v)) setTab(v); }} className="space-y-4">
            <TabsList className="h-auto flex-wrap justify-start">
              {amministrazioneEnabled && (
                <>
                  <TabsTrigger value="contabile" data-testid="tab-contabile-top"><BookOpen className="h-4 w-4 mr-2" />Prima Nota Contabile</TabsTrigger>
                  <TabsTrigger value="iva" data-testid="tab-iva-top"><Receipt className="h-4 w-4 mr-2" />Prima Nota IVA</TabsTrigger>
                </>
              )}
              <TabsTrigger value="controllo" data-testid="tab-controllo-top"><Wallet className="h-4 w-4 mr-2" />Controllo di Gestione</TabsTrigger>
              <TabsTrigger value="analisi" data-testid="tab-analisi-top-cdg"><LineChart className="h-4 w-4 mr-2" />Analisi</TabsTrigger>
            </TabsList>
            <TabsContent value="controllo" className="space-y-4">
              <ControlloGestione embedded />
            </TabsContent>
          </Tabs>
        ) : isLoading ? (
          <DataTableSkeleton rows={8} columns={5} className="py-6" />
        ) : (
          <>
<Tabs
            value={tab}
            onValueChange={(v) => { if (isTabKey(v)) setTab(v); }}
            className="space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <TabsList className="h-auto flex-wrap justify-start">
                {amministrazioneEnabled && (
                  <>
                    <TabsTrigger value="contabile" data-testid="tab-contabile">
                      <BookOpen className="h-4 w-4 mr-2" />
                      Prima Nota Contabile
                    </TabsTrigger>
                    <TabsTrigger value="iva" data-testid="tab-iva">
                      <Receipt className="h-4 w-4 mr-2" />
                      Prima Nota IVA
                    </TabsTrigger>
                  </>
                )}
                {cdgEnabled && (
                  <TabsTrigger value="controllo" data-testid="tab-controllo">
                    <Wallet className="h-4 w-4 mr-2" />
                    Controllo di Gestione
                  </TabsTrigger>
                )}
                <TabsTrigger value="analisi" data-testid="tab-analisi">
                  <LineChart className="h-4 w-4 mr-2" />
                  Analisi
                </TabsTrigger>
              </TabsList>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 flex-wrap">
                {dwCoverage && dwCoverage.closedMonths.length > 0 && (
                  <Badge
                    variant="secondary"
                    className="gap-1.5 py-1 px-2.5 text-xs font-normal"
                    data-testid="badge-dw-coverage"
                    title={
                      dwCoverage.allClosed
                        ? "Tutti i mesi del periodo selezionato sono già salvati come mesi chiusi nell'archivio locale."
                        : `${dwCoverage.closedMonths.length} mesi chiusi in archivio locale; i restanti verranno sincronizzati a delta.`
                    }
                  >
                    <Database className="h-3.5 w-3.5 text-primary" />
                    {dwCoverage.allClosed
                      ? `Archivio locale completo (${dwCoverage.closedMonths.length}/${dwCoverage.totalRequestedMonths} mesi)`
                      : `Archivio locale: ${dwCoverage.closedMonths.length}/${dwCoverage.totalRequestedMonths} mesi chiusi`}
                  </Badge>
                )}
                <Button
                  onClick={() => refreshMutation.mutate(false)}
                  disabled={refreshMutation.isPending || !orgId}
                  variant="default"
                  data-testid="button-refresh-bisuite"
                >
                  {refreshMutation.isPending ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4 mr-2" />
                  )}
                  {refreshMutation.isPending ? "Aggiornamento..." : "Aggiorna Dati"}
                </Button>
                {dwCoverage && dwCoverage.closedMonths.length > 0 && (
                  <Button
                    onClick={() => refreshMutation.mutate(true)}
                    disabled={refreshMutation.isPending || !orgId}
                    variant="outline"
                    size="sm"
                    data-testid="button-force-refresh-bisuite"
                    title="Riscarica da BiSuite anche i mesi storici già chiusi in archivio locale"
                  >
                    Forza risincronizzo
                  </Button>
                )}
              {tab === "contabile" ? (
                <>
                  <Button onClick={exportContabile} disabled={totalSalesCount === 0} data-testid="button-export-contabile">
                    <Download className="h-4 w-4 mr-2" />
                    Esporta aggregato giornaliero
                  </Button>
                  <Button
                    variant="outline"
                    onClick={exportContabileCsv}
                    disabled={totalSalesCount === 0}
                    data-testid="button-export-contabile-csv"
                  >
                    <FileText className="h-4 w-4 mr-2" />
                    Esporta aggregato (CSV)
                  </Button>
                </>
              ) : (
                <>
                  {/* Disabilitato anche finché la query spese CdG (credito Bilancio IVA)
                      è in volo: altrimenti l'Excel uscirebbe con credito 0 "silenzioso". */}
                  <Button onClick={exportIva} disabled={ivaFilteredCount === 0 || cdgSpeseBilancioQ.isLoading || exportingIva} data-testid="button-export-iva">
                    {exportingIva ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Download className="h-4 w-4 mr-2" />}
                    Esporta IVA
                  </Button>
                  <Button
                    variant="outline"
                    onClick={exportRegistroCorrispettivi}
                    disabled={ivaFilteredCount === 0 || exportingIva}
                    data-testid="button-export-registro-corrispettivi"
                  >
                    <FileText className="h-4 w-4 mr-2" />
                    Esporta Registro Corrispettivi
                  </Button>
                </>
              )}
              </div>
            </div>

            {rsGroups.length > 1 && (
              <div className="flex flex-wrap items-center gap-2 px-1" data-testid="rs-switcher">
                <span className="text-xs uppercase tracking-wide text-muted-foreground mr-1">Ragione Sociale:</span>
                <button
                  type="button"
                  onClick={() => setSelectedRs("all")}
                  className={`text-xs px-3 py-1.5 rounded-full border transition-colors ${
                    selectedRs === "all"
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-background text-foreground border-border hover-elevate active-elevate-2"
                  }`}
                  data-testid="button-rs-all"
                >
                  Tutte <span className="opacity-70">({rsGroups.length})</span>
                </button>
                {rsGroups.map((g) => (
                  <button
                    key={g.rs}
                    type="button"
                    onClick={() => setSelectedRs(g.rs)}
                    className={`text-xs px-3 py-1.5 rounded-full border transition-colors flex items-center gap-1.5 ${
                      selectedRs === g.rs
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-background text-foreground border-border hover-elevate active-elevate-2"
                    }`}
                    data-testid={`button-rs-${g.rs}`}
                  >
                    <Building2 className="h-3 w-3" />
                    {g.rs}
                    <span className="opacity-70">
                      ({tab === "contabile" ? g.salesCount : g.ivaFilteredCount})
                    </span>
                  </button>
                ))}
              </div>
            )}

            <TabsContent value="contabile" className="space-y-6">
              {displayedRsGroups.length === 0 ? (
                <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">Nessuno scontrino nel periodo selezionato</CardContent></Card>
              ) : displayedRsGroups.map((g) => (
                <div key={`contabile-${g.rs}`} className="space-y-3">
                  <div className="flex items-center gap-2 px-1">
                    <Building2 className="h-4 w-4 text-primary" />
                    <h2 className="text-sm font-semibold uppercase tracking-wide text-foreground/90" data-testid={`rs-header-${g.rs}`}>{g.rs}</h2>
                    <Badge variant="secondary" className="text-[10px]">{g.salesCount} scontrini</Badge>
                  </div>

                  <Card>
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm flex items-center justify-between">
                        <span>Riepilogo per Metodo Pagamento</span>
                        <span className="text-xs font-normal text-muted-foreground">
                          Scontrini: <span className="font-semibold text-foreground" data-testid={`header-scontrini-${g.rs}`}>{g.salesCount.toLocaleString("it-IT")}</span>
                          {" · "}
                          Totale: <span className="font-semibold text-foreground">{fmtCurrency(g.contabileTotals.totale)}</span>
                        </span>
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-sm">
                        <div><div className="text-xs text-muted-foreground">Scontrini</div><div className="font-semibold" data-testid={`totals-scontrini-${g.rs}`}>{g.salesCount.toLocaleString("it-IT")}</div></div>
                        <div><div className="text-xs text-muted-foreground">Totale</div><div className="font-semibold" data-testid={`totals-totale-${g.rs}`}>{fmtCurrency(g.contabileTotals.totale)}</div></div>
                        {INCASSO_ITEMS_CONFIG.map((cfg) => (
                          <div key={cfg.key}>
                            <div className="text-xs text-muted-foreground flex items-baseline justify-between gap-2">
                              <span>{cfg.label}</span>
                              <span className="text-[10px] tabular-nums" data-testid={`count-${cfg.key}-${g.rs}`}>{g.contabileTotals.counts[cfg.key].toLocaleString("it-IT")}</span>
                            </div>
                            <div className={`font-semibold ${cfg.color}`}>{fmtCurrency(g.contabileTotals.incasso[cfg.key])}</div>
                          </div>
                        ))}
                      </div>
                    </CardContent>
                  </Card>

                  <Card className="overflow-hidden min-w-0 max-w-full">
                    <CardContent className="p-0 min-w-0">
                      <ScrollableTable>
                        <Table className="min-w-[900px]">
                          <TableHeader>
                            <TableRow>
                              <TableHead className="text-xs whitespace-nowrap min-w-[90px]">Data</TableHead>
                              <TableHead className="text-xs whitespace-nowrap min-w-[200px]">PDV</TableHead>
                              <TableHead className="text-xs whitespace-nowrap text-right min-w-[80px]">Scontrini</TableHead>
                              <TableHead className="text-xs whitespace-nowrap text-right min-w-[100px]">Totale</TableHead>
                              {INCASSO_ITEMS_CONFIG.map((cfg) => (
                                <TableHead key={cfg.key} className="text-xs whitespace-nowrap text-right min-w-[100px]">{cfg.label}</TableHead>
                              ))}
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {(() => {
                              // Aggregato giorno×PDV pre-calcolato in rsGroupsBase:
                              // niente più ri-aggregazione di ~2800 righe ad ogni
                              // re-render (chip click, hover, ecc).
                              const rows = g.contabileAggRows;
                              if (rows.length === 0) {
                                return (
                                  <TableRow><TableCell colSpan={4 + INCASSO_ITEMS_CONFIG.length} className="text-center text-muted-foreground py-8">Nessuno scontrino</TableCell></TableRow>
                                );
                              }
                              return rows.map((a) => (
                                <TableRow key={a.key} data-testid={`row-contabile-${a.key}`}>
                                  <TableCell className="text-xs whitespace-nowrap">{fmtDate(a.dataDay)}</TableCell>
                                  <TableCell className="text-xs">
                                    <div className="font-medium truncate max-w-[260px]" title={a.nomeNegozio}>{a.nomeNegozio || "—"}</div>
                                    <div className="text-muted-foreground font-mono text-[10px] truncate max-w-[260px]" title={a.codicePos}>{a.codicePos}</div>
                                  </TableCell>
                                  <TableCell className="text-xs text-right font-mono tabular-nums">{a.scontrini}</TableCell>
                                  <TableCell className="text-xs text-right font-semibold whitespace-nowrap">{fmtCurrency(a.totale)}</TableCell>
                                  {INCASSO_ITEMS_CONFIG.map((cfg) => (
                                    <TableCell key={cfg.key} className={`text-xs text-right whitespace-nowrap ${cfg.color}`}>
                                      {a.incasso[cfg.key] > 0 ? fmtCurrency(a.incasso[cfg.key]) : "—"}
                                    </TableCell>
                                  ))}
                                </TableRow>
                              ));
                            })()}
                          </TableBody>
                          {g.salesCount > 0 && (
                            <TableFooter>
                              <TableRow data-testid={`row-contabile-totals-${g.rs}`}>
                                <TableCell colSpan={2} className="text-xs font-bold whitespace-nowrap">TOTALE {g.rs}</TableCell>
                                <TableCell className="text-xs text-right font-bold font-mono tabular-nums">{g.salesCount}</TableCell>
                                <TableCell className="text-xs text-right font-bold whitespace-nowrap">{fmtCurrency(g.contabileTotals.totale)}</TableCell>
                                {INCASSO_ITEMS_CONFIG.map((cfg) => (
                                  <TableCell key={cfg.key} className={`text-xs text-right font-bold whitespace-nowrap ${cfg.color}`}>
                                    {fmtCurrency(g.contabileTotals.incasso[cfg.key])}
                                  </TableCell>
                                ))}
                              </TableRow>
                            </TableFooter>
                          )}
                        </Table>
                      </ScrollableTable>
                    </CardContent>
                  </Card>
                </div>
              ))}

              {rsGroups.length > 1 && selectedRs === "all" && (
                <Card className="border-primary/40 bg-primary/5">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-sm flex items-center justify-between">
                      <span className="flex items-center gap-2"><BookOpen className="h-4 w-4 text-primary" />Totale Generale (tutte le RS)</span>
                      <Badge variant="outline" data-testid="badge-contabile-count">{totalSalesCount} scontrini</Badge>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-sm">
                      <div><div className="text-xs text-muted-foreground">Totale</div><div className="font-bold" data-testid="totals-totale">{fmtCurrency(contabileTotals.totale)}</div></div>
                      {INCASSO_ITEMS_CONFIG.map((cfg) => (
                        <div key={cfg.key}>
                          <div className="text-xs text-muted-foreground">{cfg.label}</div>
                          <div className={`font-bold ${cfg.color}`}>{fmtCurrency(contabileTotals.incasso[cfg.key])}</div>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}
            </TabsContent>

            <TabsContent value="iva" className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-end gap-3">
                <div className="flex items-center gap-2">
                  <Label htmlFor="iva-cat-filter" className="text-xs">Categoria fiscale</Label>
                  <Select
                    value={ivaCategoryFilter}
                    onValueChange={(v) => setIvaCategoryFilter(v as IvaCategoria | "all")}
                  >
                    <SelectTrigger id="iva-cat-filter" className="h-8 w-full sm:w-[200px]" data-testid="select-iva-category">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Tutte le categorie</SelectItem>
                      <SelectItem value="standard">{FISCAL_CATEGORY_LABELS.standard}</SelectItem>
                      <SelectItem value="non_standard">{FISCAL_CATEGORY_LABELS.non_standard}</SelectItem>
                      <SelectItem value="natura">{FISCAL_CATEGORY_LABELS.natura}</SelectItem>
                      <SelectItem value="da_verificare">{FISCAL_CATEGORY_LABELS.da_verificare}</SelectItem>
                      <SelectItem value="fuori_scontrino">{FISCAL_CATEGORY_LABELS.fuori_scontrino}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-center gap-2">
                  <Label htmlFor="escludi-zero" className="text-xs cursor-pointer">
                    Nascondi righe a 0 nel dettaglio (totali sempre completi)
                  </Label>
                  <Switch
                    id="escludi-zero"
                    checked={escludiZero}
                    onCheckedChange={setEscludiZero}
                    data-testid="switch-escludi-zero"
                  />
                </div>
              </div>

              {/* ── Bilancio IVA: debito (vendite) vs credito (spese CdG) ── */}
              <Card data-testid="card-bilancio-iva">
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm">Bilancio IVA — debito vs credito per Ragione Sociale</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    IVA a debito = imposta sulle vendite emesse nel periodo Dal–Al · IVA a credito = IVA delle spese del Controllo di Gestione con <strong>data pagamento</strong> nel periodo. Confronto gestionale, non è una liquidazione IVA fiscale.
                  </p>
                </CardHeader>
                <CardContent className="min-w-0">
                  {bilancioIva.cdgNonAccessibile && (
                    <p className="text-xs text-amber-600 mb-2" data-testid="text-bilancio-no-cdg">
                      Modulo Controllo di Gestione non accessibile: l'IVA a credito non è disponibile (mostrata a 0).
                    </p>
                  )}
                  {bilancioIva.rows.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-4">Nessun dato IVA nel periodo selezionato.</p>
                  ) : (
                    <ScrollableTable>
                      <Table className="min-w-[520px]">
                        <TableHeader>
                          <TableRow>
                            <TableHead className="text-xs">Ragione Sociale</TableHead>
                            <TableHead className="text-xs text-right whitespace-nowrap">IVA a debito (vendite)</TableHead>
                            <TableHead className="text-xs text-right whitespace-nowrap">IVA a credito (spese)</TableHead>
                            <TableHead className="text-xs text-right whitespace-nowrap">Saldo</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {bilancioIva.rows.map((r) => (
                            <TableRow key={r.rs} data-testid={`row-bilancio-${r.rs}`}>
                              <TableCell className="text-xs font-medium">{r.rs}</TableCell>
                              <TableCell className="text-xs text-right font-mono" data-testid={`bilancio-debito-${r.rs}`}>{fmtCurrency(r.debito)}</TableCell>
                              <TableCell className="text-xs text-right font-mono" data-testid={`bilancio-credito-${r.rs}`}>{fmtCurrency(r.credito)}</TableCell>
                              <TableCell
                                className={`text-xs text-right font-mono font-semibold ${r.saldo > 0.005 ? "text-rose-600" : r.saldo < -0.005 ? "text-emerald-600" : "text-muted-foreground"}`}
                                data-testid={`bilancio-saldo-${r.rs}`}
                              >
                                {fmtCurrency(r.saldo)}
                                <span className="ml-1 font-normal text-[10px]">{r.saldo > 0.005 ? "da versare" : r.saldo < -0.005 ? "a credito" : ""}</span>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                        <TableFooter>
                          <TableRow>
                            <TableCell className="text-xs font-bold">TOTALE</TableCell>
                            <TableCell className="text-xs text-right font-bold font-mono" data-testid="bilancio-tot-debito">{fmtCurrency(bilancioIva.tot.debito)}</TableCell>
                            <TableCell className="text-xs text-right font-bold font-mono" data-testid="bilancio-tot-credito">{fmtCurrency(bilancioIva.tot.credito)}</TableCell>
                            <TableCell
                              className={`text-xs text-right font-bold font-mono ${bilancioIva.tot.saldo > 0.005 ? "text-rose-600" : bilancioIva.tot.saldo < -0.005 ? "text-emerald-600" : ""}`}
                              data-testid="bilancio-tot-saldo"
                            >
                              {fmtCurrency(bilancioIva.tot.saldo)}
                            </TableCell>
                          </TableRow>
                        </TableFooter>
                      </Table>
                    </ScrollableTable>
                  )}
                </CardContent>
              </Card>

              {displayedRsGroups.length === 0 ? (
                <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">Nessun articolo nel periodo selezionato</CardContent></Card>
              ) : displayedRsGroups.map((g) => {
                const isEmptyRiep =
                  g.ivaRiepilogo.standardArr.length === 0 &&
                  g.ivaRiepilogo.nonStandardArr.length === 0 &&
                  g.ivaRiepilogo.naturaArr.length === 0 &&
                  g.ivaRiepilogo.daVerificare.pezzi === 0 &&
                  g.ivaRiepilogo.fuoriScontrino.pezzi === 0;
                return (
                <div key={`iva-${g.rs}`} className="space-y-3">
                  <div className="flex items-center gap-2 px-1">
                    <Building2 className="h-4 w-4 text-primary" />
                    <h2 className="text-sm font-semibold uppercase tracking-wide text-foreground/90" data-testid={`rs-iva-header-${g.rs}`}>{g.rs}</h2>
                    <Badge variant="secondary" className="text-[10px]">{g.ivaTotalCount} articoli</Badge>
                  </div>

                  <Card>
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm">Riepilogo IVA per Aliquota</CardTitle>
                    </CardHeader>
                    <CardContent className="min-w-0">
                      <ScrollableTable>
                      <Table className="min-w-[520px]">
                        <TableHeader>
                          <TableRow>
                            <TableHead className="text-xs whitespace-nowrap min-w-[180px]">Gruppo</TableHead>
                            <TableHead className="text-xs text-right whitespace-nowrap min-w-[70px]">Pezzi</TableHead>
                            <TableHead className="text-xs text-right whitespace-nowrap min-w-[100px]">Imponibile</TableHead>
                            <TableHead className="text-xs text-right whitespace-nowrap min-w-[100px]">Imposta</TableHead>
                            <TableHead className="text-xs text-right whitespace-nowrap min-w-[100px]">Lordo</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {isEmptyRiep && (
                            <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground py-6">Nessun articolo</TableCell></TableRow>
                          )}
                          {g.ivaRiepilogo.standardArr.map((e) => (
                            <TableRow key={`std-${g.rs}-${e.aliquota}`}>
                              <TableCell className="text-xs font-semibold">IVA {e.aliquota}%</TableCell>
                              <TableCell className="text-xs text-right">{e.pezzi}</TableCell>
                              <TableCell className="text-xs text-right">{fmtCurrency(e.imponibile)}</TableCell>
                              <TableCell className="text-xs text-right">{fmtCurrency(e.imposta)}</TableCell>
                              <TableCell className="text-xs text-right font-semibold">{fmtCurrency(e.lordo)}</TableCell>
                            </TableRow>
                          ))}
                          {g.ivaRiepilogo.naturaArr.map((e) => (
                            <TableRow key={`nat-${g.rs}-${e.code}`}>
                              <TableCell className="text-xs"><Badge variant="secondary" className="text-[10px]">Non imponibile {e.code}</Badge></TableCell>
                              <TableCell className="text-xs text-right">{e.pezzi}</TableCell>
                              <TableCell className="text-xs text-right">{fmtCurrency(e.imponibile)}</TableCell>
                              <TableCell className="text-xs text-right text-muted-foreground">—</TableCell>
                              <TableCell className="text-xs text-right font-semibold">{fmtCurrency(e.lordo)}</TableCell>
                            </TableRow>
                          ))}
                          {g.ivaRiepilogo.daVerificare.pezzi > 0 && (
                            <TableRow>
                              <TableCell className="text-xs">
                                <Badge variant="destructive" className="text-[10px]">Da verificare</Badge>
                                <span className="ml-2 text-muted-foreground text-[10px]">(scontrino senza imponibile)</span>
                              </TableCell>
                              <TableCell className="text-xs text-right">{g.ivaRiepilogo.daVerificare.pezzi}</TableCell>
                              <TableCell className="text-xs text-right text-muted-foreground">—</TableCell>
                              <TableCell className="text-xs text-right text-muted-foreground">—</TableCell>
                              <TableCell className="text-xs text-right">{fmtCurrency(g.ivaRiepilogo.daVerificare.lordo)}</TableCell>
                            </TableRow>
                          )}
                          {g.ivaRiepilogo.fuoriScontrino.pezzi > 0 && (
                            <TableRow>
                              <TableCell className="text-xs text-muted-foreground italic">Fuori scontrino <span className="text-[10px]">(canoni/servizi fatturati a parte)</span></TableCell>
                              <TableCell className="text-xs text-right text-muted-foreground">{g.ivaRiepilogo.fuoriScontrino.pezzi}</TableCell>
                              <TableCell className="text-xs text-right text-muted-foreground" colSpan={3}>—</TableCell>
                            </TableRow>
                          )}
                        </TableBody>
                        <TableFooter>
                          <TableRow>
                            <TableCell className="text-xs font-bold">TOTALE IVA {g.rs}</TableCell>
                            <TableCell className="text-xs text-right font-bold">{g.ivaTotals.pezzi}</TableCell>
                            <TableCell className="text-xs text-right font-bold">{fmtCurrency(g.ivaTotals.imponibile)}</TableCell>
                            <TableCell className="text-xs text-right font-bold">{fmtCurrency(g.ivaTotals.imposta)}</TableCell>
                            <TableCell className="text-xs text-right font-bold">{fmtCurrency(g.ivaTotals.lordo)}</TableCell>
                          </TableRow>
                        </TableFooter>
                      </Table>
                      </ScrollableTable>
                    </CardContent>
                  </Card>

                  <Card className="overflow-hidden min-w-0 max-w-full">
                    <CardContent className="p-0 min-w-0">
                      <ScrollableTable>
                        <Table className="w-full table-fixed [&_th]:px-1.5 [&_td]:px-1.5 [&_th]:py-1.5 [&_td]:py-1 [&_th]:overflow-hidden [&_td]:overflow-hidden">
                          <colgroup>
                            <col className="w-[84px]" />
                            <col className="w-[150px]" />
                            <col className="w-[110px]" />
                            <col />
                            <col className="w-[50px]" />
                            <col className="w-[42px]" />
                            <col className="w-[76px]" />
                            <col className="w-[68px]" />
                            <col className="w-[80px]" />
                          </colgroup>
                          <TableHeader>
                            <TableRow>
                              <TableHead className="text-[11px] whitespace-nowrap">Data</TableHead>
                              <TableHead className="text-[11px] whitespace-nowrap">PDV</TableHead>
                              <TableHead className="text-[11px] whitespace-nowrap">Cliente</TableHead>
                              <TableHead className="text-[11px] whitespace-nowrap">Articolo</TableHead>
                              <TableHead className="text-[11px] whitespace-nowrap">Cat. Fiscale</TableHead>
                              <TableHead className="text-[11px] whitespace-nowrap text-right">Aliq.</TableHead>
                              <TableHead className="text-[11px] whitespace-nowrap text-right">Imponibile</TableHead>
                              <TableHead className="text-[11px] whitespace-nowrap text-right">Imposta</TableHead>
                              <TableHead className="text-[11px] whitespace-nowrap text-right">Lordo</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {g.ivaRows.length === 0 ? (
                              <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground py-8">Nessun articolo</TableCell></TableRow>
                            ) : (
                              g.ivaRows.slice(0, 500).map((r, idx) => {
                                const isStd = r.fiscalCategory === "standard";
                                const isNonStd = r.fiscalCategory === "non_standard";
                                const isNatura = r.fiscalCategory === "natura";
                                const isFuori = r.fiscalCategory === "fuori_scontrino";
                                const aliquotaCell = isStd
                                  ? `${r.aliquota}%`
                                  : isNonStd
                                    ? `${r.aliquota.toFixed(2)}%`
                                    : isNatura
                                      ? (r.naturaCode || "—")
                                      : "—";
                                const articoloTitle = [r.codiceArticolo, r.categoria, r.descrizione].filter(Boolean).join(" — ");
                                return (
                                  <TableRow
                                    key={`${r.saleId}-${idx}`}
                                    className={isFuori ? "opacity-60" : ""}
                                    data-testid={`row-iva-${r.saleId}-${idx}`}
                                  >
                                    <TableCell className="text-[11px] align-top">
                                      <div className="truncate">{fmtDate(r.data)}</div>
                                      <div className="text-muted-foreground font-mono text-[10px] truncate">#{r.bisuiteId}</div>
                                    </TableCell>
                                    <TableCell className="text-[11px] align-top">
                                      <div className="font-medium truncate" title={r.nomeNegozio}>{r.nomeNegozio}</div>
                                      <div className="text-muted-foreground font-mono text-[10px] truncate" title={r.codicePos}>{r.codicePos}</div>
                                    </TableCell>
                                    <TableCell className="text-[11px] align-top">
                                      <div className="truncate" title={r.nomeCliente}>{r.nomeCliente}</div>
                                    </TableCell>
                                    <TableCell className="text-[11px] align-top" title={articoloTitle}>
                                      <div className="truncate">{r.descrizione || r.categoria || "—"}</div>
                                    </TableCell>
                                    <TableCell className="text-[10px] align-top">
                                      <Badge
                                        variant={FISCAL_CATEGORY_BADGE[r.fiscalCategory]}
                                        className="text-[9px] whitespace-nowrap px-1 py-0 leading-tight"
                                        title={FISCAL_CATEGORY_LABELS[r.fiscalCategory]}
                                      >
                                        {FISCAL_CATEGORY_SHORT[r.fiscalCategory]}
                                      </Badge>
                                    </TableCell>
                                    <TableCell className="text-[11px] text-right whitespace-nowrap align-top">{aliquotaCell}</TableCell>
                                    <TableCell className="text-[11px] text-right whitespace-nowrap align-top">{(isStd || isNonStd || isNatura) ? fmtCurrency(r.imponibile) : "—"}</TableCell>
                                    <TableCell className="text-[11px] text-right whitespace-nowrap align-top">{(isStd || isNonStd) ? fmtCurrency(r.imposta) : "—"}</TableCell>
                                    <TableCell className="text-[11px] text-right font-semibold whitespace-nowrap align-top">{(isStd || isNonStd || isNatura) ? fmtCurrency(r.lordo) : "—"}</TableCell>
                                  </TableRow>
                                );
                              })
                            )}
                          </TableBody>
                        </Table>
                      </ScrollableTable>
                      {g.ivaFilteredCount > g.ivaRows.length && (
                        <div className="p-3 text-center text-xs text-muted-foreground border-t">
                          Visualizzati i primi {g.ivaRows.length} articoli su {g.ivaFilteredCount}. Esporta in Excel per il dettaglio completo.
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </div>
                );
              })}

              {rsGroups.length > 1 && selectedRs === "all" && (
                <Card className="border-primary/40 bg-primary/5">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-sm flex items-center justify-between">
                      <span className="flex items-center gap-2"><Receipt className="h-4 w-4 text-primary" />Totale IVA Generale (tutte le RS)</span>
                      <Badge variant="outline" data-testid="badge-iva-count">{ivaTotalCount} articoli</Badge>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                      <div><div className="text-xs text-muted-foreground">Pezzi</div><div className="font-bold">{ivaTotals.pezzi}</div></div>
                      <div><div className="text-xs text-muted-foreground">Imponibile</div><div className="font-bold" data-testid="totals-imponibile">{fmtCurrency(ivaTotals.imponibile)}</div></div>
                      <div><div className="text-xs text-muted-foreground">Imposta</div><div className="font-bold" data-testid="totals-imposta">{fmtCurrency(ivaTotals.imposta)}</div></div>
                      <div><div className="text-xs text-muted-foreground">Lordo</div><div className="font-bold" data-testid="totals-lordo">{fmtCurrency(ivaTotals.lordo)}</div></div>
                    </div>
                  </CardContent>
                </Card>
              )}
            </TabsContent>
          </Tabs>
          </>
        )}

        {/* Wizard di setup iniziale FinPlan (Task #131): mostrato al posto
            della shell React la prima volta che un'org senza preload e senza
            dati FinPlan apre il tab Analisi. Skippable. */}
        {tab === "analisi" && finplanNeedsSetup && (
          <div className="space-y-2" data-testid="finplan-setup-wrapper">
            <FinPlanSetupWizard
              orgId={orgId}
              onComplete={() => {
                setFinplanSetupDismissed(true);
                queryClient.invalidateQueries({ queryKey: ["/api/finplan", profile?.organizationId] });
              }}
              onSkip={() => setFinplanSetupDismissed(true)}
            />
          </div>
        )}

        {/* Shell React FinPlan: default del tab Analisi dopo il cutover
            (Task #148). L'iframe HTML standalone è stato eliminato. */}
        {tab === "analisi" && !finplanNeedsSetup && finplanGatingResolved && (
          <div className="space-y-2" data-testid="finplan-react-mount">
            <Suspense fallback={<PageLoadingSkeleton />}>
              <FinplanApp orgId={orgId} />
            </Suspense>
          </div>
        )}
      </main>
    </div>
  );
}
