import { useState, useEffect, useMemo, useCallback, useRef, useLayoutEffect, memo, Fragment } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useAuth } from "@/hooks/useAuth";
import { AppNavbar } from "@/components/AppNavbar";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { ResponsiveDialogContent } from "@/components/ui/responsive-dialog";
import { ScrollableTable } from "@/components/ui/scrollable-table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { MultiSelectFilter } from "@/components/ui/multi-select-filter";
import { useToast } from "@/hooks/use-toast";
import { cjPhoneIccidLinks } from "@shared/customerJourneyPhoneLink";
import { getCjBaseTierDistribution } from "@shared/customerJourneyBaseTiers";
import type { CjPhoneCommercialSale } from "@shared/customerJourneyPhoneCommercial";
import { SmartphoneIccidLink } from "@/components/customer-journey/SmartphoneIccidLink";
import { SimIccid, CbSimReferences } from "@/components/customer-journey/SimIccid";
import { CJ_CB_REFERENCE_CATEGORIES, type CjCbSimReference } from "@shared/customerJourneyCbSimReferences";
import {
  Route as RouteIcon, RefreshCw, ArrowLeft, ArrowRight, CheckCircle2, Circle, CircleDot,
  Search, User, Building2, Loader2, Coins, Pencil,
  FileText, FileSpreadsheet, ArrowUpDown, ArrowUp, ArrowDown,
  LayoutGrid, BarChart3, Store, Users, TrendingUp, Wallet, BadgeCheck, Calendar,
  ChevronRight, ChevronDown, Eye, Receipt, Check, X, Filter, AlertTriangle,
} from "lucide-react";
import {
  CJ_DRIVER_LABELS, CJ_DRIVER_ORDER, CJ_ITEM_STATE_LABELS, CJ_ECONOMIC_STATE_LABELS,
  isCjItemActive, economicStateLabel, economicStateDisplayLabel, isCjEconomicPresumedPaid, CJ_PRESUMED_PAID_LABEL, CJ_PRESUMED_PAID_NOTE,
  aggregateReport, matchesCjFilters, cjJourneySearchHay, cjReportPdv, CJ_NO_DESTINATION_FILTER_VALUE,
  CJ_NON_MOBILE_DRIVERS, matchesCjDriverFilter, nextCjDriverFilterMode, isCjDriverFilterActive,
  CJ_GETTONE_TABLE, CJ_MAX_PISTE,
  buildGettoneJourneys, buildGettoneAuditDetails, filterGettoneByDate, filterGettoneByInsertDate,
  filterGettoneJourneysByFilters, getCjAllowedPdvKeys, getCjAllowedAddettoKeys,
  aggregateGettoneByPdv, aggregateGettoneByAddetto, aggregateGettoneAddettiByPdv, gettoneTotals, sortGettoneGroups,
  crossSellPercentuali, gettoneDetailByPdv, gettoneDetailByAddetto,
  cjJourneyReportRows, cjMonthDateRange,
} from "@shared/customerJourney";
import { CJ_ITEM_STATES, CJ_ECONOMIC_STATES } from "@shared/schema";
import type { CustomerJourney, CustomerJourneyItem, CjItemState, CjEconomicState, CjDriver } from "@shared/schema";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type {
  CjReportRow, CjReportGroup, CjListFilters, CjDriverFilter, CjDriverFilterMode,
  CjGettoneGroup, CjGettoneTotals, CjGettoneJourney, CjGettoneDetailRow,
  CjGettoneSortKey, CjGettoneSortDir,
  CjDriverPhase, CjGettoneAuditCustomer,
} from "@shared/customerJourney";
import { cjUnqualifiedInsertDates, isCjJourneyQualified } from "@shared/customerJourneyMembership";
import { CJ_DRIVER_ICONS, CJ_DRIVER_COLORS } from "@/lib/customerJourneyIcons";
import {
  computeTimeline, groupByNegozio, cjDriverColor, isFadedState,
  monthIndex, monthIndexLabel, itemNegozio,
  computeItemValidity, CJ_VALIDITY_LABELS, CJ_VALIDITY_REASONS,
  cjDaysToT5, cjT5Deadline, cjScadenzaSortValue, cjScadenzaInfo,
  cjOpenedFromTriggerDate,
  type CjScadenzaTone,
} from "@/lib/customerJourneyTimeline";
import {
  exportJourneyPdf, exportJourneyExcel,
  exportJourneyListPdf, exportJourneyListExcel,
  exportGettoneAnalysisPdf, exportGettoneAnalysisExcel,
} from "@/lib/customerJourneyExport";
import { cjAppliedFilterMetadata, journeyGettoneRows } from "@shared/customerJourneyExport";
import CohortReport from "@/components/customer-journey/CohortReport";
import SimDiagnostics from "@/components/customer-journey/SimDiagnostics";
import ProductFilters from "@/components/customer-journey/ProductFilters";
import GettoneSaturationView from "@/components/customer-journey/GettoneSaturationView";
import {
  EMPTY_CJ_PRODUCT_FILTERS, cjProductJourneyIds, isCjProductFilterActive, type CjProductFilters,
} from "@shared/customerJourneyProductFilters";

interface DriverSummary {
  driver: string;
  activated: boolean;
  count: number;
  phase?: CjDriverPhase | null;
}

type JourneyListItem = CustomerJourney & {
  drivers: DriverSummary[];
  valore?: number;
  pdvs?: string[];
  pdvOrigini?: string[];
  pdvDestinazioni?: string[];
  addetti?: string[];
  states?: string[];
  gettone?: CjGettoneJourney;
};

type SortKey = "data" | "nome" | "completamento" | "valore" | "scadenza";
type SortDir = "asc" | "desc";

type CjView = "schede" | "report";
type ReportDim = "negozio" | "addetto" | "cliente";
type ReportTab = "analisi" | "dettaglio" | "coorti";
type GettoneDim = "negozio" | "addetto" | "saturazione";
type CjMembership = "active" | "inactive";

const SORT_LABELS: Record<SortKey, string> = {
  data: "Data apertura",
  nome: "Nome cliente",
  completamento: "% completamento",
  valore: "Valore cliente",
  scadenza: "In scadenza (T5)",
};

interface ItemDetailsPayload {
  dataAttivazione: string | null;
  pdvDestinazione: string | null;
  imei: string | null;
  rata: string | null;
}

interface JourneyDetail {
  journey: CustomerJourney;
  items: JourneyItemView[];
  drivers: DriverSummary[];
  cbSimReferences?: CjCbSimReference[];
  phoneCommercialSales?: CjPhoneCommercialSale[];
}

type JourneyItemView = CustomerJourneyItem & { pdvDestinazioneEffettiva?: string | null };

interface CjConfig {
  triggerDate: string;
  defaultTriggerDate: string;
}

// Upload DRMS "legacy": salvato prima che il parser conservasse i campi di
// esito (CF/POD/causale). Le sue righe non possono esitare nulla per POD/CF:
// va ricaricato dal file originale. Forma di `CjDrmsLegacyUploadInfo` server.
interface CjDrmsLegacyUpload {
  uploadId: string;
  fileName: string;
  period: string;
  month: number;
  year: number;
  rows: number;
}

interface CjDrmsStatus {
  uploads: number;
  legacyUploads: CjDrmsLegacyUpload[];
  // true finché un "Esita da DRMS" è in corso lato server per l'org.
  outcomeRunning?: boolean;
}

// Polling dello stato DRMS mentre un ricalcolo è in corso (ms).
const DRMS_RUNNING_POLL_MS = 3_000;

interface CjDrmsApplySummary {
  items?: number; matched?: number; notFound?: number; ambiguous?: number;
  mismatches?: number; uploads?: number;
  byState?: Record<string, number>;
  notFoundByDriver?: Record<string, number>;
  legacyUploads?: CjDrmsLegacyUpload[];
  legacyRows?: number;
}

const EMPTY_LEGACY_UPLOADS: CjDrmsLegacyUpload[] = [];

// Stato degli upload DRMS dell'org (quanti, quali legacy). Cache condivisa
// TanStack: usato sia dalla pagina (avviso post "Esita da DRMS") sia dalle
// celle stato economico (motivo del "nessun esito").
function useCjDrmsStatus(enabled = true) {
  return useQuery<CjDrmsStatus>({
    queryKey: ["/api/customer-journeys/drms-status"],
    enabled,
    staleTime: 60_000,
    // Finché il ricalcolo è in corso interroga lo stato a intervalli brevi:
    // al termine il pulsante si riabilita e i dati CJ vengono ricaricati.
    refetchInterval: (q) => (q.state.data?.outcomeRunning ? DRMS_RUNNING_POLL_MS : false),
  });
}

function legacyUploadsLabel(list: CjDrmsLegacyUpload[]): string {
  return list.map((l) => `${l.period}${l.fileName ? ` (${l.fileName})` : ""}`).join(", ");
}

// Testo dell'avviso "upload senza campi di esito" (toast e popover).
function legacyUploadsWarning(list: CjDrmsLegacyUpload[]): string {
  const n = list.length;
  return `${n} upload DRMS ${n === 1 ? "è privo" : "sono privi"} dei campi di esito (CF/POD/causale) e non ${n === 1 ? "può" : "possono"} esitare nulla per POD/PDR o CF: ricarica ${n === 1 ? "il file" : "i file"} ${legacyUploadsLabel(list)} dalla pagina DRMS Commissioning.`;
}

const STATE_VARIANTS: Record<string, string> = {
  inserito: "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30",
  in_lavorazione: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  attivato: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  ko: "bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30",
  pagato: "bg-green-600/15 text-green-700 dark:text-green-300 border-green-600/30",
  annullato: "bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30",
  stornato: "bg-zinc-500/15 text-zinc-600 dark:text-zinc-300 border-zinc-500/30",
  riaccreditato: "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30",
};
// Liquidato presunto (smartphone, nessun processo automatico): arancione "da verificare".
const PRESUMED_PAID_VARIANT = "bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/40";
const DRMS_PAID_DARK_VARIANT =
  "bg-emerald-800/25 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200 border-emerald-800/55 dark:border-emerald-300/45";

function isDrmsPaidItem(it: CustomerJourneyItem): boolean {
  return (
    (it.drmsOutcomeState === "pagato" || it.drmsOutcomeState === "riaccreditato") &&
    (it.economicState === "pagato" || it.economicState === "riaccreditato") &&
    !it.economicStateManual &&
    !it.drmsMismatch
  );
}

// Referente / persona fisica del cliente (Nome Cognome, fallback nominativo).
function journeyReferente(j: CustomerJourney): string {
  const full = [j.nome, j.cognome].filter(Boolean).join(" ").trim();
  return full || j.nominativo || "";
}

function journeyTitle(j: CustomerJourney): string {
  if (j.customerType === "azienda") {
    return j.ragioneSociale || journeyReferente(j) || j.customerKey;
  }
  return journeyReferente(j) || j.customerKey;
}

// Riga secondaria "in secondo piano": per i business, quando il titolo è la
// ragione sociale, mostra il referente amministrativo. Vuoto altrimenti
// (così non si duplica il titolo).
function journeySubtitle(j: CustomerJourney): string {
  if (j.customerType !== "azienda" || !j.ragioneSociale) return "";
  const ref = journeyReferente(j);
  return ref && ref !== j.ragioneSociale ? ref : "";
}

function fmtDate(d: string | Date | null | undefined): string {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("it-IT");
}

// Formatta una data usando le sue componenti UTC: serve per le date "ancorate"
// in UTC (es. la scadenza T5 = fine mese alle 23:59:59.999 UTC) così la
// localizzazione italiana (UTC+1/+2) non le faccia rotolare al giorno dopo.
function fmtDateUTC(d: Date | null | undefined): string {
  if (!d || Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("it-IT", { timeZone: "UTC" });
}

function fmtEuro(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v === 0) return "—";
  return v.toLocaleString("it-IT", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
}

function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v.toLocaleString("it-IT", { maximumFractionDigits: 1 })}%`;
}

// Percentuale di completamento driver di una scheda (driver attivati / totale).
// Funzione pura a livello di modulo: usata dall'ordinamento della lista schede.
function journeyPct(j: JourneyListItem): number {
  const total = CJ_DRIVER_ORDER.length;
  const active = CJ_DRIVER_ORDER.filter(
    (d) => j.drivers?.find((s) => s.driver === d)?.activated,
  ).length;
  return total > 0 ? active / total : 0;
}

// Numero di piste cross-sell (driver NON-mobile) attive di una scheda. Una
// journey è "chiusa" quando arriva a CJ_MAX_PISTE. Usata dall'ordinamento
// "In scadenza" per dare priorità alle journey ancora aperte.
function journeyPisteAttive(j: JourneyListItem): number {
  return CJ_DRIVER_ORDER.filter(
    (d) => d !== "mobile" && j.drivers?.find((s) => s.driver === d)?.activated,
  ).length;
}

const REPORT_DIM_LABEL: Record<ReportDim, string> = {
  negozio: "Negozio",
  addetto: "Addetto",
  cliente: "Cliente / Ragione sociale",
};

// Default vuoti a riferimento stabile: usarli al posto di `?? []` evita di
// generare un nuovo array a ogni render quando la query non ha ancora dati,
// così i useMemo a valle non si invalidano inutilmente.
const EMPTY_JOURNEYS: JourneyListItem[] = [];
const EMPTY_DRIVER_FILTER: CjDriverFilter = {};
const EMPTY_REPORT_ROWS: CjReportRow[] = [];

// Sotto-viste memoizzate: si ri-renderizzano solo quando cambiano le loro
// props (riferimenti stabili grazie ai useMemo/useCallback nel componente
// pagina), così l'apertura di una scheda o la digitazione nei filtri non le
// ricalcola inutilmente. Le dichiarazioni `*Impl` sono hoisted.
const ReportView = memo(ReportViewImpl);
const AnalisiView = memo(AnalisiViewImpl);
const JourneyDetailView = memo(JourneyDetailViewImpl);

// Numero di colonne della griglia schede in base alla larghezza viewport,
// allineato ai breakpoint Tailwind usati nel layout (md=768, lg=1024).
function colsForWidth(w: number): number {
  if (w >= 1024) return 3;
  if (w >= 768) return 2;
  return 1;
}

function useResponsiveColumns(): number {
  const [cols, setCols] = useState(() =>
    typeof window === "undefined" ? 3 : colsForWidth(window.innerWidth),
  );
  useEffect(() => {
    const onResize = () => setCols(colsForWidth(window.innerWidth));
    window.addEventListener("resize", onResize);
    onResize();
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return cols;
}

// Offset assoluto (dal top del documento) di un elemento, ricalcolato al resize
// e ad ogni layout: serve come `scrollMargin` per i window virtualizer, così la
// finestra virtuale è ancorata alla posizione reale della lista/tabella anche
// quando i controlli sopra cambiano altezza (filtri, banner, ecc.).
function useDocumentOffset<T extends HTMLElement>(ref: React.RefObject<T>): number {
  const [offset, setOffset] = useState(0);
  useLayoutEffect(() => {
    const measure = () => {
      const el = ref.current;
      if (el) setOffset(el.getBoundingClientRect().top + window.scrollY);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  });
  return offset;
}

// Classi Tailwind per tono scadenza T5 (bordo+testo), condivise fra card lista
// e scheda di dettaglio così i colori restano allineati.
const CJ_SCADENZA_TONE_CLASS: Record<CjScadenzaTone, string> = {
  red: "border-red-500/40 text-red-600 dark:text-red-400",
  amber: "border-amber-500/40 text-amber-600 dark:text-amber-400",
  emerald: "border-emerald-500/40 text-emerald-600 dark:text-emerald-400",
};
// Anello di evidenza per le card urgenti (da contattare) nella griglia.
const CJ_SCADENZA_RING_CLASS: Record<CjScadenzaTone, string> = {
  red: "ring-1 ring-red-500/50",
  amber: "ring-1 ring-amber-500/50",
  emerald: "",
};

// Fase di attivazione driver → stile pastiglia (bordo/sfondo/testo) + etichetta
// per la legenda. Verde = attivato nel periodo della journey; viola = attivato
// da un altro utente (solo per l'operatore); giallo = contratto pre-esistente
// (attivato prima del periodo). Non attivato = tratteggiato grigio.
const CJ_PHASE_TILE_CLASS: Record<CjDriverPhase, string> = {
  periodo: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  altrui: "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  precedente: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
};
const CJ_PHASE_LABEL: Record<CjDriverPhase, string> = {
  periodo: "Attivato nel periodo",
  altrui: "Attivato da altri",
  precedente: "Attivato in precedenza",
};
const CJ_PHASE_DOT_CLASS: Record<CjDriverPhase, string> = {
  periodo: "bg-emerald-500",
  altrui: "bg-violet-500",
  precedente: "bg-amber-500",
};

// Card singola di una scheda cliente, memoizzata: con la virtualizzazione si
// montano/smontano molte card durante lo scroll, quindi evitiamo di
// ri-renderizzare quelle invariate (onSelect è stabile via useCallback).
const JourneyCard = memo(function JourneyCard({
  j,
  onSelect,
}: {
  j: JourneyListItem;
  onSelect: (id: string) => void;
}) {
  const drivers = CJ_DRIVER_ORDER.map((d) => {
    const s = j.drivers?.find((x) => x.driver === d);
    return {
      driver: d,
      activated: s?.activated ?? false,
      phase: s?.phase ?? null,
    };
  });
  const activeCount = drivers.filter((d) => d.activated).length;
  const total = drivers.length;
  const pct = Math.round((activeCount / total) * 100);
  // Scadenza T5: badge sempre visibile per le journey ancora "aperte" (verde se
  // c'è tempo), con anello di evidenza SOLO quando è urgente (scaduta, oggi o
  // entro 30 giorni) → così si notano subito i clienti in scadenza da
  // contattare senza nascondere l'informazione sugli altri.
  const scadenza =
    j.status === "aperta" ? cjScadenzaInfo(cjDaysToT5(j.openedAt)) : null;
  const scadenzaUrgente = scadenza?.urgent ? scadenza : null;
  return (
    <Card
      className={`cursor-pointer hover-elevate transition-all flex flex-col ${scadenzaUrgente ? CJ_SCADENZA_RING_CLASS[scadenzaUrgente.tone] : ""}`}
      onClick={() => onSelect(j.id)}
      data-testid={`card-journey-${j.id}`}
    >
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="text-base flex items-center gap-2 min-w-0">
            <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${j.customerType === "azienda" ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300" : "bg-sky-500/15 text-sky-600 dark:text-sky-300"}`}>
              {j.customerType === "azienda" ? (
                <Building2 className="h-4 w-4" />
              ) : (
                <User className="h-4 w-4" />
              )}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate" data-testid={`text-journey-name-${j.id}`}>
                {journeyTitle(j)}
              </span>
              {journeySubtitle(j) && (
                <span
                  className="truncate text-xs font-normal text-muted-foreground"
                  data-testid={`text-journey-referente-${j.id}`}
                >
                  {journeySubtitle(j)}
                </span>
              )}
            </span>
          </CardTitle>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <Badge
              variant="outline"
              className={`text-xs ${j.status === "aperta" ? "border-emerald-500/40 text-emerald-700 dark:text-emerald-300" : "text-muted-foreground"}`}
              data-testid={`badge-status-${j.id}`}
            >
              {j.status === "aperta" ? "Aperta" : "Chiusa"}
            </Badge>
            {scadenza && (
              <Badge
                variant="outline"
                className={`text-xs ${CJ_SCADENZA_TONE_CLASS[scadenza.tone]}`}
                data-testid={`badge-scadenza-${j.id}`}
                title={
                  scadenza.urgent
                    ? "Cliente in scadenza da contattare (T5)"
                    : "Scadenza per completare il cross-sell (T5)"
                }
              >
                <Calendar className="h-3 w-3 mr-1" />
                {scadenza.label}
              </Badge>
            )}
          </div>
        </div>
        <CardDescription className="text-xs">
          {j.customerKey} · aperta il {fmtDate(j.openedAt)}
        </CardDescription>
        <div className="space-y-0.5 text-[11px] text-muted-foreground" data-testid={`card-pdv-${j.id}`}>
          <p className="truncate"><span className="font-medium">Origine:</span> {(j.pdvOrigini ?? []).join(", ") || "—"}</p>
          <p className="truncate"><span className="font-medium">Destinazione:</span> {(j.pdvDestinazioni ?? []).map((pdv) =>
            pdv === CJ_NO_DESTINATION_FILTER_VALUE ? "Senza destinazione" : pdv,
          ).join(", ") || "—"}</p>
        </div>
      </CardHeader>
      <CardContent className="mt-auto space-y-3">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">Driver attivati</span>
          <span className="font-semibold tabular-nums" data-testid={`text-driver-count-${j.id}`}>
            {activeCount}/{total}
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-emerald-500 transition-all"
            style={{ width: `${pct}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">Valore cliente</span>
          <span className="font-semibold tabular-nums" data-testid={`text-valore-${j.id}`}>
            {fmtEuro(j.valore)}
          </span>
        </div>
        {j.gettone && (
          <p className="text-xs text-muted-foreground" data-testid={`card-gettone-breakdown-${j.id}`}>
            Gettone base {fmtEuro(j.gettone.gettoneBase)} · extra {fmtEuro(j.gettone.extraStimato)}
            {" "}({j.gettone.extraCoppie} coppie)
          </p>
        )}
        <div className="grid grid-cols-3 gap-1.5">
          {drivers.map((d) => (
            <div
              key={d.driver}
              className={`flex items-center gap-1 rounded-md border px-1.5 py-1 ${d.activated ? CJ_PHASE_TILE_CLASS[d.phase ?? "periodo"] : "border-dashed border-border bg-muted/30 text-muted-foreground"}`}
              data-testid={`card-driver-${d.driver}-${j.id}`}
              data-phase={d.activated ? (d.phase ?? "periodo") : "assente"}
              title={`${CJ_DRIVER_LABELS[d.driver]}: ${d.activated ? (d.phase ? CJ_PHASE_LABEL[d.phase] : "attivato") : "attivabile"}`}
            >
              {d.activated ? (
                <CheckCircle2 className="h-3 w-3 shrink-0" />
              ) : (
                <Circle className="h-3 w-3 shrink-0 opacity-50" />
              )}
              {(() => {
                const Icon = CJ_DRIVER_ICONS[d.driver as CjDriver];
                return Icon ? <Icon className="h-3 w-3 shrink-0" /> : null;
              })()}
              <span className="truncate text-[10px] font-medium leading-tight">
                {CJ_DRIVER_LABELS[d.driver]}
              </span>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
});

// Griglia schede virtualizzata sullo scroll della finestra: renderizza solo le
// righe (di `cols` card) visibili + overscan, così migliaia di schede non
// montano migliaia di nodi DOM tutti insieme. Le altezze variabili (sottotitolo
// referente) sono misurate via `measureElement`.
function VirtualJourneyGrid({
  journeys,
  onSelect,
}: {
  journeys: JourneyListItem[];
  onSelect: (id: string) => void;
}) {
  const cols = useResponsiveColumns();
  const parentRef = useRef<HTMLDivElement>(null);
  const scrollMargin = useDocumentOffset(parentRef);
  const rowCount = Math.ceil(journeys.length / cols);
  const virtualizer = useWindowVirtualizer({
    count: rowCount,
    estimateSize: () => 236,
    overscan: 3,
    scrollMargin,
  });
  return (
    <div
      ref={parentRef}
      style={{ position: "relative", height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map((vr) => {
        const start = vr.index * cols;
        const rowItems = journeys.slice(start, start + cols);
        return (
          <div
            key={vr.key}
            data-index={vr.index}
            ref={virtualizer.measureElement}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              transform: `translateY(${vr.start - scrollMargin}px)`,
            }}
          >
            <div
              className="grid gap-3 pb-3"
              style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
            >
              {rowItems.map((j) => (
                <JourneyCard key={j.id} j={j} onSelect={onSelect} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function CustomerJourneyPage() {
  const { profile } = useAuth();
  const { toast } = useToast();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<CjView>("schede");
  const [cjMembership, setCjMembership] = useState<CjMembership>("active");
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"tutti" | "privato" | "azienda">("tutti");
  // Multi-selezione negozi (Task #466): vuoto = tutti, selezioni = OR.
  const [pdvFilter, setPdvFilter] = useState<string[]>([]);
  const [pdvOrigineFilter, setPdvOrigineFilter] = useState<string[]>([]);
  const [pdvDestinazioneFilter, setPdvDestinazioneFilter] = useState<string[]>([]);
  const [ragioneSocialeFilter, setRagioneSocialeFilter] = useState("");
  const [addettoFilter, setAddettoFilter] = useState<string>("tutti");
  const [stateFilter, setStateFilter] = useState<string>("tutti");
  // Filtro per driver acquistati (solo schede): per pista "any" | "con" | "senza".
  const [driverFilter, setDriverFilter] = useState<CjDriverFilter>(EMPTY_DRIVER_FILTER);
  const [productFilters, setProductFilters] = useState<CjProductFilters>(EMPTY_CJ_PRODUCT_FILTERS);
  const [reportDim, setReportDim] = useState<ReportDim>("negozio");
  const [pdvAttribution, setPdvAttribution] = useState<"origine" | "destinazione">("origine");
  const [reportTab, setReportTab] = useState<ReportTab>("analisi");
  const [gettoneDim, setGettoneDim] = useState<GettoneDim>("negozio");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [saturation, setSaturation] = useState<number>(100);
  const [extraProdotti, setExtraProdotti] = useState<number>(CJ_MAX_PISTE);
  const [sortKey, setSortKey] = useState<SortKey>("data");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [triggerDateInput, setTriggerDateInput] = useState<string>("");

  const isAdmin = ["super_admin", "admin"].includes(profile?.role || "");
  const [listPdfPending, setListPdfPending] = useState(false);

  const journeysQuery = useQuery<JourneyListItem[]>({
    queryKey: ["/api/customer-journeys"],
  });

  const detailQuery = useQuery<JourneyDetail>({
    queryKey: ["/api/customer-journeys", selectedId],
    enabled: !!selectedId,
  });

  // Caricata sia in vista Report sia in vista Schede: la vista Schede la usa
  // per il filtro "Inserimento SIM dal–al" (la data di inserimento SIM vive
  // nelle righe report), così le card possono essere filtrate per coorte di
  // inserimento senza flicker.
  const reportQuery = useQuery<CjReportRow[]>({
    queryKey: ["/api/customer-journeys/report"],
    enabled: !selectedId,
  });
  // Keep the read-only sales diagnostic aligned when the existing report refreshes.
  useEffect(() => {
    if (reportQuery.dataUpdatedAt) {
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report-mobile-sources"] });
    }
  }, [reportQuery.dataUpdatedAt]);

  // Caricata per TUTTI i ruoli (non solo admin): il floor dell'Analisi gettoni
  // alla data trigger deve valere anche per gli operatori, altrimenti vedrebbero
  // SIM antecedenti al cutover. La modifica del valore resta admin-only (PUT).
  const configQuery = useQuery<CjConfig>({
    queryKey: ["/api/customer-journey-config"],
  });

  // Sincronizza il mese di apertura journey e applica di default il filtro
  // "Inserimento SIM dal–al" sullo stesso mese (senza sovrascrivere eventuali
  // modifiche o azzeramenti manuali finché il mese configurato non cambia).
  const lastSyncedTriggerMonthRef = useRef<string | null>(null);
  useEffect(() => {
    if (configQuery.data?.triggerDate) {
      // L'input <type="month"> vuole "YYYY-MM"; la config è salvata come
      // data completa "YYYY-MM-DD" (primo del mese), quindi tronchiamo.
      const ym = configQuery.data.triggerDate.slice(0, 7);
      setTriggerDateInput(ym);
      if (lastSyncedTriggerMonthRef.current !== ym) {
        lastSyncedTriggerMonthRef.current = ym;
        const range = cjMonthDateRange(ym);
        if (range) {
          setDateFrom(range.from);
          setDateTo(range.to);
        }
      }
    }
  }, [configQuery.data?.triggerDate]);

  const triggerDateLabel = configQuery.data?.triggerDate
    ? fmtDate(configQuery.data.triggerDate)
    : "";

  const reconcileMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/customer-journeys/reconcile");
      return res.json();
    },
    onSuccess: (data: { journeys?: number; items?: number; skippedNoIdentity?: number; skippedNoIdentityWithDriver?: number; t0MovedBack?: number; t0MovedForward?: number }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report-cohorts"] });
      // Gli scarti per identità cliente mancante non devono sparire in
      // silenzio: li mostriamo quando riguardano articoli di piste tracciate.
      const skipped = data?.skippedNoIdentityWithDriver ?? 0;
      const skippedNote = skipped > 0
        ? ` ${skipped} vendite con pista tracciata non agganciate (cliente senza CF/P.IVA).`
        : "";
      const movedBack = data?.t0MovedBack ?? 0;
      const movedFwd = data?.t0MovedForward ?? 0;
      const movedNote = movedBack + movedFwd > 0
        ? ` T0 ricalcolato su ${movedBack + movedFwd} journey (${movedBack} anticipate, ${movedFwd} posticipate).`
        : "";
      toast({
        title: "Rigenerazione completata",
        description: `${data?.journeys ?? 0} journey, ${data?.items ?? 0} contratti elaborati.${skippedNote}${movedNote}`,
      });
    },
    onError: (err: unknown) => {
      toast({
        title: "Errore",
        description: err instanceof Error ? err.message : "Rigenerazione fallita",
        variant: "destructive",
      });
    },
  });

  // Stato del ricalcolo "Esita da DRMS" lato server: finché `outcomeRunning`
  // è true il pulsante resta disabilitato con spinner (un altro clic verrebbe
  // solo coalizzato nel run in corso). Al passaggio running → fermo i dati CJ
  // vengono ricaricati, senza aspettare il refetch periodico della campanella.
  const drmsStatusQuery = useCjDrmsStatus(isAdmin);
  const drmsOutcomeRunning = !!drmsStatusQuery.data?.outcomeRunning;
  const prevDrmsRunningRef = useRef(false);
  useEffect(() => {
    if (prevDrmsRunningRef.current && !drmsOutcomeRunning) {
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report-cohorts"] });
      queryClient.invalidateQueries({ queryKey: ["/api/bisuite-notifications"] });
      toast({
        title: "Esito da DRMS terminato",
        description: "Il ricalcolo in background è concluso: il riepilogo è nelle notifiche e le schede sono state aggiornate.",
        duration: 8_000,
      });
    }
    prevDrmsRunningRef.current = drmsOutcomeRunning;
  }, [drmsOutcomeRunning, toast]);

  // "Esita da DRMS": rielabora tutti i DRMS caricati e aggiorna lo stato
  // economico dei contratti (admin).
  const esitaDrmsMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/customer-journeys/esita-drms");
      return res.json();
    },
    onSuccess: (raw: CjDrmsApplySummary | { pending: true; message?: string }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report-cohorts"] });
      if ("pending" in raw && raw.pending) {
        // Segna subito il run come in corso (il polling lo confermerà) così
        // il pulsante si disabilita senza attendere il prossimo refetch.
        queryClient.setQueryData<CjDrmsStatus>(["/api/customer-journeys/drms-status"], (old) =>
          old ? { ...old, outcomeRunning: true } : { uploads: 0, legacyUploads: [], outcomeRunning: true });
        prevDrmsRunningRef.current = true;
        queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/drms-status"] });
        // Ricalcolo lungo: il server ha risposto 202 e il riepilogo arriverà
        // come notifica nella campanella.
        toast({
          title: "Esito da DRMS in elaborazione",
          description: raw.message ?? "Il ricalcolo continua in background: il riepilogo arriverà nelle notifiche.",
          duration: 10_000,
        });
        return;
      }
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/drms-status"] });
      const data = raw as CjDrmsApplySummary;
      const bs = data?.byState ?? {};
      const parts = CJ_ECONOMIC_STATES
        .map((st) => `${bs[st] ?? 0} ${CJ_ECONOMIC_STATE_LABELS[st].toLowerCase()}`)
        .join(", ");
      const nfd = data?.notFoundByDriver ?? {};
      const nfParts = CJ_DRIVER_ORDER.filter((d) => (nfd[d] ?? 0) > 0)
        .map((d) => `${nfd[d]} ${CJ_DRIVER_LABELS[d].toLowerCase()}`).join(", ");
      const legacy = data?.legacyUploads ?? [];
      toast({
        title: (data?.uploads ?? 0) === 0 ? "Nessun DRMS caricato" : "Esito da DRMS completato",
        description: `${data?.matched ?? 0}/${data?.items ?? 0} contratti esitati (${parts}); ${data?.notFound ?? 0} non trovati${nfParts ? ` (${nfParts})` : ""}, ${data?.ambiguous ?? 0} ambigui, ${data?.mismatches ?? 0} incongruenze con stato manuale.`,
      });
      if (legacy.length > 0) {
        toast({
          title: `${legacy.length} upload DRMS senza campi di esito`,
          description: legacyUploadsWarning(legacy),
          variant: "destructive",
          duration: 15_000,
        });
      }
    },
    onError: (err: unknown) => {
      toast({
        title: "Errore",
        description: err instanceof Error ? err.message : "Esito da DRMS fallito",
        variant: "destructive",
      });
    },
  });

  const configMutation = useMutation({
    mutationFn: async (triggerDate: string) => {
      const res = await apiRequest("PUT", "/api/customer-journey-config", { triggerDate });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journey-config"] });
      toast({
        title: "Mese aggiornato",
        description: "Rigenera da BiSuite per applicare il nuovo mese.",
      });
    },
    onError: (err: unknown) => {
      toast({
        title: "Errore",
        description: err instanceof Error ? err.message : "Salvataggio data fallito",
        variant: "destructive",
      });
    },
  });

  const stateMutation = useMutation({
    mutationFn: async ({ id, state }: { id: string; state: CjItemState }) => {
      const res = await apiRequest("PATCH", `/api/customer-journey-items/${id}/state`, { state });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys", selectedId] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report-cohorts"] });
    },
    onError: (err: unknown) => {
      toast({
        title: "Errore",
        description: err instanceof Error ? err.message : "Aggiornamento stato fallito",
        variant: "destructive",
      });
    },
  });

  const economicStateMutation = useMutation({
    mutationFn: async ({ id, economicState }: { id: string; economicState: CjEconomicState | null }) => {
      const res = await apiRequest("PATCH", `/api/customer-journey-items/${id}/economic-state`, { economicState });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys", selectedId] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report-cohorts"] });
    },
    onError: (err: unknown) => {
      toast({
        title: "Errore",
        description: err instanceof Error ? err.message : "Aggiornamento stato economico fallito",
        variant: "destructive",
      });
    },
  });

  const gettoneMutation = useMutation({
    mutationFn: async ({ id, confirmed }: { id: string; confirmed: boolean }) => {
      const res = await apiRequest("PATCH", `/api/customer-journey-items/${id}/gettone`, { confirmed });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys", selectedId] });
    },
    onError: (err: unknown) => {
      toast({
        title: "Errore",
        description: err instanceof Error ? err.message : "Conferma gettone fallita",
        variant: "destructive",
      });
    },
  });

  const detailsMutation = useMutation({
    mutationFn: async ({ id, details }: { id: string; details: ItemDetailsPayload }) => {
      const res = await apiRequest("PATCH", `/api/customer-journey-items/${id}/details`, details);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys", selectedId] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report-cohorts"] });
      toast({ title: "Dettagli aggiornati" });
    },
    onError: (err: unknown) => {
      toast({
        title: "Errore",
        description: err instanceof Error ? err.message : "Aggiornamento dettagli fallito",
        variant: "destructive",
      });
    },
  });

  const ragioneSocialeMutation = useMutation({
    mutationFn: async ({ id, ragioneSociale }: { id: string; ragioneSociale: string | null }) => {
      const res = await apiRequest("PATCH", `/api/customer-journeys/${id}/ragione-sociale`, { ragioneSociale });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys", selectedId] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report"] });
      queryClient.invalidateQueries({ queryKey: ["/api/customer-journeys/report-cohorts"] });
      toast({ title: "Ragione sociale aggiornata" });
    },
    onError: (err: unknown) => {
      toast({
        title: "Errore",
        description: err instanceof Error ? err.message : "Aggiornamento ragione sociale fallito",
        variant: "destructive",
      });
    },
  });

  const allJourneys = journeysQuery.data ?? EMPTY_JOURNEYS;
  const reportRows = reportQuery.data ?? EMPTY_REPORT_ROWS;

  // Mostra SOLO le journey aperte a partire dalla data configurata: le journey
  // residue di mesi precedenti (dati storici anteriori all'ultimo cambio della
  // "Data di apertura journey") restano nascoste, coerentemente con "le journey
  // si aprono da questa data". Il floor è la mezzanotte della data configurata.
  const triggerDate = configQuery.data?.triggerDate;
  const journeys = useMemo(
    () => allJourneys.filter((j) => cjOpenedFromTriggerDate(j.openedAt, triggerDate)),
    [allJourneys, triggerDate],
  );

  // Opzioni dei filtri Negozio/Operatore/Stato: unione dei valori distinti
  // presenti nelle schede (facet) e nelle righe report, così entrambe le viste
  // condividono lo stesso menù.
  const pdvOptions = useMemo(() => {
    const s = new Set<string>();
    for (const j of journeys) for (const p of j.pdvs ?? []) if (p) s.add(p);
    for (const r of reportRows) if (r.pdv) s.add(r.pdv);
    return Array.from(s).sort((a, b) => a.localeCompare(b, "it"));
  }, [journeys, reportRows]);
  const pdvFilterOptions = useMemo(
    () => pdvOptions.map((p) => ({ value: p, label: p })),
    [pdvOptions],
  );
  const pdvOrigineOptions = useMemo(() => {
    const s = new Set<string>();
    for (const j of journeys) for (const p of j.pdvOrigini ?? []) if (p) s.add(p);
    for (const r of reportRows) if (r.pdvOrigine) s.add(r.pdvOrigine);
    return Array.from(s).sort((a, b) => a.localeCompare(b, "it"));
  }, [journeys, reportRows]);
  const pdvOrigineFilterOptions = useMemo(
    () => pdvOrigineOptions.map((p) => ({ value: p, label: p })),
    [pdvOrigineOptions],
  );
  const pdvDestinazioneFilterOptions = useMemo(() => {
    const s = new Set<string>();
    for (const j of journeys) for (const p of j.pdvDestinazioni ?? []) if (p) s.add(p);
    for (const r of reportRows) {
      const destination = (r.pdvDestinazioneEffettiva ?? "").trim();
      s.add(destination || CJ_NO_DESTINATION_FILTER_VALUE);
    }
    return Array.from(s)
      .map((value) => ({
        value,
        label: value === CJ_NO_DESTINATION_FILTER_VALUE ? "Senza destinazione" : value,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, "it"));
  }, [journeys, reportRows]);
  const addettoOptions = useMemo(() => {
    const s = new Set<string>();
    for (const j of journeys) for (const a of j.addetti ?? []) if (a) s.add(a);
    for (const r of reportRows) if (r.addetto) s.add(r.addetto);
    return Array.from(s).sort((a, b) => a.localeCompare(b, "it"));
  }, [journeys, reportRows]);
  const stateOptions = useMemo(() => {
    const s = new Set<string>();
    for (const j of journeys) for (const st of j.states ?? []) if (st) s.add(st);
    for (const r of reportRows) {
      if (r.state) s.add(r.state);
      if (r.economicState) s.add(r.economicState);
    }
    return [...CJ_ITEM_STATES, ...CJ_ECONOMIC_STATES].filter((st) => s.has(st));
  }, [journeys, reportRows]);

  const activeFilters: CjListFilters = useMemo(() => ({
    typeFilter, pdvFilter, pdvOrigineFilter, pdvDestinazioneFilter,
    ragioneSocialeFilter, addettoFilter, stateFilter, search,
  }), [typeFilter, pdvFilter, pdvOrigineFilter, pdvDestinazioneFilter, ragioneSocialeFilter, addettoFilter, stateFilter, search]);

  // Lista schede: una journey espone gli array di facet (PDV/addetti/stati)
  // raccolti fra i suoi item.
  // Base delle schede con TUTTI i filtri tranne il tipo cliente: i chip
  // Tutti/Privati/Business SONO il filtro tipo, quindi i loro contatori devono
  // riflettere il set correntemente filtrato (ricerca/PDV/operatore/stato +
  // data di inserimento), non il totale grezzo.
  const productJourneyIds = useMemo(
    () => cjProductJourneyIds(reportRows, productFilters),
    [reportRows, productFilters],
  );
  const filteredNoType = useMemo(() => journeys.filter((j) =>
    (productJourneyIds == null || productJourneyIds.has(j.id)) && matchesCjFilters({
    customerType: j.customerType,
    pdvs: j.pdvs ?? [],
    pdvOrigini: j.pdvOrigini ?? [],
    pdvDestinazioni: j.pdvDestinazioni ?? [],
    ragioneSociale: j.ragioneSociale ?? null,
    addetti: j.addetti ?? [],
    states: j.states ?? [],
    searchHay: cjJourneySearchHay(j, journeyTitle(j)),
  }, { ...activeFilters, typeFilter: "tutti" })
    && matchesCjDriverFilter(
      (j.drivers ?? []).filter((d) => d.activated).map((d) => d.driver),
      driverFilter,
    )), [journeys, activeFilters, driverFilter, productJourneyIds]);

  // Membership is taken from the canonical mobile-driver summary, not from
  // report rows (which may be scoped to another operator).
  const activeNoType = useMemo(
    () => filteredNoType.filter((j) => isCjJourneyQualified(j)),
    [filteredNoType],
  );
  const inactiveNoType = useMemo(
    () => filteredNoType.filter((j) => !isCjJourneyQualified(j)),
    [filteredNoType],
  );

  // For active journeys, preserve gettoni's SIM insertion-date semantics.
  // Inactive journeys have no active SIM to drive that model, so supplement
  // their dates from report items—never substitute openedAt.
  const datedMemberships = useMemo(() => {
    if (!dateFrom && !dateTo) return { active: activeNoType, inactive: inactiveNoType };
    const activeAllowed = new Set(filterGettoneByInsertDate(
      buildGettoneJourneys(reportRows), dateFrom || null, dateTo || null,
    ).map((g) => g.journeyId));
    const insertDates = cjUnqualifiedInsertDates(reportRows);
    const inactiveInRange = (j: JourneyListItem) => {
      const date = insertDates.get(j.id);
      if (!date) return false;
      const day = date.slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(day) &&
        (!dateFrom || day >= dateFrom) && (!dateTo || day <= dateTo);
    };
    return {
      active: activeNoType.filter((j) => activeAllowed.has(j.id)),
      inactive: inactiveNoType.filter(inactiveInRange),
    };
  }, [activeNoType, inactiveNoType, reportRows, dateFrom, dateTo]);
  const simInsertNoType = cjMembership === "active" ? datedMemberships.active : datedMemberships.inactive;

  // Lista schede effettiva: applica il filtro tipo cliente sopra la base.
  const simInsertFiltered = useMemo(
    () => (typeFilter === "tutti"
      ? simInsertNoType
      : simInsertNoType.filter((j) => j.customerType === typeFilter)),
    [simInsertNoType, typeFilter],
  );

  // Contatori dei chip: derivati dalla base già filtrata (senza il tipo).
  const countTutti = simInsertNoType.length;
  const countPrivato = useMemo(
    () => simInsertNoType.filter((j) => j.customerType === "privato").length,
    [simInsertNoType],
  );
  const countAzienda = useMemo(
    () => simInsertNoType.filter((j) => j.customerType === "azienda").length,
    [simInsertNoType],
  );
  const membershipActiveCount = typeFilter === "tutti" ? datedMemberships.active.length : datedMemberships.active.filter((j) => j.customerType === typeFilter).length;
  const membershipInactiveCount = typeFilter === "tutti" ? datedMemberships.inactive.length : datedMemberships.inactive.filter((j) => j.customerType === typeFilter).length;

  // Righe report filtrate con gli stessi filtri della lista schede: una riga
  // item-level ha un singolo PDV/addetto/stato (wrappati in array).
  const reportFiltered = useMemo(() => reportRows.filter((r) => matchesCjFilters({
    customerType: r.customerType,
    pdvs: r.pdv ? [r.pdv] : [],
    pdvOrigini: r.pdvOrigine ? [r.pdvOrigine] : [],
    pdvDestinazioni: r.pdvDestinazioneEffettiva?.trim()
      ? [r.pdvDestinazioneEffettiva.trim()]
      : [CJ_NO_DESTINATION_FILTER_VALUE],
    ragioneSociale: r.ragioneSociale ?? null,
    addetti: r.addetto ? [r.addetto] : [],
    states: [r.state, r.economicState].filter((x): x is CjItemState | CjEconomicState => !!x),
    searchHay: [r.cliente, r.ragioneSociale, r.customerKey, r.addetto, r.pdvOrigine, r.pdvDestinazioneEffettiva].filter(Boolean).join(" "),
  }, activeFilters)), [reportRows, activeFilters]);

  const reportGroups = useMemo(() => aggregateReport(reportFiltered, (r) => {
    if (reportDim === "negozio") {
      const pdv = cjReportPdv(r, pdvAttribution);
      const noDestination = pdv === CJ_NO_DESTINATION_FILTER_VALUE;
      return { key: pdv || "—", label: noDestination ? "Senza destinazione" : pdv || "Senza negozio" };
    }
    if (reportDim === "addetto") {
      return { key: r.addetto || "—", label: r.addetto || "Senza addetto" };
    }
    return { key: r.journeyId, label: r.cliente || r.customerKey };
  }), [reportFiltered, reportDim, pdvAttribution]);

  const reportTotals = useMemo(() => reportFiltered.reduce(
    (acc, r) => {
      acc.contratti += 1;
      acc.journeys.add(r.journeyId);
      if (isCjItemActive(r)) acc.attivati += 1;
      return acc;
    },
    { contratti: 0, attivati: 0, journeys: new Set<string>() },
  ), [reportFiltered]);
  // Totali in forma serializzabile per ReportView (riferimento stabile per memo).
  const reportTotalsView = useMemo(() => ({
    clienti: reportTotals.journeys.size,
    contratti: reportTotals.contratti,
    attivati: reportTotals.attivati,
  }), [reportTotals]);

  // Analisi gettoni/fatturato (Task #192, aggiornato Task #712): costruiamo le
  // journey COMPLETE da tutte le righe visibili del report prima di applicare i
  // filtri UI, così filtrare per Negozio/Addetto/Stato/Ricerca seleziona i
  // clienti corrispondenti senza troncare le piste cross-sell T0–T5 vendute da
  // altri negozi o addetti.
  // Coorte gettoni: (1) pavimento per data di ATTIVAZIONE SIM = la data
  // Customer Journey impostata in config (mostriamo solo le SIM fatte da quella
  // data in poi); (2) filtro a intervallo dell'utente per data di INSERIMENTO.
  const gettoneJourneys = useMemo(() => {
    const all = buildGettoneJourneys(reportRows, pdvAttribution);
    const matched = filterGettoneJourneysByFilters(reportRows, all, activeFilters);
    const floored = configQuery.data?.triggerDate
      ? filterGettoneByDate(matched, configQuery.data.triggerDate, null)
      : matched;
    return filterGettoneByInsertDate(floored, dateFrom || null, dateTo || null);
  }, [reportRows, pdvAttribution, activeFilters, configQuery.data?.triggerDate, dateFrom, dateTo]);
  const gettoneTot = useMemo(
    () => gettoneTotals(gettoneJourneys, saturation, extraProdotti),
    [gettoneJourneys, saturation, extraProdotti],
  );
  const allowedPdvKeys = useMemo(
    () => getCjAllowedPdvKeys(activeFilters, pdvAttribution),
    [activeFilters, pdvAttribution],
  );
  const allowedAddettoKeys = useMemo(
    () => getCjAllowedAddettoKeys(activeFilters),
    [activeFilters],
  );
  const gettoneGroupsByPdv = useMemo(
    () => aggregateGettoneByPdv(gettoneJourneys, saturation, extraProdotti, allowedPdvKeys),
    [gettoneJourneys, saturation, extraProdotti, allowedPdvKeys],
  );
  const gettoneAddettiByPdvMap = useMemo(
    () => aggregateGettoneAddettiByPdv(gettoneJourneys, saturation, extraProdotti, {
      allowedPdvs: allowedPdvKeys,
      allowedAddetti: allowedAddettoKeys,
    }),
    [gettoneJourneys, saturation, extraProdotti, allowedPdvKeys, allowedAddettoKeys],
  );
  const gettoneGroupsByAddetto = useMemo(
    () => aggregateGettoneByAddetto(gettoneJourneys, saturation, extraProdotti, allowedAddettoKeys),
    [gettoneJourneys, saturation, extraProdotti, allowedAddettoKeys],
  );
  const gettoneGroups = gettoneDim === "negozio" ? gettoneGroupsByPdv : gettoneGroupsByAddetto;
  // Dettaglio item-level coerente sia per negozio sia per addetto.
  const gettoneDetailByPdvMap = useMemo(
    () => gettoneDetailByPdv(gettoneJourneys),
    [gettoneJourneys],
  );
  const gettoneDetailByAddettoMap = useMemo(
    () => gettoneDetailByAddetto(gettoneJourneys),
    [gettoneJourneys],
  );
  const gettoneDetail = gettoneDim === "negozio" ? gettoneDetailByPdvMap : gettoneDetailByAddettoMap;

  const hasActiveFilters =
    typeFilter !== "tutti" || pdvFilter.length > 0 ||
    pdvOrigineFilter.length > 0 || pdvDestinazioneFilter.length > 0 ||
    !!ragioneSocialeFilter.trim() ||
    addettoFilter !== "tutti" || stateFilter !== "tutti" || !!search.trim() ||
    !!dateFrom || !!dateTo || isCjDriverFilterActive(driverFilter) || isCjProductFilterActive(productFilters);

  const resetFilters = useCallback(() => {
    setTypeFilter("tutti");
    setPdvFilter([]);
    setPdvOrigineFilter([]);
    setPdvDestinazioneFilter([]);
    setRagioneSocialeFilter("");
    setAddettoFilter("tutti");
    setStateFilter("tutti");
    setSearch("");
    setDateFrom("");
    setDateTo("");
    setDriverFilter(EMPTY_DRIVER_FILTER);
    setProductFilters(EMPTY_CJ_PRODUCT_FILTERS);
  }, []);

  const cycleDriverFilter = useCallback((d: CjDriver) => {
    setDriverFilter((prev) => {
      const next = nextCjDriverFilterMode(prev[d]);
      const out: CjDriverFilter = { ...prev, [d]: next };
      if (next === "any") delete out[d];
      return Object.keys(out).length === 0 ? EMPTY_DRIVER_FILTER : out;
    });
  }, []);

  const sorted = useMemo(() => [...simInsertFiltered].sort((a, b) => {
    let cmp = 0;
    switch (sortKey) {
      case "data":
        cmp = new Date(a.openedAt ?? 0).getTime() - new Date(b.openedAt ?? 0).getTime();
        break;
      case "nome":
        cmp = journeyTitle(a).localeCompare(journeyTitle(b), "it", { sensitivity: "base" });
        break;
      case "completamento":
        cmp = journeyPct(a) - journeyPct(b);
        break;
      case "valore":
        cmp = (a.valore ?? 0) - (b.valore ?? 0);
        break;
      case "scadenza": {
        const va = cjScadenzaSortValue({
          openedAt: a.openedAt, pisteAttive: journeyPisteAttive(a), maxPiste: CJ_MAX_PISTE,
        });
        const vb = cjScadenzaSortValue({
          openedAt: b.openedAt, pisteAttive: journeyPisteAttive(b), maxPiste: CJ_MAX_PISTE,
        });
        // Guard Infinity - Infinity = NaN (journey sature/senza data/scadute).
        cmp = va === vb ? 0 : va - vb;
        break;
      }
    }
    return sortDir === "asc" ? cmp : -cmp;
  }), [simInsertFiltered, sortKey, sortDir]);

  // Indice della scheda aperta nell'elenco ordinato/filtrato: serve per la
  // navigazione precedente/successiva senza chiudere la scheda (Task #215).
  const selectedIndex = useMemo(
    () => (selectedId ? sorted.findIndex((j) => j.id === selectedId) : -1),
    [sorted, selectedId],
  );
  const goToOffset = useCallback(
    (delta: number) => {
      if (selectedIndex < 0) return;
      const next = selectedIndex + delta;
      if (next < 0 || next >= sorted.length) return;
      setSelectedId(sorted[next].id);
    },
    [selectedIndex, sorted],
  );

  // Frecce sinistra/destra per scorrere le schede. Ignora gli eventi mentre si
  // digita in un campo o un dialog è aperto, così non si naviga per sbaglio.
  useEffect(() => {
    if (!selectedId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        t?.isContentEditable ||
        t?.closest('[role="dialog"]')
      ) {
        return;
      }
      e.preventDefault();
      goToOffset(e.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, goToOffset]);

  const listFilterLabel = useMemo(() => {
    const parts: string[] = [cjMembership === "active" ? "Schede clienti · Attivi in CJ" : "Schede clienti · Non più qualificati"];
    parts.push(...cjAppliedFilterMetadata({ ...activeFilters, ...productFilters }, dateFrom, dateTo)
      .map(({ label, value }) => `${label}: ${value}`));
    const con = CJ_NON_MOBILE_DRIVERS.filter((d) => driverFilter[d] === "con").map((d) => CJ_DRIVER_LABELS[d]);
    const senza = CJ_NON_MOBILE_DRIVERS.filter((d) => driverFilter[d] === "senza").map((d) => CJ_DRIVER_LABELS[d]);
    if (con.length) parts.push(`Con: ${con.join(", ")}`);
    if (senza.length) parts.push(`Senza: ${senza.join(", ")}`);
    parts.push(`Ordine: ${SORT_LABELS[sortKey]} ${sortDir === "asc" ? "↑" : "↓"}`);
    return parts.join(" · ");
  }, [cjMembership, activeFilters, productFilters, dateFrom, dateTo, driverFilter, sortKey, sortDir]);

  const handleExportListPdf = useCallback(async () => {
    setListPdfPending(true);
    try {
      await exportJourneyListPdf({ journeys: sorted, filterLabel: listFilterLabel });
    } catch (err) {
      toast({
        title: "Errore",
        description: err instanceof Error ? err.message : "Export PDF fallito",
        variant: "destructive",
      });
    } finally {
      setListPdfPending(false);
    }
  }, [sorted, listFilterLabel, toast]);

  const handleExportListExcel = useCallback(() => {
    try {
      exportJourneyListExcel({ journeys: sorted, filterLabel: listFilterLabel });
    } catch (err) {
      toast({
        title: "Errore",
        description: err instanceof Error ? err.message : "Export Excel fallito",
        variant: "destructive",
      });
    }
  }, [sorted, listFilterLabel, toast]);

  // Callback stabili per JourneyDetailView: le funzioni mutate di react-query
  // hanno identità stabile, quindi questi handler non cambiano fra i render e
  // rendono efficace il React.memo sulla scheda di dettaglio.
  const handleSetState = useCallback(
    (id: string, state: CjItemState) => stateMutation.mutate({ id, state }),
    [stateMutation],
  );
  const handleSetEconomicState = useCallback(
    (id: string, economicState: CjEconomicState | null) => economicStateMutation.mutate({ id, economicState }),
    [economicStateMutation],
  );
  const handleSetGettone = useCallback(
    (id: string, confirmed: boolean) => gettoneMutation.mutate({ id, confirmed }),
    [gettoneMutation],
  );
  const handleSaveDetails = useCallback(
    (id: string, details: ItemDetailsPayload) => detailsMutation.mutate({ id, details }),
    [detailsMutation],
  );
  const handleSaveRagioneSociale = useCallback(
    (id: string, ragioneSociale: string | null) =>
      ragioneSocialeMutation.mutate({ id, ragioneSociale }),
    [ragioneSocialeMutation],
  );

  return (
    <div className="min-h-screen">
      <AppNavbar title="Customer Journey" />
      <main className="container mx-auto px-3 sm:px-6 py-6 space-y-6">
        {!selectedId ? (
          <>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
                  <RouteIcon className="h-5 w-5 text-primary" />
                  Customer Journey
                </h2>
                <p className="text-sm text-muted-foreground" data-testid="text-trigger-date-desc">
                  Cross-sell sui clienti da nuova attivazione mobile
                  {triggerDateLabel ? ` (dal ${triggerDateLabel}).` : "."}
                </p>
              </div>
              {isAdmin && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    onClick={() => esitaDrmsMutation.mutate()}
                    disabled={esitaDrmsMutation.isPending || drmsOutcomeRunning}
                    data-testid="button-esita-drms"
                    data-drms-running={drmsOutcomeRunning ? "true" : "false"}
                    title={drmsOutcomeRunning
                      ? "Un esito da DRMS è già in corso per la tua azienda: attendi la notifica di fine elaborazione"
                      : "Rielabora tutti i DRMS caricati e aggiorna lo stato economico dei contratti"}
                  >
                    {esitaDrmsMutation.isPending || drmsOutcomeRunning ? (
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    ) : (
                      <Receipt className="h-4 w-4 mr-2" />
                    )}
                    {drmsOutcomeRunning && !esitaDrmsMutation.isPending ? "Esito DRMS in corso…" : "Esita da DRMS"}
                  </Button>
                  <Button
                    onClick={() => reconcileMutation.mutate()}
                    disabled={reconcileMutation.isPending}
                    data-testid="button-reconcile"
                  >
                    {reconcileMutation.isPending ? (
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    ) : (
                      <RefreshCw className="h-4 w-4 mr-2" />
                    )}
                    Rigenera da BiSuite
                  </Button>
                </div>
              )}
            </div>

            {isAdmin && (
              <Card data-testid="card-cj-config">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Configurazione modulo</CardTitle>
                  <CardDescription>
                    Le customer journey si aprono dalle nuove attivazioni mobile a partire
                    da questo mese. Dopo la modifica, usa “Rigenera da BiSuite” per applicarla.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="cj-trigger-date">Mese di apertura journey</Label>
                      <Input
                        id="cj-trigger-date"
                        type="month"
                        value={triggerDateInput}
                        onChange={(e) => {
                          const nextYm = e.target.value;
                          setTriggerDateInput(nextYm);
                          if (nextYm) {
                            lastSyncedTriggerMonthRef.current = nextYm;
                            const range = cjMonthDateRange(nextYm);
                            if (range) {
                              setDateFrom(range.from);
                              setDateTo(range.to);
                            }
                          }
                        }}
                        className="w-full sm:w-48"
                        data-testid="input-trigger-date"
                      />
                    </div>
                    <Button
                      variant="outline"
                      onClick={() => triggerDateInput && configMutation.mutate(`${triggerDateInput}-01`)}
                      disabled={
                        configMutation.isPending ||
                        !triggerDateInput ||
                        triggerDateInput === configQuery.data?.triggerDate?.slice(0, 7)
                      }
                      data-testid="button-save-trigger-date"
                    >
                      {configMutation.isPending ? (
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      ) : null}
                      Salva mese
                    </Button>
                    {configQuery.data?.defaultTriggerDate &&
                      configQuery.data.triggerDate !== configQuery.data.defaultTriggerDate && (
                        <Button
                          variant="ghost"
                          onClick={() => configMutation.mutate(configQuery.data!.defaultTriggerDate)}
                          disabled={configMutation.isPending}
                          data-testid="button-reset-trigger-date"
                        >
                          Ripristina default ({fmtDate(configQuery.data.defaultTriggerDate)})
                        </Button>
                      )}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Navigazione interna: Schede clienti vs Reportistica (Task #187) */}
            <div className="flex items-center gap-1 border-b border-border">
              <button
                type="button"
                onClick={() => setView("schede")}
                className={`flex items-center gap-2 px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${view === "schede" ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
                data-testid="tab-schede"
              >
                <LayoutGrid className="h-4 w-4" />
                Schede clienti
              </button>
              <button
                type="button"
                onClick={() => setView("report")}
                className={`flex items-center gap-2 px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${view === "report" ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
                data-testid="tab-report"
              >
                <BarChart3 className="h-4 w-4" />
                Reportistica
              </button>
            </div>

            {view === "schede" && (
              <section className="space-y-2" aria-label="Membership delle schede clienti">
                <div role="tablist" aria-label="Membership Customer Journey" className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-muted/35 p-1 sm:inline-flex sm:w-auto">
                  <button
                    type="button"
                    role="tab"
                    id="cj-membership-active"
                    aria-selected={cjMembership === "active"}
                    aria-controls="cj-membership-panel"
                    tabIndex={cjMembership === "active" ? 0 : -1}
                    onClick={() => setCjMembership("active")}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                        event.preventDefault();
                        setCjMembership("inactive");
                        document.getElementById("cj-membership-inactive")?.focus();
                      }
                    }}
                    data-testid="cj-membership-active"
                    className={`flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition-colors ${cjMembership === "active" ? "bg-indigo-600 text-white shadow-sm" : "text-muted-foreground hover:bg-background hover:text-foreground"}`}
                  >
                    <span>Attivi in CJ</span>
                    <Badge variant="secondary" className={cjMembership === "active" ? "bg-black/15 text-white" : ""}>{membershipActiveCount}</Badge>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="cj-membership-inactive"
                    aria-selected={cjMembership === "inactive"}
                    aria-controls="cj-membership-panel"
                    tabIndex={cjMembership === "inactive" ? 0 : -1}
                    onClick={() => setCjMembership("inactive")}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                        event.preventDefault();
                        setCjMembership("active");
                        document.getElementById("cj-membership-active")?.focus();
                      }
                    }}
                    data-testid="cj-membership-inactive"
                    className={`flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition-colors ${cjMembership === "inactive" ? "bg-amber-600 text-white shadow-sm" : "text-muted-foreground hover:bg-background hover:text-foreground"}`}
                  >
                    <span>Non più qualificati</span>
                    <Badge variant="secondary" className={cjMembership === "inactive" ? "bg-white/20 text-white" : ""}>{membershipInactiveCount}</Badge>
                  </button>
                </div>
                <p className={`text-xs leading-relaxed ${cjMembership === "inactive" ? "text-amber-800 dark:text-amber-200" : "text-muted-foreground"}`}>
                  {cjMembership === "inactive"
                    ? "Qui trovi clienti senza una SIM attiva eleggibile: una perdita DRMS o manuale può farli uscire se non resta un’altra SIM valida. Le SIM annullate nelle vendite sono escluse a monte da entrambe le schede."
                    : "Clienti con almeno una SIM attiva eleggibile per la Customer Journey. Le SIM annullate nelle vendite sono escluse a monte."}
                </p>
              </section>
            )}

            {/* Filtri condivisi tra Schede e Reportistica standard. Le coorti
                hanno filtri locali per non restringere lo storico con il perimetro esterno. */}
            {(view !== "report" || reportTab !== "coorti") && <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-3">
              <div className="relative w-full sm:max-w-xs">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Cerca cliente, CF/P.IVA, telefono…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-9"
                  data-testid="input-search-journey"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant={typeFilter === "tutti" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setTypeFilter("tutti")}
                  data-testid="button-filter-tutti"
                >
                  Tutti
                  <Badge variant="secondary" className="ml-2">{countTutti}</Badge>
                </Button>
                <Button
                  variant={typeFilter === "privato" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setTypeFilter("privato")}
                  data-testid="button-filter-privato"
                >
                  <User className="h-4 w-4 mr-1.5" />
                  Privati
                  <Badge variant="secondary" className="ml-2">{countPrivato}</Badge>
                </Button>
                <Button
                  variant={typeFilter === "azienda" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setTypeFilter("azienda")}
                  data-testid="button-filter-azienda"
                >
                  <Building2 className="h-4 w-4 mr-1.5" />
                  Business
                  <Badge variant="secondary" className="ml-2">{countAzienda}</Badge>
                </Button>
              </div>
              <div className="w-full sm:w-[220px]">
                <MultiSelectFilter
                  values={pdvFilter}
                  onChange={setPdvFilter}
                  options={pdvFilterOptions}
                  allLabel="Tutti i negozi"
                  countLabel={(n) => `${n} negozi`}
                  searchPlaceholder="Cerca negozio..."
                  emptyText="Nessun negozio."
                  testid="select-filter-negozio"
                />
              </div>
              <div className="w-full sm:w-[220px]">
                <MultiSelectFilter
                  values={pdvOrigineFilter}
                  onChange={setPdvOrigineFilter}
                  options={pdvOrigineFilterOptions}
                  allLabel="Tutte le origini"
                  countLabel={(n) => `${n} origini`}
                  searchPlaceholder="Cerca PDV origine..."
                  emptyText="Nessun PDV origine."
                  testid="select-filter-pdv-origine"
                />
              </div>
              <div className="w-full sm:w-[220px]">
                <MultiSelectFilter
                  values={pdvDestinazioneFilter}
                  onChange={setPdvDestinazioneFilter}
                  options={pdvDestinazioneFilterOptions}
                  allLabel="Tutte le destinazioni"
                  countLabel={(n) => `${n} destinazioni`}
                  searchPlaceholder="Cerca PDV destinazione effettiva..."
                  emptyText="Nessun PDV destinazione effettiva."
                  testid="select-filter-pdv-destinazione"
                />
              </div>
              <div className="w-full sm:max-w-[220px]">
                <Input
                  aria-label="Filtra per ragione sociale"
                  placeholder="Ragione sociale..."
                  value={ragioneSocialeFilter}
                  onChange={(e) => setRagioneSocialeFilter(e.target.value)}
                  data-testid="input-filter-ragione-sociale"
                />
              </div>
              <Select value={addettoFilter} onValueChange={setAddettoFilter}>
                <SelectTrigger className="w-full sm:w-[180px] h-9" data-testid="select-filter-operatore">
                  <Users className="h-4 w-4 mr-1.5 text-muted-foreground shrink-0" />
                  <SelectValue placeholder="Operatore" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="tutti" data-testid="option-operatore-tutti">Tutti gli operatori</SelectItem>
                  {addettoOptions.map((a) => (
                    <SelectItem key={a} value={a} data-testid={`option-operatore-${a}`}>{a}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={stateFilter} onValueChange={setStateFilter}>
                <SelectTrigger className="w-full sm:w-[170px] h-9" data-testid="select-filter-stato">
                  <SelectValue placeholder="Stato" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="tutti" data-testid="option-stato-tutti">Tutti gli stati</SelectItem>
                  {stateOptions.map((st) => (
                    <SelectItem key={st} value={st} data-testid={`option-stato-${st}`}>
                      {CJ_ITEM_STATE_LABELS[st]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {hasActiveFilters && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={resetFilters}
                  data-testid="button-reset-filters"
                >
                  Azzera filtri
                </Button>
              )}
            </div>}

            {/* Filtro schede per data di inserimento SIM (coorte per data di
                inserimento SIM). Condivide lo stato date con l'Analisi gettoni. */}
            {view === "schede" && (
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground flex items-center gap-1">
                    <Calendar className="h-3.5 w-3.5" /> Inserimento SIM dal
                  </Label>
                  <Input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                    className="w-[170px]"
                    data-testid="input-schede-date-from"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">al</Label>
                  <Input
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                    className="w-[170px]"
                    data-testid="input-schede-date-to"
                  />
                </div>
                {(dateFrom || dateTo) && (
                  <div className="space-y-1 flex flex-col justify-end">
                    <Label className="text-xs text-muted-foreground">&nbsp;</Label>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => { setDateFrom(""); setDateTo(""); }}
                      data-testid="button-schede-reset-date"
                    >
                      Azzera date
                    </Button>
                  </div>
                )}
              </div>
            )}

            {view === "schede" && (
              <ProductFilters
                rows={reportRows}
                filters={productFilters}
                onChange={setProductFilters}
                loading={reportQuery.isLoading}
                error={reportQuery.isError}
              />
            )}

            {/* Filtro per driver acquistati: ogni pista cicla
                tutti → con (già acquistata) → senza (non acquistata). */}
            {view === "schede" && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5" data-testid="filter-drivers">
                <span className="text-sm font-semibold text-foreground flex items-center gap-1.5 mr-2">
                  <Filter className="h-4 w-4" /> Prodotti acquistati
                </span>
                {CJ_NON_MOBILE_DRIVERS.map((d) => {
                  const mode: CjDriverFilterMode = driverFilter[d] ?? "any";
                  const Icon = CJ_DRIVER_ICONS[d];
                  const cls = mode === "con"
                    ? "border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shadow-sm"
                    : mode === "senza"
                      ? "border-rose-500 bg-rose-500/15 text-rose-700 dark:text-rose-300 line-through decoration-rose-500/70 shadow-sm"
                      : "border-border bg-background text-foreground/80 hover:border-foreground/40 hover:text-foreground";
                  const title = mode === "con"
                    ? `${CJ_DRIVER_LABELS[d]}: solo chi l'ha già acquistato (clic: solo chi NON l'ha acquistato)`
                    : mode === "senza"
                      ? `${CJ_DRIVER_LABELS[d]}: solo chi NON l'ha acquistato (clic: tutti)`
                      : `${CJ_DRIVER_LABELS[d]}: tutti (clic: solo chi l'ha già acquistato)`;
                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => cycleDriverFilter(d)}
                      title={title}
                      aria-label={`${CJ_DRIVER_LABELS[d]}: ${mode === "con" ? "solo acquistato" : mode === "senza" ? "solo non acquistato" : "tutti"}`}
                      aria-pressed={mode !== "any"}
                      data-mode={mode}
                      data-testid={`button-driver-filter-${d}`}
                      className={`inline-flex items-center gap-1.5 rounded-full border-2 px-3.5 py-1.5 text-sm font-medium transition-colors ${cls}`}
                    >
                      <Icon className="h-4 w-4" />
                      {CJ_DRIVER_LABELS[d]}
                      {mode === "con" && <Check className="h-4 w-4" strokeWidth={3} />}
                      {mode === "senza" && <X className="h-4 w-4" strokeWidth={3} />}
                    </button>
                  );
                })}
                {isCjDriverFilterActive(driverFilter) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setDriverFilter(EMPTY_DRIVER_FILTER)}
                    data-testid="button-driver-filter-reset"
                    className="ml-auto"
                  >
                    Tutti i prodotti
                  </Button>
                )}
              </div>
            )}

            {/* Controlli specifici della vista Schede: ordinamento + export */}
            {view === "schede" && (
              <div className="flex items-center gap-1.5 sm:justify-end">
                <Select value={sortKey} onValueChange={(v) => setSortKey(v as SortKey)}>
                  <SelectTrigger className="w-[170px] h-9" data-testid="select-sort-key">
                    <ArrowUpDown className="h-4 w-4 mr-1.5 text-muted-foreground" />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(SORT_LABELS) as SortKey[]).map((k) => (
                      <SelectItem key={k} value={k} data-testid={`option-sort-${k}`}>
                        {SORT_LABELS[k]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-9 w-9 shrink-0"
                  onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
                  title={sortDir === "asc" ? "Crescente" : "Decrescente"}
                  aria-label={sortDir === "asc" ? "Ordine crescente" : "Ordine decrescente"}
                  data-testid="button-sort-dir"
                >
                  {sortDir === "asc" ? (
                    <ArrowUp className="h-4 w-4" />
                  ) : (
                    <ArrowDown className="h-4 w-4" />
                  )}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleExportListPdf}
                  disabled={listPdfPending || sorted.length === 0}
                  data-testid="button-export-list-pdf"
                >
                  {listPdfPending ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <FileText className="h-4 w-4 mr-2" />
                  )}
                  PDF
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleExportListExcel}
                  disabled={sorted.length === 0}
                  data-testid="button-export-list-excel"
                >
                  <FileSpreadsheet className="h-4 w-4 mr-2" />
                  Excel
                </Button>
              </div>
            )}

            <div
              role={view === "schede" ? "tabpanel" : undefined}
              id={view === "schede" ? "cj-membership-panel" : undefined}
              aria-labelledby={view === "schede" ? (cjMembership === "active" ? "cj-membership-active" : "cj-membership-inactive") : undefined}
              data-testid={view === "schede" ? "cj-membership-panel" : undefined}
            >
            {view === "report" ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant={reportTab === "analisi" ? "default" : "outline"}
                    size="sm"
                    onClick={() => setReportTab("analisi")}
                    data-testid="button-report-tab-analisi"
                  >
                    <TrendingUp className="h-4 w-4 mr-2" />
                    Analisi gettoni
                  </Button>
                  <Button
                    variant={reportTab === "dettaglio" ? "default" : "outline"}
                    size="sm"
                    onClick={() => setReportTab("dettaglio")}
                    data-testid="button-report-tab-dettaglio"
                  >
                    <BarChart3 className="h-4 w-4 mr-2" />
                    Dettaglio
                  </Button>
                  <Button
                    variant={reportTab === "coorti" ? "default" : "outline"}
                    size="sm"
                    onClick={() => setReportTab("coorti")}
                    data-testid="report-tab-coorti"
                  >
                    <Calendar className="h-4 w-4 mr-2" />
                    Evoluzione clienti
                  </Button>
                </div>
                {reportTab === "analisi" ? (
                  <AnalisiView
                    diagnosticRows={reportRows}
                    diagnosticSelected={gettoneJourneys}
                    diagnosticFilters={activeFilters}
                    isLoading={reportQuery.isLoading}
                    totals={gettoneTot}
                    groups={gettoneGroups}
                    pdvGroups={gettoneGroupsByPdv}
                    addettoGroups={gettoneGroupsByAddetto}
                    pdvAddettiGroups={gettoneAddettiByPdvMap}
                    detail={gettoneDetail}
                    pdvDetail={gettoneDetailByPdvMap}
                    addettoDetail={gettoneDetailByAddettoMap}
                    dim={gettoneDim}
                    onDimChange={setGettoneDim}
                    pdvAttribution={pdvAttribution}
                    onPdvAttributionChange={setPdvAttribution}
                    dateFrom={dateFrom}
                    dateTo={dateTo}
                    onDateFromChange={setDateFrom}
                    onDateToChange={setDateTo}
                    saturation={saturation}
                    onSaturationChange={setSaturation}
                    extraProdotti={extraProdotti}
                    onExtraProdottiChange={setExtraProdotti}
                    onOpenJourney={setSelectedId}
                  />
                ) : reportTab === "dettaglio" ? (
                  <ReportView
                    isLoading={reportQuery.isLoading}
                    groups={reportGroups}
                    totals={reportTotalsView}
                    dim={reportDim}
                    onDimChange={setReportDim}
                    pdvAttribution={pdvAttribution}
                    onPdvAttributionChange={setPdvAttribution}
                    dimLabel={REPORT_DIM_LABEL}
                  />
                ) : (
                  <CohortReport
                    triggerDate={configQuery.data?.triggerDate}
                    onOpenJourney={setSelectedId}
                  />
                )}
              </div>
            ) : journeysQuery.isLoading ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            ) : sorted.length === 0 ? (
              <Card>
                <CardContent className="py-12 text-center text-muted-foreground">
                  {cjMembership === "inactive" ? <AlertTriangle className="mx-auto mb-3 h-9 w-9 text-amber-600/70" /> : <RouteIcon className="h-10 w-10 mx-auto mb-3 opacity-40" />}
                  <p className="font-medium">{cjMembership === "inactive" ? "Nessun cliente non più qualificato" : "Nessun cliente attivo in CJ"}</p>
                  <p className="mx-auto mt-1 max-w-xl text-sm">
                    {hasActiveFilters
                      ? "Nessun cliente di questa scheda corrisponde ai filtri selezionati. Prova ad ampliare il perimetro o azzerare i filtri."
                      : cjMembership === "inactive"
                        ? "Tutti i clienti visibili hanno almeno una SIM attiva eleggibile."
                        : `Le journey si aprono dalle nuove attivazioni mobile${triggerDateLabel ? ` dal ${triggerDateLabel}` : ""}.`}
                    {cjMembership === "active" && !hasActiveFilters && isAdmin && " Usa “Rigenera da BiSuite” per elaborare le vendite."}
                  </p>
                </CardContent>
              </Card>
            ) : (
              <>
                <div
                  className="flex flex-wrap items-center gap-x-4 gap-y-1.5 mb-3 text-xs text-muted-foreground"
                  data-testid="legend-driver-phase"
                >
                  <span className="font-medium text-foreground">Legenda driver:</span>
                  <span className="flex items-center gap-1.5">
                    <span className={`inline-block h-2.5 w-2.5 rounded-full ${CJ_PHASE_DOT_CLASS.periodo}`} />
                    {CJ_PHASE_LABEL.periodo}
                  </span>
                  {!isAdmin && (
                    <span className="flex items-center gap-1.5">
                      <span className={`inline-block h-2.5 w-2.5 rounded-full ${CJ_PHASE_DOT_CLASS.altrui}`} />
                      {CJ_PHASE_LABEL.altrui}
                    </span>
                  )}
                  <span className="flex items-center gap-1.5">
                    <span className={`inline-block h-2.5 w-2.5 rounded-full ${CJ_PHASE_DOT_CLASS.precedente}`} />
                    {CJ_PHASE_LABEL.precedente}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-full border border-dashed border-muted-foreground/50" />
                    Attivabile
                  </span>
                </div>
                <VirtualJourneyGrid journeys={sorted} onSelect={setSelectedId} />
              </>
            )}
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <Button
                variant="ghost"
                onClick={() => setSelectedId(null)}
                className="-ml-2"
                data-testid="button-back"
              >
                <ArrowLeft className="h-4 w-4 mr-2" />
                Tutte le journey
              </Button>
              <div className="flex items-center gap-1.5">
                {selectedIndex >= 0 && (
                  <span
                    className="text-xs text-muted-foreground tabular-nums"
                    data-testid="text-journey-position"
                  >
                    {selectedIndex + 1} / {sorted.length}
                  </span>
                )}
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => goToOffset(-1)}
                  disabled={selectedIndex <= 0}
                  title="Scheda precedente (←)"
                  data-testid="button-journey-prev"
                >
                  <ArrowLeft className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => goToOffset(1)}
                  disabled={selectedIndex < 0 || selectedIndex >= sorted.length - 1}
                  title="Scheda successiva (→)"
                  data-testid="button-journey-next"
                >
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </div>

            {detailQuery.isLoading || !detailQuery.data ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            ) : (
              <JourneyDetailView
                detail={detailQuery.data}
                onSetState={handleSetState}
                onSetEconomicState={handleSetEconomicState}
                onSetGettone={handleSetGettone}
                onSaveDetails={handleSaveDetails}
                onSaveRagioneSociale={handleSaveRagioneSociale}
                statePending={stateMutation.isPending || economicStateMutation.isPending}
                gettonePending={gettoneMutation.isPending}
                detailsPending={detailsMutation.isPending}
                ragioneSocialePending={ragioneSocialeMutation.isPending}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}

// Riga singola della tabella Dettaglio, estratta per essere riusata sia nel
// rendering normale sia in quello virtualizzato.
function ReportRow({ g }: { g: CjReportGroup }) {
  return (
    <TableRow data-testid={`row-report-${g.key}`}>
      <TableCell className="font-medium" data-testid={`text-report-label-${g.key}`}>
        {g.label}
      </TableCell>
      <TableCell className="text-right tabular-nums" data-testid={`text-report-clienti-${g.key}`}>
        {g.clienti}
      </TableCell>
      <TableCell className="text-right tabular-nums" data-testid={`text-report-contratti-${g.key}`}>
        {g.contratti}
      </TableCell>
      <TableCell className="text-right tabular-nums text-emerald-600 dark:text-emerald-400" data-testid={`text-report-attivati-${g.key}`}>
        {g.attivati}
      </TableCell>
    </TableRow>
  );
}

// Oltre questa soglia (tipicamente la dimensione "Cliente", una riga per
// journey) la tabella Dettaglio viene virtualizzata. Sotto soglia si renderizza
// normalmente, così le viste piccole (negozio/addetto) restano identiche.
const REPORT_VIRTUALIZE_THRESHOLD = 150;
const REPORT_ROW_HEIGHT = 49;

// Corpo tabella Dettaglio virtualizzato sullo scroll della finestra: solo le
// righe visibili (+ overscan) sono montate; due righe spacer in alto e in basso
// preservano l'altezza/scrollbar. Le righe sono a riga singola, quindi basta
// un'altezza stimata fissa (niente measureElement).
function VirtualReportRows({ groups }: { groups: CjReportGroup[] }) {
  const sentinelRef = useRef<HTMLTableRowElement>(null);
  const scrollMargin = useDocumentOffset(sentinelRef);
  const virtualizer = useWindowVirtualizer({
    count: groups.length,
    estimateSize: () => REPORT_ROW_HEIGHT,
    overscan: 10,
    scrollMargin,
  });
  const items = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();
  const paddingTop = items.length ? items[0].start - scrollMargin : 0;
  const paddingBottom = items.length
    ? totalSize - items[items.length - 1].end + scrollMargin
    : 0;
  return (
    <>
      {/* sentinella a altezza 0 in cima: misura il top reale del corpo tabella */}
      <tr ref={sentinelRef} aria-hidden style={{ height: 0 }}>
        <td style={{ padding: 0, border: 0 }} colSpan={4} />
      </tr>
      {paddingTop > 0 && (
        <tr aria-hidden>
          <td style={{ height: paddingTop, padding: 0, border: 0 }} colSpan={4} />
        </tr>
      )}
      {items.map((vi) => (
        <ReportRow key={groups[vi.index].key} g={groups[vi.index]} />
      ))}
      {paddingBottom > 0 && (
        <tr aria-hidden>
          <td style={{ height: paddingBottom, padding: 0, border: 0 }} colSpan={4} />
        </tr>
      )}
    </>
  );
}

// === Vista Reportistica (Task #187) ===
// Tabella aggregata delle journey lungo una dimensione selezionabile
// (negozio / addetto / cliente). I dati sono già filtrati e isolati per
// operatore lato server; qui si fa solo il rendering.
function ReportViewImpl({
  isLoading,
  groups,
  totals,
  dim,
  onDimChange,
  pdvAttribution,
  onPdvAttributionChange,
  dimLabel,
}: {
  isLoading: boolean;
  groups: CjReportGroup[];
  totals: { clienti: number; contratti: number; attivati: number };
  dim: ReportDim;
  onDimChange: (d: ReportDim) => void;
  pdvAttribution: "origine" | "destinazione";
  onPdvAttributionChange: (v: "origine" | "destinazione") => void;
  dimLabel: Record<ReportDim, string>;
}) {
  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const dims: ReportDim[] = ["negozio", "addetto", "cliente"];

  return (
    <div className="space-y-4">
      {/* Card di riepilogo totali */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Card data-testid="card-report-total-clienti">
          <CardContent className="py-4">
            <p className="text-xs text-muted-foreground">Clienti</p>
            <p className="text-2xl font-bold tabular-nums" data-testid="text-report-total-clienti">
              {totals.clienti}
            </p>
          </CardContent>
        </Card>
        <Card data-testid="card-report-total-contratti">
          <CardContent className="py-4">
            <p className="text-xs text-muted-foreground">Contratti</p>
            <p className="text-2xl font-bold tabular-nums" data-testid="text-report-total-contratti">
              {totals.contratti}
            </p>
          </CardContent>
        </Card>
        <Card data-testid="card-report-total-attivati">
          <CardContent className="py-4">
            <p className="text-xs text-muted-foreground">Contratti attivi</p>
            <p className="text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400" data-testid="text-report-total-attivati">
              {totals.attivati}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Selettore dimensione di aggregazione */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm text-muted-foreground mr-1">Raggruppa per:</span>
        {dims.map((d) => (
          <Button
            key={d}
            variant={dim === d ? "default" : "outline"}
            size="sm"
            onClick={() => onDimChange(d)}
            data-testid={`button-report-dim-${d}`}
          >
            {dimLabel[d]}
          </Button>
        ))}
        {dim === "negozio" && (
          <div className="ml-2 flex items-center gap-1.5" data-testid="report-pdv-attribution">
            <span className="text-sm text-muted-foreground">Attribuisci a:</span>
            {(["origine", "destinazione"] as const).map((value) => (
              <Button
                key={value}
                variant={pdvAttribution === value ? "default" : "outline"}
                size="sm"
                onClick={() => onPdvAttributionChange(value)}
                data-testid={`button-report-attribution-${value}`}
              >
                {value === "origine" ? "Origine" : "Destinazione"}
              </Button>
            ))}
          </div>
        )}
      </div>

      {/* Tabella aggregata */}
      <Card>
        <CardContent className="p-0">
          {groups.length === 0 ? (
            <div className="py-12 text-center text-muted-foreground">
              <BarChart3 className="h-10 w-10 mx-auto mb-3 opacity-40" />
              <p className="font-medium">Nessun dato da mostrare</p>
              <p className="text-sm mt-1">Modifica i filtri o rigenera le journey da BiSuite.</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{dim === "negozio"
                    ? `PDV ${pdvAttribution === "origine" ? "origine" : "destinazione"}`
                    : dimLabel[dim]}</TableHead>
                  <TableHead className="text-right">Clienti</TableHead>
                  <TableHead className="text-right">Contratti</TableHead>
                  <TableHead className="text-right">Attivi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {groups.length > REPORT_VIRTUALIZE_THRESHOLD ? (
                  <VirtualReportRows groups={groups} />
                ) : (
                  groups.map((g) => <ReportRow key={g.key} g={g} />)
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// === Analisi gettoni e fatturato cross-sell (Task #192) ===
// Prima sotto-vista della Reportistica: cruscotto gettoni guidato dal filtro
// per data di attivazione SIM (coorte). La logica pura vive in
// `@shared/customerJourney` ed è coperta da test (`cj-report-tests`).
function AnalisiViewImpl({
  isLoading,
  totals,
  groups,
  pdvGroups,
  addettoGroups,
  pdvAddettiGroups,
  detail,
  pdvDetail,
  addettoDetail,
  dim,
  onDimChange,
  pdvAttribution,
  onPdvAttributionChange,
  dateFrom,
  dateTo,
  onDateFromChange,
  onDateToChange,
  saturation,
  onSaturationChange,
  extraProdotti,
  onExtraProdottiChange,
  onOpenJourney,
  diagnosticRows,
  diagnosticSelected,
  diagnosticFilters,
}: {
  isLoading: boolean;
  totals: CjGettoneTotals;
  groups: CjGettoneGroup[];
  pdvGroups: CjGettoneGroup[];
  addettoGroups: CjGettoneGroup[];
  pdvAddettiGroups: Map<string, CjGettoneGroup[]>;
  detail: Map<string, CjGettoneDetailRow[]>;
  pdvDetail: Map<string, CjGettoneDetailRow[]>;
  addettoDetail: Map<string, CjGettoneDetailRow[]>;
  dim: GettoneDim;
  onDimChange: (d: GettoneDim) => void;
  pdvAttribution: "origine" | "destinazione";
  onPdvAttributionChange: (v: "origine" | "destinazione") => void;
  dateFrom: string;
  dateTo: string;
  onDateFromChange: (v: string) => void;
  onDateToChange: (v: string) => void;
  saturation: number;
  onSaturationChange: (v: number) => void;
  extraProdotti: number;
  onExtraProdottiChange: (v: number) => void;
  onOpenJourney: (journeyId: string) => void;
  diagnosticRows: CjReportRow[];
  diagnosticSelected: CjGettoneJourney[];
  diagnosticFilters: CjListFilters;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [detailMode, setDetailMode] = useState<"stimato" | "maturato" | null>(null);
  const [detailPage, setDetailPage] = useState(0);
  const [sortKey, setSortKey] = useState<CjGettoneSortKey>("fatturato");
  const [sortDir, setSortDir] = useState<CjGettoneSortDir>("desc");
  const sortedGroups = useMemo(
    () => sortGettoneGroups(groups, sortKey, sortDir),
    [groups, sortKey, sortDir],
  );
  const auditCustomers = useMemo(
    () => detailMode ? buildGettoneAuditDetails(diagnosticRows, diagnosticSelected, pdvAttribution) : [],
    [detailMode, diagnosticRows, diagnosticSelected, pdvAttribution],
  );
  const baseTierDistribution = useMemo(
    () => getCjBaseTierDistribution(diagnosticSelected),
    [diagnosticSelected],
  );
  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const dims: GettoneDim[] = ["negozio", "addetto", "saturazione"];
  const dimLabel: Record<GettoneDim, string> = {
    negozio: "Negozio",
    addetto: "Addetto",
    saturazione: "Saturazione",
  };
  const toggleSort = (col: CjGettoneSortKey) => {
    if (sortKey === col) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(col);
      setSortDir(col === "label" ? "asc" : "desc");
    }
  };
  const renderSortIcon = (col: CjGettoneSortKey) => {
    if (sortKey !== col) return <ArrowUpDown className="h-3.5 w-3.5 opacity-40 shrink-0" />;
    return sortDir === "asc"
      ? <ArrowUp className="h-3.5 w-3.5 shrink-0" />
      : <ArrowDown className="h-3.5 w-3.5 shrink-0" />;
  };
  const satOptions = [25, 50, 75, 100];
  const prodOptions = Array.from({ length: CJ_MAX_PISTE }, (_, i) => i + 1);
  const { conPct, senzaPct } = crossSellPercentuali(totals.clienti, totals.conProdotti);
  const gettoneScenarioLabel = saturation === 100 && extraProdotti === CJ_MAX_PISTE
    ? `Scenario: potenziale pieno residuo (fino a ${CJ_MAX_PISTE} piste)`
    : `Scenario: ${saturation}% clienti +${extraProdotti} ${extraProdotti === 1 ? "prodotto" : "prodotti"}`;
  const gettoneFilterLabel = cjAppliedFilterMetadata(
    { ...diagnosticFilters, ...EMPTY_CJ_PRODUCT_FILTERS },
    dateFrom,
    dateTo,
  ).map(({ label, value }) => `${label}: ${value}`).join(" · ") || undefined;
  const currentEntityLabel = dim === "negozio"
    ? `PDV ${pdvAttribution === "origine" ? "origine" : "destinazione"}`
    : dimLabel[dim];

  return (
    <div className="space-y-4">
      {/* Filtro per data attivazione SIM + saturazione attesa */}
      <Card>
        <CardContent className="py-4 flex flex-wrap items-end gap-4">
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground flex items-center gap-1">
              <Calendar className="h-3.5 w-3.5" /> Inserimento SIM dal
            </Label>
            <Input
              type="date"
              value={dateFrom}
              onChange={(e) => onDateFromChange(e.target.value)}
              className="w-[170px]"
              data-testid="input-gettone-date-from"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">al</Label>
            <Input
              type="date"
              value={dateTo}
              onChange={(e) => onDateToChange(e.target.value)}
              className="w-[170px]"
              data-testid="input-gettone-date-to"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Saturazione attesa</Label>
            <Select
              value={String(saturation)}
              onValueChange={(v) => onSaturationChange(Number(v))}
            >
              <SelectTrigger className="w-[130px]" data-testid="select-gettone-saturation">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {satOptions.map((s) => (
                  <SelectItem key={s} value={String(s)}>{s}%</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Prodotti in più / cliente</Label>
            <Select
              value={String(extraProdotti)}
              onValueChange={(v) => onExtraProdottiChange(Number(v))}
            >
              <SelectTrigger className="w-[130px]" data-testid="select-gettone-prodotti">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {prodOptions.map((p) => (
                  <SelectItem key={p} value={String(p)} data-testid={`option-gettone-prodotti-${p}`}>+{p}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {(saturation !== 100 || extraProdotti !== CJ_MAX_PISTE) && (
            <div className="space-y-1 flex flex-col justify-end">
              <Label className="text-xs text-muted-foreground">&nbsp;</Label>
              <Button
                variant="outline"
                size="sm"
                onClick={() => { onSaturationChange(100); onExtraProdottiChange(CJ_MAX_PISTE); }}
                data-testid="button-gettone-reset-scenario"
              >
                Azzera scenario
              </Button>
            </div>
          )}
          <p className="text-xs text-muted-foreground basis-full" data-testid="text-gettone-scenario">
            {saturation === 100 && extraProdotti === CJ_MAX_PISTE
              ? `Scenario base: potenziale pieno residuo (tutti i clienti fino a ${CJ_MAX_PISTE} piste).`
              : `Scenario: il ${saturation}% dei clienti attiva +${extraProdotti} ${extraProdotti === 1 ? "prodotto" : "prodotti"} (fino a ${CJ_MAX_PISTE} piste).`}
            {" "}Il potenziale stimato si aggiorna di conseguenza.
          </p>
          {(dateFrom || dateTo) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => { onDateFromChange(""); onDateToChange(""); }}
              data-testid="button-gettone-reset-date"
            >
              Azzera date
            </Button>
          )}
        </CardContent>
      </Card>

      <SimDiagnostics rows={diagnosticRows} selected={diagnosticSelected} filters={diagnosticFilters}
        from={dateFrom} to={dateTo} onOpenJourney={onOpenJourney} />
      {/* KPI cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
        <Card data-testid="card-gettone-sim">
          <CardContent className="py-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <RouteIcon className="h-3.5 w-3.5" /> SIM valide cumulative
            </p>
            <p className="text-2xl font-bold tabular-nums" data-testid="text-gettone-sim">
              {totals.simAttivate}
            </p>
            <p className="text-xs text-muted-foreground">T0–T5, incluse le SIM successive</p>
          </CardContent>
        </Card>
        <Card data-testid="card-gettone-clienti" title="Un ramo iniziale per cliente con SIM attiva, più un ramo per ogni coppia aggiuntiva SIM–smartphone valida. Le SIM aggiuntive da sole non aprono un ramo premio.">
          <CardContent className="py-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <Coins className="h-3.5 w-3.5" /> Rami SIM aperti
            </p>
            <p className="text-2xl font-bold tabular-nums" data-testid="text-gettone-rami-sim">
              {totals.ramiSimAperti}
            </p>
            <p className="text-xs text-muted-foreground" data-testid="text-gettone-rami-breakdown">
              {totals.clienti} iniziali + {totals.extraCoppie} extra premio
            </p>
            <p className="text-xs text-muted-foreground">
              Clienti unici con SIM attiva: <span data-testid="text-gettone-clienti">{totals.clienti}</span>
            </p>
          </CardContent>
        </Card>
        <Card data-testid="card-gettone-crosssell">
          <CardContent className="py-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <TrendingUp className="h-3.5 w-3.5" /> Clienti +prodotti
            </p>
            <p className="text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400" data-testid="text-gettone-conpct">
              {fmtPct(conPct)}
            </p>
            <p className="text-xs text-muted-foreground" data-testid="text-gettone-senzapct">
              senza +prodotti {fmtPct(senzaPct)}
            </p>
          </CardContent>
        </Card>
        <Card data-testid="card-gettone-fatturato">
          <CardContent className="py-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <Wallet className="h-3.5 w-3.5" /> Gettone stimato
            </p>
            <p className="text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400" data-testid="text-gettone-fatturato">
              {fmtEuro(totals.fatturato)}
            </p>
            <p className="text-xs text-muted-foreground" data-testid="text-gettone-breakdown">
              Base {fmtEuro(totals.gettoneBase)} · extra {fmtEuro(totals.extraStimato)} ({totals.extraCoppie} coppie)
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              Smartphone solo se abbinati per ICCID alla SIM iniziale o a una nuova SIM extra valida.
            </p>
            <Button className="mt-2 w-full sm:w-auto" size="sm" variant="outline"
              data-testid="button-gettone-open-estimated-detail"
              onClick={() => { setDetailPage(0); setDetailMode("stimato"); }}>
              <Eye className="h-4 w-4 mr-2" /> Apri dettaglio stimato
            </Button>
          </CardContent>
        </Card>
        <Card data-testid="card-gettone-fatturato-maturato" title="Gettone calcolato con esiti positivi DRMS/manuali e smartphone presunti; non prova di pagamento">
          <CardContent className="py-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <BadgeCheck className="h-3.5 w-3.5" /> Gettone incl. presunti
            </p>
            <p className="text-xs text-muted-foreground">
              Extra: esiti espliciti {fmtEuro(totals.extraEsplicito)} · presunti {fmtEuro(totals.extraPresunto)}
              {" "}· gettone confermato {fmtEuro(totals.extraConfermato)}
            </p>
            <p className="text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400" data-testid="text-gettone-fatturato-maturato">
              {fmtEuro(totals.fatturatoMaturato)}
            </p>
            <p className="text-xs text-muted-foreground" data-testid="text-gettone-fatturato-maturato-pct">
              {totals.fatturato > 0
                ? `${fmtPct((totals.fatturatoMaturato / totals.fatturato) * 100)} dello stimato · esiti positivi DRMS/manuali + smartphone presunti`
                : "Esiti positivi DRMS/manuali + smartphone presunti"}
            </p>
            <Button className="mt-2 w-full sm:w-auto" size="sm" variant="outline"
              data-testid="button-gettone-open-matured-detail"
              onClick={() => { setDetailPage(0); setDetailMode("maturato"); }}>
              <Eye className="h-4 w-4 mr-2" /> Apri dettaglio maturato
            </Button>
          </CardContent>
        </Card>
        <Card data-testid="card-gettone-potenziale">
          <CardContent className="py-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <TrendingUp className="h-3.5 w-3.5" /> Potenziale non espresso
            </p>
            <p className="text-2xl font-bold tabular-nums text-amber-600 dark:text-amber-400" data-testid="text-gettone-potenziale">
              {fmtEuro(totals.potenziale)}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Selettore dimensione di aggregazione */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm text-muted-foreground mr-1">Raggruppa per:</span>
        {dims.map((d) => (
          <Button
            key={d}
            variant={dim === d ? "default" : "outline"}
            size="sm"
            onClick={() => onDimChange(d)}
            data-testid={`button-gettone-dim-${d}`}
          >
            {dimLabel[d]}
          </Button>
        ))}
        {dim === "negozio" && (
          <div className="ml-2 flex items-center gap-1.5" data-testid="gettone-pdv-attribution">
            <span className="text-sm text-muted-foreground">Attribuisci a:</span>
            {(["origine", "destinazione"] as const).map((value) => (
              <Button
                key={value}
                variant={pdvAttribution === value ? "default" : "outline"}
                size="sm"
                onClick={() => onPdvAttributionChange(value)}
                data-testid={`button-gettone-attribution-${value}`}
              >
                {value === "origine" ? "Origine" : "Destinazione"}
              </Button>
            ))}
          </div>
        )}
        {dim !== "saturazione" && (
          <div className="ml-auto flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              disabled={sortedGroups.length === 0}
              onClick={() =>
                exportGettoneAnalysisPdf({
                  groups: sortedGroups,
                  totals,
                  entityLabel: currentEntityLabel,
                  scenarioLabel: gettoneScenarioLabel,
                  filterLabel: gettoneFilterLabel,
                })
              }
              data-testid="button-export-gettone-pdf"
            >
              <FileText className="h-4 w-4 mr-1.5" />
              PDF
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={sortedGroups.length === 0}
              onClick={() =>
                exportGettoneAnalysisExcel({
                  groups: sortedGroups,
                  totals,
                  entityLabel: currentEntityLabel,
                  scenarioLabel: gettoneScenarioLabel,
                  filterLabel: gettoneFilterLabel,
                })
              }
              data-testid="button-export-gettone-excel"
            >
              <FileSpreadsheet className="h-4 w-4 mr-1.5" />
              Excel
            </Button>
          </div>
        )}
      </div>

      {/* Tabella aggregata gettoni o vista dedicata Saturazione */}
      {dim === "saturazione" ? (
        <GettoneSaturationView
          pdvGroups={pdvGroups}
          addettoGroups={addettoGroups}
          pdvAddettiGroups={pdvAddettiGroups}
          pdvDetail={pdvDetail}
          addettoDetail={addettoDetail}
          pdvAttribution={pdvAttribution}
          onPdvAttributionChange={onPdvAttributionChange}
          onOpenJourney={onOpenJourney}
          totals={totals}
          scenarioLabel={gettoneScenarioLabel}
          filterLabel={gettoneFilterLabel}
        />
      ) : (
      <Card>
        <CardContent className="p-0">
          {sortedGroups.length === 0 ? (
            <div className="py-12 text-center text-muted-foreground">
              <TrendingUp className="h-10 w-10 mx-auto mb-3 opacity-40" />
              <p className="font-medium">Nessun dato da mostrare</p>
              <p className="text-sm mt-1">Modifica i filtri o l'intervallo di date.</p>
            </div>
          ) : (
            <>
            {dim === "negozio" ? (
              <p className="px-4 pt-3 text-xs text-muted-foreground">
                SIM e clienti seguono il PDV di {pdvAttribution}; la stessa journey può comparire in più negozi.
                Il gettone base resta sul negozio della SIM iniziale, mentre gli extra seguono il negozio della coppia venduta.
              </p>
            ) : (
              <p className="px-4 pt-3 text-xs text-muted-foreground">
                SIM aggiuntive e coppie extra (+20 €) seguono l&apos;addetto che le ha vendute; la stessa journey può comparire sotto più addetti.
                Il gettone base e la saturazione restano sull&apos;addetto della SIM iniziale.
              </p>
            )}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8"></TableHead>
                  <TableHead aria-sort={sortKey === "label" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 font-medium hover:text-foreground"
                      onClick={() => toggleSort("label")}
                      data-testid="button-gettone-sort-label"
                    >
                      {dim === "negozio"
                        ? `PDV ${pdvAttribution === "origine" ? "origine" : "destinazione"}`
                        : dimLabel[dim]}
                      {renderSortIcon("label")}
                    </button>
                  </TableHead>
                  <TableHead className="text-right" aria-sort={sortKey === "simAttivate" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                    <button
                      type="button"
                      className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                      onClick={() => toggleSort("simAttivate")}
                      data-testid="button-gettone-sort-simAttivate"
                    >
                      SIM
                      {renderSortIcon("simAttivate")}
                    </button>
                  </TableHead>
                  <TableHead className="text-right" aria-sort={sortKey === "clienti" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                    <button
                      type="button"
                      className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                      onClick={() => toggleSort("clienti")}
                      data-testid="button-gettone-sort-clienti"
                    >
                      Clienti
                      {renderSortIcon("clienti")}
                    </button>
                  </TableHead>
                  <TableHead className="text-right" aria-sort={sortKey === "conProdotti" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                    <button
                      type="button"
                      className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                      onClick={() => toggleSort("conProdotti")}
                      data-testid="button-gettone-sort-conProdotti"
                    >
                      +prodotti
                      {renderSortIcon("conProdotti")}
                    </button>
                  </TableHead>
                  <TableHead className="text-right" aria-sort={sortKey === "fatturato" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                    <button
                      type="button"
                      className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                      onClick={() => toggleSort("fatturato")}
                      data-testid="button-gettone-sort-fatturato"
                    >
                      Stimato
                      {renderSortIcon("fatturato")}
                    </button>
                  </TableHead>
                  <TableHead className="text-right" aria-sort={sortKey === "fatturatoMaturato" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                    <button
                      type="button"
                      className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                      onClick={() => toggleSort("fatturatoMaturato")}
                      data-testid="button-gettone-sort-fatturatoMaturato"
                    >
                      Incl. presunti
                      {renderSortIcon("fatturatoMaturato")}
                    </button>
                  </TableHead>
                  <TableHead className="text-right" aria-sort={sortKey === "potenziale" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                    <button
                      type="button"
                      className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                      onClick={() => toggleSort("potenziale")}
                      data-testid="button-gettone-sort-potenziale"
                    >
                      Potenziale
                      {renderSortIcon("potenziale")}
                    </button>
                  </TableHead>
                  <TableHead className="text-right" aria-sort={sortKey === "saturazionePotenzialePct" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                    <button
                      type="button"
                      className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                      onClick={() => toggleSort("saturazionePotenzialePct")}
                      data-testid="button-gettone-sort-saturazionePotenzialePct"
                    >
                      Saturazione
                      {renderSortIcon("saturazionePotenzialePct")}
                    </button>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedGroups.map((g) => {
                  const isOpen = expanded === g.key;
                  const rows = detail.get(g.key) ?? [];
                  return (
                  <Fragment key={g.key}>
                    <TableRow
                      className="cursor-pointer"
                      onClick={() => setExpanded(isOpen ? null : g.key)}
                      data-testid={`row-gettone-${g.key}`}
                    >
                      <TableCell className="pr-0 text-muted-foreground">
                        {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </TableCell>
                      <TableCell className="font-medium" data-testid={`text-gettone-label-${g.key}`}>
                        {g.label}
                      </TableCell>
                      <TableCell className="text-right tabular-nums" data-testid={`text-gettone-sim-${g.key}`}>
                        {g.simAttivate}
                      </TableCell>
                      <TableCell className="text-right tabular-nums" data-testid={`text-gettone-clienti-${g.key}`}>
                        {g.clienti}
                      </TableCell>
                      <TableCell className="text-right tabular-nums" data-testid={`text-gettone-conprodotti-${g.key}`}>
                        {g.conProdotti}
                      </TableCell>
                      <TableCell className="text-right tabular-nums font-semibold text-emerald-600 dark:text-emerald-400" data-testid={`text-gettone-fatturato-${g.key}`}>
                        {fmtEuro(g.fatturato)}
                        <div className="text-[10px] font-normal text-muted-foreground">
                          Base {fmtEuro(g.gettoneBase)} · extra {fmtEuro(g.extraStimato)} ({g.extraCoppie})
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums" data-testid={`text-gettone-maturato-${g.key}`}>
                        {fmtEuro(g.fatturatoMaturato)}
                        <div className="text-[10px] text-muted-foreground">
                          Extra: espliciti {fmtEuro(g.extraEsplicito)} · presunti {fmtEuro(g.extraPresunto)}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-amber-600 dark:text-amber-400" data-testid={`text-gettone-potenziale-${g.key}`}>
                        {fmtEuro(g.potenziale)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums" data-testid={`text-gettone-saturazione-${g.key}`}>
                        {g.saturazionePotenzialePct == null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <>
                            <span className="font-semibold">{fmtPct(g.saturazionePotenzialePct)}</span>
                            <div className="text-[10px] font-normal text-muted-foreground">
                              {g.gettoneBase === 0 ? "0 €" : fmtEuro(g.gettoneBase)} / {fmtEuro(g.potenzialeBaseTotale)}
                            </div>
                          </>
                        )}
                      </TableCell>
                    </TableRow>
                    {isOpen && (
                      <TableRow data-testid={`row-gettone-detail-${g.key}`}>
                        <TableCell colSpan={9} className="bg-muted/40 p-0">
                          <div className="px-4 py-3">
                            <p className="text-xs font-medium text-muted-foreground mb-2">
                              {dim === "negozio"
                                ? `${g.clienti} ${g.clienti === 1 ? "cliente" : "clienti"} con SIM attiva venduta qui · ${g.extraCoppie} ${g.extraCoppie === 1 ? "coppia extra" : "coppie extra"} vendute qui`
                                : `${g.clienti} ${g.clienti === 1 ? "cliente attivo" : "clienti attivi"} nella CJ · saturazione cross-sell per SIM`}
                            </p>
                            <Table>
                              <TableHeader>
                                <TableRow>
                                  <TableHead>Cliente</TableHead>
                                  <TableHead className="text-right">SIM attive</TableHead>
                                  <TableHead className="text-right">Piste attive</TableHead>
                                  <TableHead className="text-right">% saturazione</TableHead>
                                  <TableHead className="text-right">Stimato</TableHead>
                                  <TableHead className="text-right">Incl. presunti</TableHead>
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {rows.map((r) => (
                                  <TableRow key={r.journeyId} data-testid={`row-gettone-sim-${r.journeyId}`}>
                                    <TableCell className="font-medium">
                                      <button
                                        type="button"
                                        className="text-left text-primary hover:underline"
                                        onClick={() => onOpenJourney(r.journeyId)}
                                        data-testid={`button-gettone-open-${r.journeyId}`}
                                      >
                                        <span data-testid={`text-gettone-sim-cliente-${r.journeyId}`}>
                                          {r.cliente || "Senza nominativo"}
                                        </span>
                                      </button>
                                    </TableCell>
                                    <TableCell className="text-right tabular-nums">
                                      {r.simAttive}
                                    </TableCell>
                                    <TableCell className="text-right tabular-nums">
                                      {r.pisteAttive}/{CJ_MAX_PISTE}
                                    </TableCell>
                                    <TableCell className="text-right tabular-nums font-semibold" data-testid={`text-gettone-sim-saturazione-${r.journeyId}`}>
                                      {fmtPct(r.saturazionePct)}
                                    </TableCell>
                                    <TableCell className="text-right tabular-nums text-emerald-600 dark:text-emerald-400">
                                      {fmtEuro(r.fatturato)}
                                      <div className="text-[10px] text-muted-foreground">
                                        Base {fmtEuro(r.gettoneBase)} · extra {fmtEuro(r.extraStimato)}
                                      </div>
                                    </TableCell>
                                    <TableCell className="text-right tabular-nums">
                                      {fmtEuro(r.fatturatoMaturato)}
                                    </TableCell>
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table>
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                  );
                })}
              </TableBody>
            </Table>
            </>
          )}
        </CardContent>
      </Card>
      )}

      {/* Legenda scaglioni gettone */}
      <p className="text-xs text-muted-foreground">
        Scaglioni gettone per nº piste cross-sell attive (oltre la SIM):{" "}
        {CJ_GETTONE_TABLE.map((g, i) => i === 0 ? null : `${i}=${g}€`)
          .filter(Boolean)
          .join(" · ")}
        . Saturazione completa = {CJ_MAX_PISTE} piste ({fmtEuro(CJ_GETTONE_TABLE[CJ_MAX_PISTE])}).
      </p>

      <Dialog open={detailMode !== null} onOpenChange={(open) => {
        if (!open) setDetailMode(null);
      }}>
        <ResponsiveDialogContent className="max-w-6xl max-h-[90vh] overflow-y-auto"
          data-testid="dialog-gettone-detail">
          <DialogHeader>
            <DialogTitle>
              Dettaglio gettone {detailMode === "stimato" ? "stimato" : "maturato"}
            </DialogTitle>
            <DialogDescription>
              {auditCustomers.length} clienti della coorte selezionata. Sono inclusi anche gli acquisti successivi nella finestra T0–T5;
              valgono gli stessi filtri e lo stesso perimetro autorizzato delle card. Il calcolo è consultivo e non avvia riconciliazioni.
            </DialogDescription>
          </DialogHeader>
          {!auditCustomers.length ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Nessun cliente nel perimetro selezionato.</p>
          ) : (
            <div className="space-y-4" data-testid="gettone-audit-detail">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <AuditMetric label="Clienti unici" value={diagnosticSelected.length} />
                <AuditMetric label="Rami iniziali" value={diagnosticSelected.length} />
                <AuditMetric label="Rami extra" value={totals.extraCoppie} />
                <AuditMetric label="Rami totali (iniziali + extra)" value={totals.ramiSimAperti} />
                <AuditMetric label="Contratti ammissibili" value={auditCustomers.reduce((n, c) => n + Object.values(c.contractsByTrack).reduce((a, b) => a + (b ?? 0), 0), 0)} />
                <AuditMetric label="Piste attive per cliente" value={auditCustomers.reduce((n, c) => n + c.tracks.length, 0)} />
                <AuditMetric label="Coppie extra valide" value={totals.extraCoppie} />
                <AuditMetric label="Gettone base" value={fmtEuro(totals.gettoneBase)} />
              </div>
              <div className="rounded-md border p-3">
                <p className="mb-2 text-sm font-semibold">Contratti ammissibili per pista</p>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {CJ_NON_MOBILE_DRIVERS.map(driver => (
                    <span key={driver}>
                      {CJ_DRIVER_LABELS[driver]}: {auditCustomers.reduce((n, c) => n + (c.contractsByTrack[driver] ?? 0), 0)} contratti
                      {driver === "energia" && " (luce e gas restano una pista)"}
                    </span>
                  ))}
                </div>
              </div>
              {detailMode === "stimato" ? (
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="rounded-md border p-3">
                    <p className="mb-2 text-sm font-semibold">Scaglioni del gettone base</p>
                    <p className="mb-2 text-xs text-muted-foreground" data-testid="gettone-base-tier-denominator">
                      Clienti dello scaglione / {baseTierDistribution.totalSim} SIM attive in CJ nel perimetro selezionato.
                      {" "}Ogni cliente è contato una volta, anche se ha più SIM.
                    </p>
                    <div className="space-y-1 text-sm">
                      {baseTierDistribution.tiers.map(({ tariffa, piste, clienti, percentualeSim }) => {
                        return <div key={piste} className="flex justify-between gap-3">
                          <span className="min-w-0">
                            {clienti} {clienti === 1 ? "cliente" : "clienti"} · {piste} {piste === 1 ? "pista" : "piste"} × {fmtEuro(tariffa)}
                            <span className="block text-xs text-muted-foreground" data-testid={`gettone-base-tier-percentage-${piste}`}>
                              {fmtPct(percentualeSim)} del totale SIM in CJ
                            </span>
                          </span>
                          <strong className="shrink-0">{fmtEuro(clienti * tariffa)}</strong>
                        </div>;
                      })}
                    </div>
                    <p className="mt-2 flex justify-between border-t pt-2 text-sm font-semibold">
                      Subtotale base <span>{fmtEuro(totals.gettoneBase)}</span>
                    </p>
                  </div>
                  <div className="rounded-md border p-3 text-sm">
                    <p className="font-semibold">Premi extra</p>
                    <p className="mt-2">{totals.extraCoppie} coppie SIM–smartphone × 20 € = <strong>{fmtEuro(totals.extraStimato)}</strong></p>
                    <p className="mt-3 flex justify-between border-t pt-2 font-semibold">
                      Totale stimato <span>{fmtEuro(totals.gettoneBase + totals.extraStimato)}</span>
                    </p>
                  </div>
                </div>
              ) : (
                <div className="rounded-md border p-3">
                  <p className="mb-2 text-sm font-semibold">Maturato: esiti economici e presunti separati</p>
                  <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
                    <AuditMetric label="Clienti con base esplicita" value={diagnosticSelected.filter(j => j.gettoneBaseEsplicito > 0).length} />
                    <AuditMetric label="Base da esiti espliciti" value={fmtEuro(totals.gettoneBaseEsplicito)} />
                    <AuditMetric label="Clienti con componente base presunta" value={diagnosticSelected.filter(j => j.gettoneBasePresunto > 0).length} />
                    <AuditMetric label="Base presunta" value={fmtEuro(totals.gettoneBasePresunto)} />
                    <AuditMetric label="Base maturata" value={fmtEuro(totals.gettoneBaseMaturato)} />
                    <AuditMetric label="Coppie extra esplicite" value={totals.extraEsplicito / 20} />
                    <AuditMetric label="Extra da esiti espliciti" value={fmtEuro(totals.extraEsplicito)} />
                    <AuditMetric label="Coppie extra presunte" value={totals.extraPresunto / 20} />
                    <AuditMetric label="Extra presunti" value={fmtEuro(totals.extraPresunto)} />
                    <AuditMetric label="Extra maturati" value={fmtEuro(totals.extraMaturato)} />
                    <AuditMetric label="Contratti con spunta manuale gettone" value={auditCustomers.reduce((n, c) => n + c.confirmedManualItems, 0)} />
                    <AuditMetric label="Gettone confermato manualmente · base" value={fmtEuro(totals.gettoneBaseConfermato)} />
                    <AuditMetric label="Gettone confermato manualmente · extra" value={fmtEuro(totals.extraConfermato)} />
                    <AuditMetric label="Totale maturato (presunti inclusi)" value={fmtEuro(totals.gettoneBaseMaturato + totals.extraMaturato)} />
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    La conferma manuale del gettone è una spunta distinta dagli esiti DRMS/manuali dei contratti e non prova un pagamento realmente ricevuto.
                  </p>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold">Clienti e contratti · {auditCustomers.length} clienti</p>
                {auditCustomers.length > 50 && <div className="flex items-center gap-2">
                  <Button size="sm" variant="outline" disabled={detailPage === 0}
                    onClick={() => setDetailPage(p => Math.max(0, p - 1))}>Precedente</Button>
                  <span className="text-xs">Pagina {detailPage + 1} di {Math.ceil(auditCustomers.length / 50)}</span>
                  <Button size="sm" variant="outline" disabled={(detailPage + 1) * 50 >= auditCustomers.length}
                    onClick={() => setDetailPage(p => p + 1)}>Successiva</Button>
                </div>}
              </div>
              <div className="space-y-3">
                {auditCustomers.slice(detailPage * 50, (detailPage + 1) * 50).map(customer => (
                  <GettoneAuditCustomerCard key={customer.journeyId} customer={customer} mode={detailMode}
                    onOpenJourney={(id) => { setDetailMode(null); onOpenJourney(id); }} />
                ))}
              </div>
            </div>
          )}
        </ResponsiveDialogContent>
      </Dialog>
    </div>
  );
}

function AuditMetric({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded-md bg-muted/40 p-2">
    <div className="text-[11px] leading-tight text-muted-foreground">{label}</div>
    <div className="font-semibold tabular-nums">{value}</div>
  </div>;
}
function CustomerJourneyTimeline({
  journey, items,
}: {
  journey: CustomerJourney;
  items: CustomerJourneyItem[];
}) {
  const model = computeTimeline(journey, items);

  if (model.empty) {
    return (
      <Card data-testid="card-timeline">
        <CardHeader>
          <CardTitle className="text-base">Tracciamento temporale</CardTitle>
        </CardHeader>
        <CardContent>
          <p
            className="text-sm text-muted-foreground py-6 text-center"
            data-testid="text-timeline-empty"
          >
            Nessun contratto con una data disponibile: il grafico temporale
            sarà visibile quando i contratti avranno una data di
            inserimento o attivazione.
          </p>
        </CardContent>
      </Card>
    );
  }

  const { t0mi, months, t0ItemId, rows } = model;
  const validity = computeItemValidity(model, journey);

  return (
    <Card data-testid="card-timeline">
      <CardHeader>
        <CardDescription>
          Contano i prodotti dei mesi solari T0–T5 inclusi, anche prima della SIM nello stesso mese.
          SIM dati, Tourist e SIM allarme sono escluse. Lo storico fuori periodo resta visibile.
        </CardDescription>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <CardTitle className="text-base">Tracciamento temporale</CardTitle>
          <div className="flex flex-wrap gap-x-3 gap-y-1.5" data-testid="timeline-legend">
            {CJ_DRIVER_ORDER.map((driver) => (
              <span key={driver} className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: CJ_DRIVER_COLORS[driver] }}
                />
                {CJ_DRIVER_LABELS[driver]}
              </span>
            ))}
          </div>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <ScrollableTable>
          {/* Scroll verticale delimitato: l'header sticky resta visibile
              scorrendo le righe (mobile) */}
          <div className="max-h-[480px] overflow-y-auto min-w-max">
          <table className="border-collapse w-full">
            <thead>
              <tr>
                <th className="sticky top-0 z-20 bg-card text-left text-[10px] font-semibold uppercase tracking-wide text-muted-foreground px-4 py-2 border-b border-border min-w-[220px]">
                  Contratto
                </th>
                {months.map((mi) => {
                  const rel = mi - t0mi;
                  const isWindow = rel >= 0 && rel <= 6;
                  return (
                    <th
                      key={mi}
                      className="sticky top-0 z-10 bg-card text-center text-[10px] font-semibold uppercase tracking-wide text-muted-foreground px-2 py-2 border-b border-border min-w-[64px]"
                      data-testid={`timeline-col-${mi}`}
                    >
                      <div>{monthIndexLabel(mi)}</div>
                      {isWindow && (
                        <div className="text-primary font-bold mt-0.5">T{rel}</div>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ it, date }) => {
                const color = cjDriverColor(it.driver, CJ_DRIVER_COLORS);
                const faded = isFadedState(it.state, it.economicState);
                const isT0 = it.id === t0ItemId;
                const eventMi = monthIndex(date);
                const stateLabel = CJ_ITEM_STATE_LABELS[it.state as CjItemState] || it.state;
                const driverLabel = CJ_DRIVER_LABELS[it.driver as CjDriver] || it.driver;
                const tooltip = [
                  driverLabel,
                  it.descrizione || it.tipologia || it.categoria,
                  it.codiceContratto ? `Contratto ${it.codiceContratto}` : null,
                  `Negozio: ${itemNegozio(it)}`,
                  it.addetto ? `Addetto: ${it.addetto}` : null,
                  `Data: ${fmtDate(date)}`,
                  `Stato: ${stateLabel}`,
                  it.economicState ? `Esito: ${economicStateLabel(it.economicState)}` : isCjEconomicPresumedPaid(it) ? `Esito: ${CJ_PRESUMED_PAID_LABEL}` : null,
                ]
                  .filter(Boolean)
                  .join("\n");
                return (
                  <tr key={it.id} data-testid={`timeline-row-${it.id}`}>
                    <td className="px-4 py-2 border-b border-border/60 align-middle">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="inline-block h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: color, opacity: faded ? 0.4 : 1 }}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate max-w-[200px]" title={it.descrizione || ""}>
                            {driverLabel}
                            {isT0 && (
                              <span className="ml-1.5 text-[9px] font-bold text-primary align-middle">
                                T0
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-muted-foreground truncate max-w-[200px]">
                            {it.descrizione || it.tipologia || it.categoria || "—"}
                          </div>
                          <div className="text-[10px] text-muted-foreground/80 truncate max-w-[200px]">
                            {itemNegozio(it)}
                            {it.codiceContratto ? ` · ${it.codiceContratto}` : ""}
                          </div>
                          {it.addetto && (
                            <div
                              className="text-[10px] text-muted-foreground/80 truncate max-w-[200px]"
                              title={it.addetto}
                              data-testid={`timeline-addetto-${it.id}`}
                            >
                              Addetto: {it.addetto}
                            </div>
                          )}
                          {(() => {
                            const v = validity.get(it.id);
                            if (!v) return null;
                            const cls =
                              v.kind === "valida"
                                ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                                : v.kind === "attivante"
                                ? "bg-amber-500/10 text-amber-600 dark:text-amber-400"
                                : "bg-muted text-muted-foreground";
                            return (
                              <span
                                className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[9px] font-semibold ${cls}`}
                                title={v.reason ?? CJ_VALIDITY_REASONS[v.kind]}
                                data-testid={`timeline-validity-${it.id}`}
                                data-validity={v.kind}
                              >
                                {CJ_VALIDITY_LABELS[v.kind]}
                              </span>
                            );
                          })()}
                        </div>
                      </div>
                    </td>
                    {months.map((mi) => (
                      <td
                        key={mi}
                        className="px-2 py-2 border-b border-border/60 text-center align-middle"
                      >
                        {mi === eventMi ? (
                          <span
                            className="inline-flex items-center justify-center"
                            title={tooltip}
                            data-testid={`timeline-dot-${it.id}`}
                          >
                            <span
                              className={`inline-block h-4 w-4 border-2 ${isT0 ? "rounded-sm ring-2 ring-amber-400/70" : "rounded-full border-black/20"}`}
                              style={{
                                backgroundColor: color,
                                opacity: faded ? 0.4 : 1,
                                borderColor: isT0 ? "rgba(251,191,36,0.8)" : undefined,
                              }}
                            />
                          </span>
                        ) : null}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </ScrollableTable>
      </CardContent>
    </Card>
  );
}

function JourneyBreakdown({
  journey, items, drivers,
}: {
  journey: CustomerJourney;
  items: CustomerJourneyItem[];
  drivers: DriverSummary[];
}) {
  // Raggruppamento per negozio (PDV).
  const negozi = groupByNegozio(items);
  const attivati = drivers.filter((d) => d.activated).length;
  const isAzienda = journey.customerType === "azienda";
  // Validità per item (stesso criterio del gettone): serve a mostrare i
  // "driver validi" per negozio nel formato SIM+N (SIM mobile attivante + N
  // piste cross-sell che contano).
  const model = computeTimeline(journey, items);
  const validity = computeItemValidity(model, journey);
  const drvValidiLabel = (negItems: CustomerJourneyItem[]): string => {
    const simCount = negItems.filter(
      (it) => it.driver === "mobile" && isCjItemActive(it)
        && ["attivante", "non_pista"].includes(validity.get(it.id)?.kind ?? ""),
    ).length;
    const validPiste = negItems.filter(
      (it) => validity.get(it.id)?.counts,
    ).length;
    if (simCount > 0) {
      return `SIM${simCount > 1 ? `\u00d7${simCount}` : ""}+${validPiste}`;
    }
    return validPiste > 0 ? `+${validPiste}` : "\u2014";
  };

  return (
    <div className={`grid grid-cols-1 gap-6 ${isAzienda ? "lg:grid-cols-2" : ""}`}>
      <Card data-testid="card-dettaglio-negozio">
        <CardHeader>
          <CardTitle className="text-base">Dettaglio per negozio</CardTitle>
          <CardDescription>Contratti raggruppati per punto vendita.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {negozi.length === 0 ? (
            <p className="text-sm text-muted-foreground px-6 py-6 text-center">
              Nessun contratto da raggruppare.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Negozio</TableHead>
                  <TableHead className="text-center">Contratti</TableHead>
                  <TableHead className="text-center">Driver validi</TableHead>
                  <TableHead>Driver</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {negozi.map(([negozio, negItems]) => {
                  const uniqueDrivers = CJ_DRIVER_ORDER.filter((d) =>
                    negItems.some((it) => it.driver === d),
                  );
                  // Driver mancanti (cross-sell non ancora attivati in questo
                  // negozio): mostrati in grigio/tratteggiato accanto a quelli
                  // attivi, così l'operatore vede subito cosa resta da vendere.
                  const missingDrivers = CJ_DRIVER_ORDER.filter(
                    (d) => !uniqueDrivers.includes(d),
                  );
                  return (
                    <TableRow key={negozio} data-testid={`row-negozio-${negozio}`}>
                      <TableCell className="font-medium text-sm">{negozio}</TableCell>
                      <TableCell className="text-center text-sm" data-testid={`text-negozio-count-${negozio}`}>
                        {negItems.length}
                      </TableCell>
                      <TableCell className="text-center text-sm font-medium" data-testid={`text-negozio-driver-validi-${negozio}`}>
                        {drvValidiLabel(negItems)}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {uniqueDrivers.map((d) => (
                            <span
                              key={d}
                              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px]"
                              style={{ borderColor: CJ_DRIVER_COLORS[d] }}
                              data-testid={`badge-driver-attivo-${negozio}-${d}`}
                            >
                              <span
                                className="inline-block h-2 w-2 rounded-full"
                                style={{ backgroundColor: CJ_DRIVER_COLORS[d] }}
                              />
                              {CJ_DRIVER_LABELS[d]}
                            </span>
                          ))}
                          {missingDrivers.map((d) => (
                            <span
                              key={d}
                              className="inline-flex items-center gap-1 rounded-full border border-dashed border-muted-foreground/40 px-2 py-0.5 text-[10px] text-muted-foreground/60"
                              title={`${CJ_DRIVER_LABELS[d]}: mancante`}
                              data-testid={`badge-driver-mancante-${negozio}-${d}`}
                            >
                              <span className="inline-block h-2 w-2 rounded-full bg-muted-foreground/30" />
                              {CJ_DRIVER_LABELS[d]}
                            </span>
                          ))}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {isAzienda && (
      <Card data-testid="card-dettaglio-ragione-sociale">
        <CardHeader>
          <CardTitle className="text-base">Dettaglio per ragione sociale</CardTitle>
          <CardDescription>Anagrafica del cliente e totali della journey.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">
                {journey.customerType === "azienda" ? "Ragione sociale" : "Cliente"}
              </dt>
              <dd className="font-medium" data-testid="text-rs-titolo">
                {journeyTitle(journey)}
              </dd>
            </div>
            {journeySubtitle(journey) && (
              <div>
                <dt className="text-xs text-muted-foreground">Referente</dt>
                <dd className="font-medium" data-testid="text-rs-referente">
                  {journeySubtitle(journey)}
                </dd>
              </div>
            )}
            <div>
              <dt className="text-xs text-muted-foreground">
                {journey.customerType === "azienda" ? "P.IVA" : "CF"}
              </dt>
              <dd className="font-mono text-xs" data-testid="text-rs-key">
                {journey.customerKey}
              </dd>
            </div>
            {journey.codiceCliente && (
              <div>
                <dt className="text-xs text-muted-foreground">Cod. cliente</dt>
                <dd className="font-medium" data-testid="text-rs-codice">
                  {journey.codiceCliente}
                </dd>
              </div>
            )}
            {journey.telefono && (
              <div>
                <dt className="text-xs text-muted-foreground">Telefono</dt>
                <dd className="font-medium" data-testid="text-rs-telefono">
                  {journey.telefono}
                </dd>
              </div>
            )}
            <div>
              <dt className="text-xs text-muted-foreground">Contratti</dt>
              <dd className="font-medium" data-testid="text-rs-contratti">
                {items.length}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Driver attivati</dt>
              <dd className="font-medium" data-testid="text-rs-attivati">
                {attivati} / {drivers.length}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>
      )}
    </div>
  );
}

const ECONOMIC_AUTO_VALUE = "__auto";
function JourneyDetailViewImpl({
  detail, onSetState, onSetEconomicState, onSetGettone, onSaveDetails, onSaveRagioneSociale, statePending, gettonePending, detailsPending, ragioneSocialePending,
}: {
  detail: JourneyDetail;
  onSetState: (id: string, state: CjItemState) => void;
  onSetEconomicState: (id: string, economicState: CjEconomicState | null) => void;
  onSetGettone: (id: string, confirmed: boolean) => void;
  onSaveDetails: (id: string, details: ItemDetailsPayload) => void;
  onSaveRagioneSociale: (id: string, ragioneSociale: string | null) => void;
  statePending: boolean;
  gettonePending: boolean;
  detailsPending: boolean;
  ragioneSocialePending: boolean;
}) {
  const { journey, items, drivers } = detail;
  const gettone = buildGettoneJourneys(cjJourneyReportRows(journey, items))[0];
  const driverMap = new Map(drivers.map((d) => [d.driver, d]));
  // Distinzione driver ATTIVI vs VALIDI: un driver è "attivo" se il cliente ha
  // un contratto di quel driver, ma conta come "valido" (pista cross-sell che
  // matura il gettone) solo con lo stesso criterio del gettone. Es. la SIM che
  // apre la journey è attiva ma NON valida (è il trigger). Riusa
  // computeItemValidity così le card non divergono da timeline/gettone.
  const driverValidityModel = computeTimeline(journey, items);
  const driverItemValidity = computeItemValidity(driverValidityModel, journey);
  const phoneIccidLinks = cjPhoneIccidLinks(
    cjJourneyReportRows(journey, items),
    journey.openedAt ? new Date(journey.openedAt).toISOString() : null,
    journey.triggerBisuiteId,
    detail.phoneCommercialSales ?? [],
  );
  const validDrivers = new Set<string>();
  for (const it of items) {
    if (driverItemValidity.get(it.id)?.counts) validDrivers.add(it.driver);
  }
  const driverValidiCount = CJ_DRIVER_ORDER.filter((d) => validDrivers.has(d)).length;
  // La card Mobile dice "attivante" SOLO se la timeline ha davvero marcato una
  // SIM come trigger (T0 su un mobile). Con dati sporchi (vendita trigger senza
  // SIM) il T0 cade su un altro articolo e la SIM successiva è una semplice
  // "non pista": la label deve seguire la stessa classificazione della timeline.
  const hasAttivante = Array.from(driverItemValidity.values()).some((v) => v.kind === "attivante");
  // "Attivi" nel conteggio/legenda = driver ATTIVI ma NON validi (il sottoinsieme
  // amber delle card), così l'header non si sovrappone ai "validi".
  const driverAttiviCount = CJ_DRIVER_ORDER.filter(
    (d) => driverMap.get(d)?.activated && !validDrivers.has(d),
  ).length;
  // Scadenza T5: giorni residui per chiudere il cross-sell (fine mese di T5).
  const daysToT5 = cjDaysToT5(journey.openedAt);
  const t5Deadline = cjT5Deadline(journey.openedAt);
  const scadenzaInfo = cjScadenzaInfo(daysToT5);
  const [editItem, setEditItem] = useState<CustomerJourneyItem | null>(null);
  const { toast } = useToast();
  const [pdfPending, setPdfPending] = useState(false);
  const [editRagioneSociale, setEditRagioneSociale] = useState(false);
  const [ragioneSocialeDraft, setRagioneSocialeDraft] = useState(journey.ragioneSociale ?? "");

  const handleExportPdf = async () => {
    setPdfPending(true);
    try {
      await exportJourneyPdf({ journey, items, drivers, phoneCommercialSales: detail.phoneCommercialSales });
    } catch (err) {
      toast({
        title: "Errore",
        description: err instanceof Error ? err.message : "Export PDF fallito",
        variant: "destructive",
      });
    } finally {
      setPdfPending(false);
    }
  };

  const handleExportExcel = () => {
    try {
      exportJourneyExcel({ journey, items, drivers, phoneCommercialSales: detail.phoneCommercialSales });
    } catch (err) {
      toast({
        title: "Errore",
        description: err instanceof Error ? err.message : "Export Excel fallito",
        variant: "destructive",
      });
    }
  };

  return (
    <div className="space-y-6">
      <Card data-testid="detail-gettone-breakdown">
        <CardHeader>
          <CardTitle className="text-base">Gettone iniziale ed extra SIM–smartphone</CardTitle>
          <CardDescription>
            Le coppie successive aggiungono 20 € ciascuna, senza modificare le cinque piste o il potenziale del gettone base.
            Gli esiti presunti non sono conferme del gettone.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
            {journeyGettoneRows(journey, items).map(([label, value]) => (
              <div key={label} className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-semibold tabular-nums">{label === "Coppie aggiuntive" ? value : fmtEuro(Number(value))}</dd>
              </div>
            ))}
          </dl>
          {!gettone && <p className="text-xs text-muted-foreground mt-2">Nessuna SIM attiva ammissibile: cliente fuori coorte gettoni.</p>}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                {journey.customerType === "azienda" ? (
                  <Building2 className="h-5 w-5 text-primary" />
                ) : (
                  <User className="h-5 w-5 text-primary" />
                )}
                <span data-testid="text-detail-title">{journeyTitle(journey)}</span>
              </CardTitle>
              {journeySubtitle(journey) && (
                <p
                  className="mt-0.5 text-sm text-muted-foreground"
                  data-testid="text-detail-referente"
                >
                  Referente: {journeySubtitle(journey)}
                </p>
              )}
              <CardDescription>
                {journey.customerType === "azienda" ? "P.IVA" : "CF"}: {journey.customerKey}
                {journey.telefono ? ` · Tel: ${journey.telefono}` : ""}
                {journey.codiceCliente ? ` · Cod. cliente: ${journey.codiceCliente}` : ""}
                {` · Aperta il ${fmtDate(journey.openedAt)}`}
              </CardDescription>
              {scadenzaInfo != null && (
                <div className="mt-2">
                  <Badge
                    variant="outline"
                    className={CJ_SCADENZA_TONE_CLASS[scadenzaInfo.tone]}
                    data-testid="badge-scadenza-t6"
                  >
                    <Calendar className="h-3.5 w-3.5 mr-1.5" />
                    {scadenzaInfo.label}
                    {t5Deadline ? ` · T5 ${fmtDateUTC(t5Deadline)}` : ""}
                  </Badge>
                </div>
              )}
              {journey.customerType === "azienda" && (
                <div className="mt-3">
                  {editRagioneSociale ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        value={ragioneSocialeDraft}
                        onChange={(e) => setRagioneSocialeDraft(e.target.value)}
                        placeholder="Ragione sociale"
                        className="h-8 w-64 max-w-full"
                        data-testid="input-ragione-sociale"
                      />
                      <Button
                        size="sm"
                        onClick={() => {
                          onSaveRagioneSociale(journey.id, ragioneSocialeDraft.trim() || null);
                          setEditRagioneSociale(false);
                        }}
                        disabled={ragioneSocialePending}
                        data-testid="button-save-ragione-sociale"
                      >
                        {ragioneSocialePending ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          "Salva"
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setRagioneSocialeDraft(journey.ragioneSociale ?? "");
                          setEditRagioneSociale(false);
                        }}
                        data-testid="button-cancel-ragione-sociale"
                      >
                        Annulla
                      </Button>
                    </div>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setRagioneSocialeDraft(journey.ragioneSociale ?? "");
                        setEditRagioneSociale(true);
                      }}
                      data-testid="button-edit-ragione-sociale"
                    >
                      <Pencil className="h-3.5 w-3.5 mr-2" />
                      {journey.ragioneSociale ? "Modifica ragione sociale" : "Aggiungi ragione sociale"}
                    </Button>
                  )}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="outline"
                size="sm"
                onClick={handleExportPdf}
                disabled={pdfPending}
                data-testid="button-export-pdf"
              >
                {pdfPending ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <FileText className="h-4 w-4 mr-2" />
                )}
                PDF
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleExportExcel}
                data-testid="button-export-excel"
              >
                <FileSpreadsheet className="h-4 w-4 mr-2" />
                Excel
              </Button>
            </div>
          </div>
        </CardHeader>
      </Card>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
          <h3 className="text-sm font-semibold text-foreground">Driver</h3>
          <div className="flex items-center gap-3 text-xs">
            <span
              className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium"
              data-testid="text-driver-validi-count"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {driverValidiCount} validi
            </span>
            <span
              className="flex items-center gap-1 text-amber-600 dark:text-amber-400"
              data-testid="text-driver-attivi-count"
            >
              <CircleDot className="h-3.5 w-3.5" />
              {driverAttiviCount} attivi
            </span>
          </div>
        </div>
        <p className="text-xs text-muted-foreground mb-3">
          <span className="font-medium text-emerald-600 dark:text-emerald-400">Validi</span> = piste
          cross-sell che contano per il gettone.{" "}
          <span className="font-medium text-amber-600 dark:text-amber-400">Attivi</span> = driver
          presenti che non contano (es. la SIM che ha aperto la journey o contratti fuori finestra).
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {CJ_DRIVER_ORDER.map((driver) => {
            const summary = driverMap.get(driver);
            const activated = summary?.activated ?? false;
            const counts = validDrivers.has(driver);
            const status: "valido" | "attivo" | "assente" = counts
              ? "valido"
              : activated
                ? "attivo"
                : "assente";
            const drmsLiquidated = items.some(
              (it) =>
                it.driver === driver &&
                isCjItemActive(it) &&
                isDrmsPaidItem(it) &&
                (status === "attivo" || !!driverItemValidity.get(it.id)?.counts),
            );
            const Icon = CJ_DRIVER_ICONS[driver];
            const borderCls =
              drmsLiquidated
                ? "border-emerald-800/60 dark:border-emerald-300/50 bg-emerald-800/10 dark:bg-emerald-400/10"
                : status === "valido"
                ? "border-emerald-500/50"
                : status === "attivo"
                  ? "border-amber-500/50"
                  : "border-dashed opacity-80";
            const markCls =
              drmsLiquidated
                ? "text-emerald-800 dark:text-emerald-200"
                : status === "valido"
                ? "text-emerald-500"
                : status === "attivo"
                  ? "text-amber-500"
                  : "text-muted-foreground/40";
            const iconCls =
              drmsLiquidated
                ? "text-emerald-800 dark:text-emerald-200"
                : status === "valido"
                ? "text-emerald-500"
                : status === "attivo"
                  ? "text-amber-500"
                  : "text-muted-foreground";
            const badgeText =
              status === "valido"
                ? "Valido · conta"
                : status === "attivo"
                  ? driver === "mobile" && hasAttivante
                    ? "Attivo · attivante"
                    : "Attivo · non conta"
                  : "Attivabile";
            const badgeCls =
              drmsLiquidated
                ? "border-emerald-800/50 bg-emerald-800/10 text-emerald-800 dark:border-emerald-300/45 dark:bg-emerald-300/10 dark:text-emerald-200"
                : status === "valido"
                ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                : status === "attivo"
                  ? "border-amber-500/40 text-amber-600 dark:text-amber-400"
                  : "text-muted-foreground";
            return (
              <Card
                key={driver}
                className={borderCls}
                data-testid={`driver-${driver}`}
                data-status={status}
              >
                <CardContent className="p-3 flex flex-col items-center text-center gap-1.5">
                  {status === "assente" ? (
                    <Circle className={`h-6 w-6 ${markCls}`} />
                  ) : (
                    <CheckCircle2 className={`h-6 w-6 ${markCls}`} />
                  )}
                  <span className="flex items-center gap-1.5 text-xs font-medium leading-tight">
                    {Icon ? <Icon className={`h-4 w-4 shrink-0 ${iconCls}`} /> : null}
                    {CJ_DRIVER_LABELS[driver]}
                  </span>
                  <Badge
                    variant="outline"
                    className={`text-[10px] px-1.5 py-0 font-normal ${badgeCls}`}
                    data-testid={`driver-validity-${driver}`}
                  >
                    {badgeText}
                  </Badge>
                  {drmsLiquidated && (
                    <span className="text-[9px] font-medium leading-tight text-emerald-800 dark:text-emerald-200">
                      Liquidato DRMS
                    </span>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>

      <CustomerJourneyTimeline journey={journey} items={items} />

      <JourneyBreakdown journey={journey} items={items} drivers={drivers} />

      <CbSimReferences references={detail.cbSimReferences ?? []} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Contratti ({items.length})</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground px-6 py-8 text-center">
              Nessun contratto associato a questa journey.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Driver</TableHead>
                    <TableHead>Descrizione</TableHead>
                    <TableHead>Contratto</TableHead>
                    <TableHead>Addetto</TableHead>
                    <TableHead>PDV origine</TableHead>
                    <TableHead>PDV destinazione effettiva</TableHead>
                    <TableHead>PDV destinazione manuale</TableHead>
                    <TableHead>IMEI</TableHead>
                    <TableHead>RATA/CANONE</TableHead>
                    <TableHead>Inserito</TableHead>
                    <TableHead>Attivato</TableHead>
                    <TableHead>Stato</TableHead>
                    <TableHead>Esito</TableHead>
                    <TableHead className="text-center">Gettone</TableHead>
                    <TableHead className="text-center">Modifica</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((it) => (
                    <TableRow key={it.id} id={`row-item-${it.id}`} data-testid={`row-item-${it.id}`}>
                      <TableCell className="font-medium whitespace-nowrap">
                        {CJ_DRIVER_LABELS[it.driver as keyof typeof CJ_DRIVER_LABELS] || it.driver}
                      </TableCell>
                      <TableCell className="max-w-[260px]">
                        <span className="block truncate" title={it.descrizione || ""}>
                          {it.descrizione || it.tipologia || it.categoria || "—"}
                        </span>
                        {(it.driver === "mobile" || CJ_CB_REFERENCE_CATEGORIES.some(c => c === it.categoria?.trim().toUpperCase())) && (
                          <SimIccid iccid={it.iccid} testId={`sim-iccid-${it.id}`} />
                        )}
                        {it.driver === "telefono" && (
                          <>
                            {phoneIccidLinks.get(it.id) && <SmartphoneIccidLink itemId={it.id} link={phoneIccidLinks.get(it.id)!} />}
                            <p className="text-[11px] text-muted-foreground mt-1" data-testid={`phone-reason-${it.id}`}>
                              {driverItemValidity.get(it.id)?.reason ?? CJ_VALIDITY_REASONS[driverItemValidity.get(it.id)?.kind ?? "smartphone_escluso"]}
                            </p>
                          </>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs">
                        {it.codiceContratto || "—"}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs">
                        {it.addetto || "—"}
                      </TableCell>
                      <TableCell className="max-w-[160px] text-xs" data-testid={`text-pdv-origine-${it.id}`}>
                        <span className="block truncate" title={it.pdvOrigine || ""}>
                          {it.pdvOrigine || "—"}
                        </span>
                      </TableCell>
                      <TableCell className="max-w-[180px] text-xs" data-testid={`text-pdv-destinazione-effettiva-${it.id}`}>
                        <span className="block truncate" title={it.pdvDestinazioneEffettiva || "Senza destinazione"}>
                          {it.pdvDestinazioneEffettiva || "Senza destinazione"}
                        </span>
                      </TableCell>
                      <TableCell className="max-w-[160px] text-xs" data-testid={`text-pdv-destinazione-manuale-${it.id}`}>
                        <span className="block truncate" title={it.pdvDestinazione || ""}>
                          {it.pdvDestinazione || "—"}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs" data-testid={`text-imei-${it.id}`}>
                        {it.imei || "—"}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs" data-testid={`text-rata-${it.id}`}>
                        {it.rata ? `€ ${it.rata}` : it.canone && it.driver !== "telefono" ? `€ ${it.canone}` : "—"}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs">
                        {fmtDate(it.dataInserimento)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs" data-testid={`text-attivazione-${it.id}`}>
                        {fmtDate(it.dataAttivazione)}
                      </TableCell>
                      <TableCell>
                        <Select
                          value={it.state}
                          onValueChange={(v) => onSetState(it.id, v as CjItemState)}
                          disabled={statePending}
                        >
                          <SelectTrigger
                            className={`h-8 w-[150px] text-xs border ${STATE_VARIANTS[it.state] || ""}`}
                            data-testid={`select-state-${it.id}`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {CJ_ITEM_STATES.map((s) => (
                              <SelectItem key={s} value={s} className="text-xs">
                                {CJ_ITEM_STATE_LABELS[s]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </TableCell>
                      <TableCell>
                        <EconomicStateCell
                          item={it}
                          pending={statePending}
                          onChange={(v) => onSetEconomicState(it.id, v)}
                        />
                      </TableCell>
                      <TableCell className="text-center">
                        <Button
                          variant={it.gettoneConfirmed ? "default" : "outline"}
                          size="sm"
                          className="h-8"
                          disabled={gettonePending}
                          onClick={() => onSetGettone(it.id, !it.gettoneConfirmed)}
                          data-testid={`button-gettone-${it.id}`}
                        >
                          <Coins className="h-3.5 w-3.5 mr-1" />
                          {it.gettoneConfirmed ? "Confermato" : "Conferma"}
                        </Button>
                      </TableCell>
                      <TableCell className="text-center">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => setEditItem(it)}
                          data-testid={`button-edit-details-${it.id}`}
                          title="Modifica dettagli"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {editItem && (
        <ItemDetailsDialog
          key={editItem.id}
          item={editItem}
          pending={detailsPending}
          onClose={() => setEditItem(null)}
          onSave={(details) => {
            onSaveDetails(editItem.id, details);
            setEditItem(null);
          }}
        />
      )}
    </div>
  );
}

function toDateInput(d: string | Date | null | undefined): string {
  if (!d) return "";
  const date = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return "";
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function ItemDetailsDialog({
  item, pending, onClose, onSave,
}: {
  item: CustomerJourneyItem;
  pending: boolean;
  onClose: () => void;
  onSave: (details: ItemDetailsPayload) => void;
}) {
  const [dataAttivazione, setDataAttivazione] = useState(toDateInput(item.dataAttivazione));
  const [pdvDestinazione, setPdvDestinazione] = useState(item.pdvDestinazione || "");
  const [imei, setImei] = useState(item.imei || "");
  const [rata, setRata] = useState(item.rata || "");

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <ResponsiveDialogContent data-testid="dialog-edit-details">
        <DialogHeader>
          <DialogTitle>Modifica dettagli contratto</DialogTitle>
          <DialogDescription>
            Compila i campi non forniti da BiSuite. Una volta salvati, la
            rigenerazione automatica non li sovrascrive.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="edit-data-attivazione">Data attivazione</Label>
            <Input
              id="edit-data-attivazione"
              type="date"
              value={dataAttivazione}
              onChange={(e) => setDataAttivazione(e.target.value)}
              data-testid="input-data-attivazione"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-pdv-destinazione">PDV destinazione manuale (CJ)</Label>
            <Input
              id="edit-pdv-destinazione"
              value={pdvDestinazione}
              onChange={(e) => setPdvDestinazione(e.target.value)}
              placeholder="Punto vendita di destinazione"
              data-testid="input-pdv-destinazione"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-imei">IMEI</Label>
            <Input
              id="edit-imei"
              value={imei}
              onChange={(e) => setImei(e.target.value)}
              placeholder="IMEI del telefono"
              data-testid="input-imei"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-rata">RATA/CANONE (€)</Label>
            <Input
              id="edit-rata"
              value={rata}
              onChange={(e) => setRata(e.target.value)}
              placeholder="Importo rata o canone"
              inputMode="decimal"
              data-testid="input-rata"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending} data-testid="button-cancel-details">
            Annulla
          </Button>
          <Button
            onClick={() =>
              onSave({
                dataAttivazione: dataAttivazione || null,
                pdvDestinazione: pdvDestinazione.trim() || null,
                imei: imei.trim() || null,
                rata: rata.trim() || null,
              })
            }
            disabled={pending}
            data-testid="button-save-details"
          >
            {pending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
            Salva
          </Button>
        </DialogFooter>
      </ResponsiveDialogContent>
    </Dialog>
  );
}

function EconomicStateCell({
  item: it, pending, onChange,
}: {
  item: CustomerJourneyItem;
  pending: boolean;
  onChange: (v: CjEconomicState | null) => void;
}) {
  const value = it.economicState ?? ECONOMIC_AUTO_VALUE;
  const hasDrms = !!it.drmsOutcomeState;
  const mismatch = !!it.drmsMismatch;
  const presumedPaid = isCjEconomicPresumedPaid(it);
  // Senza esito: spieghiamo PERCHÉ (upload legacy senza campi di esito vs
  // nessuna riga agganciabile), così l'utente non pensa che il match sia rotto.
  const drmsStatus = useCjDrmsStatus(!hasDrms);
  const legacy = drmsStatus.data?.legacyUploads ?? EMPTY_LEGACY_UPLOADS;
  const uploadsCount = drmsStatus.data?.uploads ?? 0;
  const noOutcomeReason = (() => {
    if (uploadsCount === 0) return { kind: "no_uploads" as const, text: "Nessun DRMS caricato." };
    const isEnergia = it.driver === "energia";
    const isProtetti = it.driver === "protetti";
    const chiavi = isEnergia
      ? `POD/PDR (${[it.pod, it.pdr].filter(Boolean).join(", ") || "—"}) o CF/P.IVA (${it.cf || it.piva || "—"}) con TIPO_FONIA=ENERGIA`
      : isProtetti
        ? `codice contratto (${it.codiceContratto || "—"}) o CF/P.IVA (${it.cf || it.piva || "—"}) con TIPO_FONIA=PROTECTA`
        : `codice contratto (${it.codiceContratto || "—"}) o CF/P.IVA (${it.cf || it.piva || "—"}) + tipo`;
    const rigaTipo = isEnergia ? "ENERGIA CONTRATTUALE" : isProtetti ? "PROTECTA (GARE)" : "CONTRATTUALE";
    if (legacy.length > 0 && legacy.length === uploadsCount) {
      return { kind: "legacy_all" as const, text: `Tutti gli upload DRMS (${legacyUploadsLabel(legacy)}) sono privi dei campi di esito (CF/POD/causale): nessun aggancio possibile finché non vengono ricaricati.` };
    }
    if (legacy.length > 0) {
      return { kind: "legacy_some" as const, text: `Nessuna riga ${rigaTipo} con ${chiavi} nella finestra T0..T+5 negli upload con campi di esito. Attenzione: ${legacy.length} upload (${legacyUploadsLabel(legacy)}) ${legacy.length === 1 ? "è privo" : "sono privi"} dei campi di esito e potrebbe contenerla: ricaricalo.` };
    }
    return { kind: "no_rows" as const, text: `Nessuna riga ${rigaTipo} con ${chiavi} nella finestra T0..T+5 (${uploadsCount} upload analizzati).` };
  })();
  return (
    <div className="flex items-center gap-1.5">
      <div className="flex flex-col gap-0.5">
        <Select
          value={value}
          onValueChange={(v) => onChange(v === ECONOMIC_AUTO_VALUE ? null : (v as CjEconomicState))}
          disabled={pending}
        >
          <SelectTrigger
            className={`h-8 w-[150px] text-xs border ${isDrmsPaidItem(it) ? DRMS_PAID_DARK_VARIANT : it.economicState ? STATE_VARIANTS[it.economicState] || "" : presumedPaid ? PRESUMED_PAID_VARIANT : ""}`}
            data-testid={`select-economic-state-${it.id}`}
            data-presumed-paid={presumedPaid ? "true" : undefined}
            data-drms-paid={isDrmsPaidItem(it) ? "true" : undefined}
            title={it.economicStateManual ? "Stato economico impostato a mano" : hasDrms ? "Stato economico da DRMS" : presumedPaid ? CJ_PRESUMED_PAID_NOTE : "Nessun esito economico"}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ECONOMIC_AUTO_VALUE} className="text-xs">
              {hasDrms ? "Automatico (DRMS)" : presumedPaid ? CJ_PRESUMED_PAID_LABEL : "—"}
            </SelectItem>
            {CJ_ECONOMIC_STATES.map((s) => (
              <SelectItem key={s} value={s} className="text-xs">
                {CJ_ECONOMIC_STATE_LABELS[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {it.drmsCompetenza && (
          <span className="text-[10px] text-muted-foreground" data-testid={`text-drms-competenza-${it.id}`}>
            Competenza DRMS {it.drmsCompetenza}
          </span>
        )}
      </div>
      {!hasDrms && presumedPaid && (
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-orange-500/60 bg-orange-500/15 text-orange-700 dark:text-orange-300 transition-colors"
              title={CJ_PRESUMED_PAID_LABEL}
              data-testid={`button-presumed-paid-${it.id}`}
            >
              <AlertTriangle className="h-3.5 w-3.5" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-80 text-xs space-y-1.5" align="end" data-testid={`popover-presumed-paid-${it.id}`}>
            <div className="font-semibold text-sm">{CJ_PRESUMED_PAID_LABEL}</div>
            <p>{CJ_PRESUMED_PAID_NOTE}</p>
            <p className="text-muted-foreground">Per correggerlo scegli uno stato economico dal menu (es. Annullato).</p>
          </PopoverContent>
        </Popover>
      )}
      {!hasDrms && !presumedPaid && (
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={`h-7 w-7 inline-flex items-center justify-center rounded-md border transition-colors ${
                noOutcomeReason.kind.startsWith("legacy")
                  ? "border-amber-500/60 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  : "border-transparent text-muted-foreground hover:bg-muted"
              }`}
              title="Perché non c'è un esito DRMS"
              data-testid={`button-drms-no-outcome-${it.id}`}
              data-reason={noOutcomeReason.kind}
            >
              <Eye className="h-3.5 w-3.5" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-80 text-xs space-y-1.5" align="end" data-testid={`popover-drms-no-outcome-${it.id}`}>
            <div className="font-semibold text-sm">Nessun esito DRMS</div>
            <p data-testid={`text-drms-no-outcome-reason-${it.id}`}>{noOutcomeReason.text}</p>
          </PopoverContent>
        </Popover>
      )}
      {hasDrms && (
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={`h-7 w-7 inline-flex items-center justify-center rounded-md border transition-colors ${
                mismatch
                  ? "border-amber-500/60 bg-amber-500/15 text-amber-700 dark:text-amber-300 ring-2 ring-amber-400/50 animate-pulse"
                  : "border-transparent text-muted-foreground hover:bg-muted"
              }`}
              title={mismatch ? "Esito DRMS diverso dallo stato impostato a mano" : "Dettagli esito DRMS"}
              data-testid={`button-drms-outcome-${it.id}`}
              data-mismatch={mismatch ? "true" : "false"}
            >
              <Eye className="h-3.5 w-3.5" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-72 text-xs space-y-1.5" align="end" data-testid={`popover-drms-outcome-${it.id}`}>
            <div className="font-semibold text-sm flex items-center gap-2">
              Esito DRMS
              <Badge variant="outline" className={`text-[10px] ${STATE_VARIANTS[it.drmsOutcomeState || ""] || ""}`}>
                {economicStateLabel(it.drmsOutcomeState)}
              </Badge>
            </div>
            {mismatch && (
              <p className="text-amber-700 dark:text-amber-300" data-testid={`text-drms-mismatch-${it.id}`}>
                Diverso dallo stato impostato a mano ({economicStateLabel(it.economicState)}).
              </p>
            )}
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
              <dt className="text-muted-foreground">Competenza</dt>
              <dd>{it.drmsOutcomeCompetenza || "—"}</dd>
              <dt className="text-muted-foreground">Causale</dt>
              <dd>{it.drmsOutcomeCausale || "—"}</dd>
              <dt className="text-muted-foreground">Importo</dt>
              <dd>{it.drmsOutcomeImporto != null ? `€ ${Number(it.drmsOutcomeImporto).toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "—"}</dd>
              <dt className="text-muted-foreground">Match</dt>
              <dd>{it.drmsOutcomeMatch === "pod_pdr" ? "POD/PDR" : it.drmsOutcomeMatch === "cf" ? "CF/P.IVA + tipo" : "Codice contratto"}</dd>
              {it.drmsOutcomeSeqId && (
                <>
                  <dt className="text-muted-foreground">SEQ_ID</dt>
                  <dd className="font-mono">{it.drmsOutcomeSeqId}</dd>
                </>
              )}
            </dl>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

function GettoneAuditCustomerCard({ customer, mode, onOpenJourney }: {
  customer: CjGettoneAuditCustomer;
  mode: "stimato" | "maturato" | null;
  onOpenJourney: (journeyId: string) => void;
}) {
  const g = customer.gettone;
  const formatAuditPdv = (pdv: string) =>
    pdv === CJ_NO_DESTINATION_FILTER_VALUE ? "Senza destinazione" : (pdv || "Senza PDV");
  return <section className="rounded-md border p-3" data-testid={`gettone-audit-customer-${customer.journeyId}`}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <p className="font-semibold">{customer.cliente || "Senza nominativo"} · {customer.customerType === "azienda" ? "Azienda" : "Privato"}</p>
        <p className="text-xs text-muted-foreground">{formatAuditPdv(customer.pdv)} · {customer.addetto || "Senza addetto"}</p>
      </div>
      <Button size="sm" variant="outline" onClick={() => onOpenJourney(customer.journeyId)}
        data-testid={`button-gettone-audit-open-${customer.journeyId}`}>Apri scheda cliente</Button>
    </div>
    <div className="my-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
      <div>SIM attive: <strong>{g.simAttive}</strong></div>
      <div>Rami: <strong>1 iniziale + {g.extraCoppie} extra</strong></div>
      <div>Piste ammissibili: <strong>{customer.tracks.length}</strong></div>
      <div>Contratti per pista: <strong>{Object.values(customer.contractsByTrack).reduce((a, b) => a + (b ?? 0), 0)}</strong></div>
      <div>Base stimata: <strong>{fmtEuro(g.gettoneBase)}</strong></div>
      <div>Extra: <strong>{g.extraCoppie} × 20 € = {fmtEuro(g.extraStimato)}</strong></div>
      {mode === "maturato" && <>
        <div>Clienti con base esplicita: <strong>{g.gettoneBaseEsplicito > 0 ? 1 : 0}</strong></div>
        <div>Clienti con componente base presunta: <strong>{g.gettoneBasePresunto > 0 ? 1 : 0}</strong></div>
        <div>Base esplicita / presunta: <strong>{fmtEuro(g.gettoneBaseEsplicito)} / {fmtEuro(g.gettoneBasePresunto)}</strong></div>
        <div>Coppie extra esplicite / presunte: <strong>{g.extraEsplicito / 20} / {g.extraPresunto / 20}</strong></div>
        <div>Extra esplicito / presunto: <strong>{fmtEuro(g.extraEsplicito)} / {fmtEuro(g.extraPresunto)}</strong></div>
        <div>Contratti con spunta manuale: <strong>{customer.confirmedManualItems}</strong></div>
        <div>Gettone confermato manualmente: <strong>{fmtEuro(g.gettoneBaseConfermato + g.extraConfermato)}</strong></div>
      </>}
      <div>Totale {mode === "maturato" ? "maturato" : "stimato"}: <strong>{fmtEuro(mode === "maturato" ? g.fatturatoMaturato : g.fatturato)}</strong></div>
    </div>
    <p className="mb-1 text-xs text-muted-foreground">
      Piste: {customer.tracks.length ? customer.tracks.map(d => `${CJ_DRIVER_LABELS[d]} (${customer.contractsByTrack[d] ?? 0} contratti)`).join(" · ") : "nessuna"}.
      {" "}Energia conta come una pista anche con contratti luce e gas distinti.
    </p>
    <div className="space-y-2">
      {customer.contracts.map((contract, index) => {
        const isOtherSeller =
          (!!contract.pdv && !!customer.pdv && contract.pdv !== customer.pdv)
          || (!!contract.addetto && !!customer.addetto && contract.addetto !== customer.addetto);
        return (
        <div key={`${contract.itemId}-${index}`} className="rounded border bg-muted/20 p-2 text-xs">
          <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
            <span className="font-medium">{CJ_DRIVER_LABELS[contract.driver]} · {contract.description}</span>
            <span>{contract.eligible ? "Ammesso" : "Escluso"} · Contratto {contract.contract}</span>
          </div>
          <p className="text-muted-foreground" data-testid={`gettone-audit-contract-seller-${contract.itemId}`}>
            Negozio: <span className="font-medium text-foreground">{formatAuditPdv(contract.pdv)}</span>
            {" "}· Addetto: <span className="font-medium text-foreground">{contract.addetto || "Senza addetto"}</span>
            {isOtherSeller && (
              <span className="ml-1.5 inline-flex items-center rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-300">
                Altro negozio/addetto
              </span>
            )}
          </p>
          <p className="text-muted-foreground">
            {fmtDate(contract.eventDate)} · Stato operativo: {CJ_ITEM_STATE_LABELS[contract.state as keyof typeof CJ_ITEM_STATE_LABELS] ?? contract.state}
            {" "}· Esito: {economicStateDisplayLabel({ driver: contract.driver, economicState: contract.economicState })}
            {contract.drmsOutcomeState ? ` · DRMS: ${economicStateLabel(contract.drmsOutcomeState)}` : ""}
            {" "}· Fonte: {contract.economicSource}
            {contract.gettoneConfirmed ? " · Spunta gettone confermato" : ""}
          </p>
          {contract.phoneReason && <p className={contract.phoneKind === "iniziale" || contract.phoneKind === "extra" ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}>
            Smartphone: {contract.phoneReason}
          </p>}
        </div>
        );
      })}
    </div>
  </section>;
}
