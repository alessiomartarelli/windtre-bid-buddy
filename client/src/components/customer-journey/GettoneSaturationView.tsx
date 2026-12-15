import { Fragment, useMemo, useState } from "react";
import {
  ResponsiveContainer,
  ScatterChart,
  Scatter,
  XAxis,
  YAxis,
  ZAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Cell,
} from "recharts";
import {
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  TrendingUp,
  Users,
  Store,
  X,
  FileText,
  FileSpreadsheet,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  classifySaturationQuadrants,
  CJ_MAX_PISTE,
  CJ_SATURATION_QUADRANT_META,
  sortGettoneGroups,
  type CjGettoneDetailRow,
  type CjGettoneGroup,
  type CjGettoneTotals,
  type CjGettoneSortKey,
  type CjGettoneSortDir,
  type CjSaturationQuadrant,
} from "@shared/customerJourney";
import {
  exportGettoneAnalysisPdf,
  exportGettoneAnalysisExcel,
} from "@/lib/customerJourneyExport";

type SaturationEntityDim = "addetto" | "negozio";

const QUADRANT_ORDER: CjSaturationQuadrant[] = [
  "top_performer",
  "alta_efficienza",
  "grande_opportunita",
  "da_sviluppare",
];

const QUADRANT_COLORS: Record<CjSaturationQuadrant, {
  fill: string;
  bar: string;
  badge: string;
  dot: string;
}> = {
  top_performer: {
    fill: "#10b981",
    bar: "bg-emerald-500",
    badge: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
    dot: "bg-emerald-500",
  },
  alta_efficienza: {
    fill: "#0ea5e9",
    bar: "bg-sky-500",
    badge: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
    dot: "bg-sky-500",
  },
  grande_opportunita: {
    fill: "#f59e0b",
    bar: "bg-amber-500",
    badge: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
    dot: "bg-amber-500",
  },
  da_sviluppare: {
    fill: "#64748b",
    bar: "bg-slate-400 dark:bg-slate-500",
    badge: "bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30",
    dot: "bg-slate-500",
  },
};

function fmtEuro(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v === 0) return "—";
  return v.toLocaleString("it-IT", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
}

function fmtEuroZero(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v.toLocaleString("it-IT", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
}

function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v.toLocaleString("it-IT", { maximumFractionDigits: 1 })}%`;
}

interface ScatterDatum {
  key: string;
  label: string;
  x: number;
  y: number;
  z: number;
  quadrant: CjSaturationQuadrant;
  group: CjGettoneGroup;
}

function ScatterTooltipContent({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload: ScatterDatum }>;
}) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  const meta = CJ_SATURATION_QUADRANT_META[d.quadrant];
  const style = QUADRANT_COLORS[d.quadrant];
  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2.5 text-xs shadow-md space-y-1.5 max-w-[260px]">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-popover-foreground truncate">{d.label}</span>
        <Badge variant="outline" className={`shrink-0 text-[10px] px-1.5 py-0 ${style.badge}`}>
          {meta.label}
        </Badge>
      </div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-muted-foreground tabular-nums">
        <span>Saturazione:</span>
        <span className="text-right font-semibold text-popover-foreground">{fmtPct(d.y)}</span>
        <span>Base / Potenziale:</span>
        <span className="text-right text-popover-foreground">
          {fmtEuroZero(d.group.gettoneBase)} / {fmtEuroZero(d.x)}
        </span>
        <span>SIM / Clienti:</span>
        <span className="text-right text-popover-foreground">
          {d.group.simAttivate} / {d.group.clienti}
        </span>
        <span>+prodotti:</span>
        <span className="text-right text-popover-foreground">{d.group.conProdotti}</span>
        <span>Stimato:</span>
        <span className="text-right font-medium text-emerald-600 dark:text-emerald-400">
          {fmtEuro(d.group.fatturato)}
        </span>
        <span>Non espresso:</span>
        <span className="text-right text-amber-600 dark:text-amber-400">
          {fmtEuro(d.group.potenziale)}
        </span>
      </div>
    </div>
  );
}

interface GettoneSaturationViewProps {
  pdvGroups: CjGettoneGroup[];
  addettoGroups: CjGettoneGroup[];
  pdvAddettiGroups?: Map<string, CjGettoneGroup[]>;
  pdvDetail: Map<string, CjGettoneDetailRow[]>;
  addettoDetail: Map<string, CjGettoneDetailRow[]>;
  pdvAttribution: "origine" | "destinazione";
  onPdvAttributionChange: (v: "origine" | "destinazione") => void;
  onOpenJourney: (journeyId: string) => void;
  totals?: CjGettoneTotals;
  scenarioLabel?: string;
  filterLabel?: string;
}

export default function GettoneSaturationView({
  pdvGroups,
  addettoGroups,
  pdvAddettiGroups,
  pdvDetail,
  addettoDetail,
  pdvAttribution,
  onPdvAttributionChange,
  onOpenJourney,
  totals,
  scenarioLabel,
  filterLabel,
}: GettoneSaturationViewProps) {
  const [entityDim, setEntityDim] = useState<SaturationEntityDim>("addetto");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<CjGettoneSortKey>("saturazionePotenzialePct");
  const [sortDir, setSortDir] = useState<CjGettoneSortDir>("desc");
  const [pdvAddettoSortKey, setPdvAddettoSortKey] = useState<CjGettoneSortKey>("saturazionePotenzialePct");
  const [pdvAddettoSortDir, setPdvAddettoSortDir] = useState<CjGettoneSortDir>("desc");
  const [quadrantFilter, setQuadrantFilter] = useState<CjSaturationQuadrant | "all">("all");

  const activeGroups = entityDim === "addetto" ? addettoGroups : pdvGroups;
  const activeDetail = entityDim === "addetto" ? addettoDetail : pdvDetail;

  const analysis = useMemo(
    () => classifySaturationQuadrants(activeGroups),
    [activeGroups],
  );

  const quadrantByKey = useMemo(() => {
    const map = new Map<string, CjSaturationQuadrant>();
    for (const p of analysis.points) map.set(p.group.key, p.quadrant);
    return map;
  }, [analysis.points]);

  const scatterData = useMemo<ScatterDatum[]>(
    () =>
      analysis.points.map((p) => ({
        key: p.group.key,
        label: p.group.label,
        x: p.potenzialeBaseTotale,
        y: Math.round(p.saturazionePct * 10) / 10,
        z: Math.max(1, p.group.clienti),
        quadrant: p.quadrant,
        group: p.group,
      })),
    [analysis.points],
  );

  const rankedGroups = useMemo(() => {
    const filtered =
      quadrantFilter === "all"
        ? activeGroups
        : activeGroups.filter((g) => quadrantByKey.get(g.key) === quadrantFilter);
    return sortGettoneGroups(filtered, sortKey, sortDir);
  }, [activeGroups, quadrantFilter, quadrantByKey, sortKey, sortDir]);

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

  const togglePdvAddettoSort = (col: CjGettoneSortKey) => {
    if (pdvAddettoSortKey === col) {
      setPdvAddettoSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setPdvAddettoSortKey(col);
      setPdvAddettoSortDir(col === "label" ? "asc" : "desc");
    }
  };

  const renderPdvAddettoSortIcon = (col: CjGettoneSortKey) => {
    if (pdvAddettoSortKey !== col) return <ArrowUpDown className="h-3 w-3 opacity-40 shrink-0" />;
    return pdvAddettoSortDir === "asc"
      ? <ArrowUp className="h-3 w-3 shrink-0" />
      : <ArrowDown className="h-3 w-3 shrink-0" />;
  };

  const entityColLabel =
    entityDim === "addetto"
      ? "Addetto"
      : `PDV ${pdvAttribution === "origine" ? "origine" : "destinazione"}`;

  const xMax = useMemo(() => {
    if (scatterData.length === 0) return 120;
    const maxVal = Math.max(...scatterData.map((d) => d.x));
    return Math.ceil((maxVal * 1.12) / 120) * 120;
  }, [scatterData]);

  return (
    <div className="space-y-4" data-testid="gettone-saturation-view">
      {/* Switch Addetti / Negozi + Attribuzione PDV */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">Analizza:</span>
        <Button
          variant={entityDim === "addetto" ? "default" : "outline"}
          size="sm"
          onClick={() => { setEntityDim("addetto"); setQuadrantFilter("all"); setExpanded(null); }}
          data-testid="button-saturation-entity-addetto"
        >
          <Users className="h-3.5 w-3.5 mr-1.5" />
          Addetti
        </Button>
        <Button
          variant={entityDim === "negozio" ? "default" : "outline"}
          size="sm"
          onClick={() => { setEntityDim("negozio"); setQuadrantFilter("all"); setExpanded(null); }}
          data-testid="button-saturation-entity-negozio"
        >
          <Store className="h-3.5 w-3.5 mr-1.5" />
          Negozi
        </Button>
        {entityDim === "negozio" && (
          <div className="ml-2 flex items-center gap-1.5" data-testid="saturation-pdv-attribution">
            <span className="text-sm text-muted-foreground">Attribuisci a:</span>
            {(["origine", "destinazione"] as const).map((value) => (
              <Button
                key={value}
                variant={pdvAttribution === value ? "default" : "outline"}
                size="sm"
                onClick={() => onPdvAttributionChange(value)}
                data-testid={`button-saturation-attribution-${value}`}
              >
                {value === "origine" ? "Origine" : "Destinazione"}
              </Button>
            ))}
          </div>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            disabled={rankedGroups.length === 0}
            onClick={() =>
              exportGettoneAnalysisPdf({
                groups: rankedGroups,
                cohortGroups: activeGroups,
                totals,
                entityLabel: entityColLabel,
                scenarioLabel,
                filterLabel: [
                  filterLabel,
                  quadrantFilter !== "all" ? `Quadrante: ${CJ_SATURATION_QUADRANT_META[quadrantFilter].label}` : "",
                ].filter(Boolean).join(" · ") || undefined,
              })
            }
            data-testid="button-export-saturation-pdf"
          >
            <FileText className="h-4 w-4 mr-1.5" />
            PDF
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={rankedGroups.length === 0}
            onClick={() =>
              exportGettoneAnalysisExcel({
                groups: rankedGroups,
                cohortGroups: activeGroups,
                totals,
                entityLabel: entityColLabel,
                scenarioLabel,
                filterLabel: [
                  filterLabel,
                  quadrantFilter !== "all" ? `Quadrante: ${CJ_SATURATION_QUADRANT_META[quadrantFilter].label}` : "",
                ].filter(Boolean).join(" · ") || undefined,
              })
            }
            data-testid="button-export-saturation-excel"
          >
            <FileSpreadsheet className="h-4 w-4 mr-1.5" />
            Excel
          </Button>
        </div>
      </div>

      {activeGroups.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            <TrendingUp className="h-10 w-10 mx-auto mb-3 opacity-40" />
            <p className="font-medium">Nessun dato da mostrare</p>
            <p className="text-sm mt-1">Modifica i filtri o l&apos;intervallo di date.</p>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Riepilogo 4 quadranti (cliccabile per filtrare la classifica) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {QUADRANT_ORDER.map((q) => {
              const meta = CJ_SATURATION_QUADRANT_META[q];
              const style = QUADRANT_COLORS[q];
              const isSelected = quadrantFilter === q;
              return (
                <button
                  key={q}
                  type="button"
                  onClick={() => setQuadrantFilter((prev) => (prev === q ? "all" : q))}
                  className={`text-left rounded-xl border bg-card p-3.5 transition-colors hover:bg-muted/40 ${
                    isSelected ? "border-primary ring-1 ring-primary" : "border-border"
                  }`}
                  data-testid={`card-saturation-quadrant-${q}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <span className={`h-2 w-2 rounded-full ${style.dot}`} />
                      {meta.label}
                    </span>
                    <span
                      className="text-xl font-bold tabular-nums"
                      data-testid={`text-saturation-quadrant-count-${q}`}
                    >
                      {analysis.counts[q]}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-muted-foreground leading-snug">
                    {meta.description}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Grafico a dispersione 4 quadranti */}
          <Card data-testid="card-saturation-scatter">
            <CardHeader className="pb-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <CardTitle className="text-base">Matrice volume vs saturazione</CardTitle>
                  <CardDescription className="text-xs mt-0.5">
                    Confronto tra potenziale base totale (volume aperture) e percentuale saturata. Le linee tratteggiate indicano le medie della coorte.
                  </CardDescription>
                </div>
                {analysis.points.length > 0 && (
                  <p className="text-xs text-muted-foreground tabular-nums" data-testid="text-saturation-cohort-averages">
                    Media coorte: potenziale {fmtEuroZero(Math.round(analysis.avgPotenzialeBase))} · saturazione {fmtPct(analysis.avgSaturazionePct)}
                  </p>
                )}
              </div>
            </CardHeader>
            <CardContent>
              {scatterData.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  Nessuna apertura base nel perimetro selezionato per calcolare la matrice di saturazione.
                </p>
              ) : (
                <>
                  <div className="h-[320px] w-full" data-testid="chart-saturation-scatter">
                    <ResponsiveContainer width="100%" height="100%">
                      <ScatterChart margin={{ top: 16, right: 24, bottom: 20, left: 4 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.6} />
                        <XAxis
                          type="number"
                          dataKey="x"
                          name="Potenziale base"
                          domain={[0, xMax]}
                          tickFormatter={(v) => `${Number(v).toLocaleString("it-IT")} €`}
                          tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                          label={{
                            value: "Potenziale base totale (€)",
                            position: "insideBottom",
                            offset: -10,
                            style: { fontSize: 11, fill: "hsl(var(--muted-foreground))" },
                          }}
                        />
                        <YAxis
                          type="number"
                          dataKey="y"
                          name="Saturazione"
                          domain={[0, 100]}
                          tickFormatter={(v) => `${v}%`}
                          tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                          width={46}
                        />
                        <ZAxis type="number" dataKey="z" range={[70, 240]} name="Clienti" />
                        <Tooltip
                          cursor={{ strokeDasharray: "3 3" }}
                          content={<ScatterTooltipContent />}
                        />
                        <ReferenceLine
                          x={analysis.avgPotenzialeBase}
                          stroke="hsl(var(--muted-foreground))"
                          strokeDasharray="4 4"
                          strokeOpacity={0.75}
                        />
                        <ReferenceLine
                          y={analysis.avgSaturazionePct}
                          stroke="hsl(var(--muted-foreground))"
                          strokeDasharray="4 4"
                          strokeOpacity={0.75}
                        />
                        <Scatter name="Coorte" data={scatterData}>
                          {scatterData.map((entry) => (
                            <Cell
                              key={entry.key}
                              fill={QUADRANT_COLORS[entry.quadrant].fill}
                              fillOpacity={
                                quadrantFilter === "all" || quadrantFilter === entry.quadrant ? 0.85 : 0.2
                              }
                            />
                          ))}
                        </Scatter>
                      </ScatterChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <div className="flex flex-wrap items-center gap-3">
                      {QUADRANT_ORDER.map((q) => (
                        <span key={q} className="inline-flex items-center gap-1.5">
                          <span className={`h-2.5 w-2.5 rounded-full ${QUADRANT_COLORS[q].dot}`} />
                          {CJ_SATURATION_QUADRANT_META[q].label}
                        </span>
                      ))}
                    </div>
                    {analysis.excludedWithoutBase.length > 0 && (
                      <span>
                        {analysis.excludedWithoutBase.length}{" "}
                        {analysis.excludedWithoutBase.length === 1 ? "negozio senza" : "negozi senza"} aperture base esclusi dal grafico.
                      </span>
                    )}
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          {/* Tabella classifica ordinabile */}
          <Card data-testid="card-saturation-ranking">
            <CardHeader className="pb-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">Classifica saturazione</CardTitle>
                  <CardDescription className="text-xs mt-0.5">
                    Clicca sulle intestazioni di colonna per ordinare o su una riga per espandere il dettaglio clienti.
                  </CardDescription>
                </div>
                {quadrantFilter !== "all" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setQuadrantFilter("all")}
                    data-testid="button-saturation-clear-quadrant"
                  >
                    <X className="h-3.5 w-3.5 mr-1" />
                    Filtro: {CJ_SATURATION_QUADRANT_META[quadrantFilter].label}
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {rankedGroups.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  Nessun elemento in questo quadrante.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-8"></TableHead>
                      <TableHead aria-sort={sortKey === "label" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 font-medium hover:text-foreground"
                          onClick={() => toggleSort("label")}
                          data-testid="button-saturation-sort-label"
                        >
                          {entityColLabel}
                          {renderSortIcon("label")}
                        </button>
                      </TableHead>
                      <TableHead>Profilo</TableHead>
                      <TableHead className="text-right" aria-sort={sortKey === "simAttivate" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                        <button
                          type="button"
                          className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                          onClick={() => toggleSort("simAttivate")}
                          data-testid="button-saturation-sort-simAttivate"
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
                          data-testid="button-saturation-sort-clienti"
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
                          data-testid="button-saturation-sort-conProdotti"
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
                          data-testid="button-saturation-sort-fatturato"
                        >
                          Stimato
                          {renderSortIcon("fatturato")}
                        </button>
                      </TableHead>
                      <TableHead className="text-right" aria-sort={sortKey === "potenziale" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                        <button
                          type="button"
                          className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                          onClick={() => toggleSort("potenziale")}
                          data-testid="button-saturation-sort-potenziale"
                        >
                          Potenziale
                          {renderSortIcon("potenziale")}
                        </button>
                      </TableHead>
                      <TableHead className="text-right min-w-[160px]" aria-sort={sortKey === "saturazionePotenzialePct" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
                        <button
                          type="button"
                          className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                          onClick={() => toggleSort("saturazionePotenzialePct")}
                          data-testid="button-saturation-sort-saturazionePotenzialePct"
                        >
                          Saturazione
                          {renderSortIcon("saturazionePotenzialePct")}
                        </button>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rankedGroups.map((g) => {
                      const quadrant = quadrantByKey.get(g.key);
                      const satPct = g.saturazionePotenzialePct;
                      const barWidth = satPct == null ? 0 : Math.min(100, Math.max(0, satPct));
                      const isOpen = expanded === g.key;
                      const rows = activeDetail.get(g.key) ?? [];
                      return (
                        <Fragment key={g.key}>
                          <TableRow
                            className="cursor-pointer"
                            onClick={() => setExpanded(isOpen ? null : g.key)}
                            data-testid={`row-saturation-${g.key}`}
                          >
                            <TableCell className="pr-0 text-muted-foreground">
                              {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                            </TableCell>
                            <TableCell className="font-medium" data-testid={`text-saturation-label-${g.key}`}>
                              {g.label}
                            </TableCell>
                            <TableCell>
                              {quadrant ? (
                                <Badge
                                  variant="outline"
                                  className={`text-[11px] font-medium ${QUADRANT_COLORS[quadrant].badge}`}
                                  data-testid={`badge-saturation-quadrant-${g.key}`}
                                >
                                  {CJ_SATURATION_QUADRANT_META[quadrant].label}
                                </Badge>
                              ) : (
                                <span
                                  className="text-xs text-muted-foreground"
                                  data-testid={`badge-saturation-quadrant-${g.key}`}
                                >
                                  Senza aperture base
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{g.simAttivate}</TableCell>
                            <TableCell className="text-right tabular-nums">{g.clienti}</TableCell>
                            <TableCell className="text-right tabular-nums">{g.conProdotti}</TableCell>
                            <TableCell className="text-right tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                              {fmtEuro(g.fatturato)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums text-amber-600 dark:text-amber-400">
                              {fmtEuro(g.potenziale)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums" data-testid={`text-saturation-pct-${g.key}`}>
                              {satPct == null ? (
                                <span className="text-muted-foreground">—</span>
                              ) : (
                                <div className="flex flex-col items-end gap-1">
                                  <div className="flex items-baseline gap-2">
                                    <span className="font-semibold">{fmtPct(satPct)}</span>
                                    <span className="text-[10px] text-muted-foreground">
                                      {fmtEuroZero(g.gettoneBase)} / {fmtEuroZero(g.potenzialeBaseTotale)}
                                    </span>
                                  </div>
                                  <div className="h-1.5 w-28 rounded-full bg-muted overflow-hidden">
                                    <div
                                      className={`h-full rounded-full ${quadrant ? QUADRANT_COLORS[quadrant].bar : "bg-primary"}`}
                                      style={{ width: `${barWidth}%` }}
                                      data-testid={`bar-saturation-${g.key}`}
                                    />
                                  </div>
                                </div>
                              )}
                            </TableCell>
                          </TableRow>
                          {isOpen && (() => {
                            const pdvAddettiRaw = entityDim === "negozio" ? (pdvAddettiGroups?.get(g.key) ?? []) : [];
                            const pdvAddetti = pdvAddettiRaw.length > 0
                              ? sortGettoneGroups(pdvAddettiRaw, pdvAddettoSortKey, pdvAddettoSortDir)
                              : [];
                            return (
                            <TableRow data-testid={`detail-saturation-${g.key}`}>
                              <TableCell colSpan={9} className="bg-muted/40 p-0">
                                <div className="px-4 py-3 space-y-4">
                                  <p className="text-xs font-medium text-muted-foreground">
                                    {entityDim === "negozio"
                                      ? `${g.clienti} ${g.clienti === 1 ? "cliente" : "clienti"} con SIM attiva venduta qui · ${g.extraCoppie} ${g.extraCoppie === 1 ? "coppia extra" : "coppie extra"} vendute qui`
                                      : `${g.clienti} ${g.clienti === 1 ? "cliente attivo" : "clienti attivi"} nella CJ · saturazione cross-sell per SIM`}
                                  </p>
                                  {entityDim === "negozio" && pdvAddetti.length > 0 && (
                                    <div
                                      className="rounded-lg border border-border bg-card overflow-hidden"
                                      data-testid={`detail-saturation-pdv-addetti-${g.key}`}
                                    >
                                      <div className="px-3 py-2 border-b border-border bg-muted/30 flex flex-wrap items-center justify-between gap-2">
                                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                                          <Users className="h-3.5 w-3.5 text-muted-foreground" />
                                          Classifica addetti del negozio ({pdvAddetti.length})
                                        </span>
                                        <span className="text-[11px] text-muted-foreground">
                                          Clicca sulle intestazioni per confrontare saturazione, stimato e potenziale
                                        </span>
                                      </div>
                                      <Table>
                                        <TableHeader>
                                          <TableRow>
                                            <TableHead className="w-10 text-center">#</TableHead>
                                            <TableHead aria-sort={pdvAddettoSortKey === "label" ? (pdvAddettoSortDir === "asc" ? "ascending" : "descending") : "none"}>
                                              <button
                                                type="button"
                                                className="inline-flex items-center gap-1 font-medium hover:text-foreground"
                                                onClick={() => togglePdvAddettoSort("label")}
                                                data-testid="button-saturation-pdv-addetto-sort-label"
                                              >
                                                Addetto
                                                {renderPdvAddettoSortIcon("label")}
                                              </button>
                                            </TableHead>
                                            <TableHead className="text-right" aria-sort={pdvAddettoSortKey === "simAttivate" ? (pdvAddettoSortDir === "asc" ? "ascending" : "descending") : "none"}>
                                              <button
                                                type="button"
                                                className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                                                onClick={() => togglePdvAddettoSort("simAttivate")}
                                                data-testid="button-saturation-pdv-addetto-sort-simAttivate"
                                              >
                                                SIM
                                                {renderPdvAddettoSortIcon("simAttivate")}
                                              </button>
                                            </TableHead>
                                            <TableHead className="text-right" aria-sort={pdvAddettoSortKey === "clienti" ? (pdvAddettoSortDir === "asc" ? "ascending" : "descending") : "none"}>
                                              <button
                                                type="button"
                                                className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                                                onClick={() => togglePdvAddettoSort("clienti")}
                                                data-testid="button-saturation-pdv-addetto-sort-clienti"
                                              >
                                                Clienti
                                                {renderPdvAddettoSortIcon("clienti")}
                                              </button>
                                            </TableHead>
                                            <TableHead className="text-right" aria-sort={pdvAddettoSortKey === "conProdotti" ? (pdvAddettoSortDir === "asc" ? "ascending" : "descending") : "none"}>
                                              <button
                                                type="button"
                                                className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                                                onClick={() => togglePdvAddettoSort("conProdotti")}
                                                data-testid="button-saturation-pdv-addetto-sort-conProdotti"
                                              >
                                                +prodotti
                                                {renderPdvAddettoSortIcon("conProdotti")}
                                              </button>
                                            </TableHead>
                                            <TableHead className="text-right" aria-sort={pdvAddettoSortKey === "fatturato" ? (pdvAddettoSortDir === "asc" ? "ascending" : "descending") : "none"}>
                                              <button
                                                type="button"
                                                className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                                                onClick={() => togglePdvAddettoSort("fatturato")}
                                                data-testid="button-saturation-pdv-addetto-sort-fatturato"
                                              >
                                                Stimato
                                                {renderPdvAddettoSortIcon("fatturato")}
                                              </button>
                                            </TableHead>
                                            <TableHead className="text-right" aria-sort={pdvAddettoSortKey === "potenziale" ? (pdvAddettoSortDir === "asc" ? "ascending" : "descending") : "none"}>
                                              <button
                                                type="button"
                                                className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                                                onClick={() => togglePdvAddettoSort("potenziale")}
                                                data-testid="button-saturation-pdv-addetto-sort-potenziale"
                                              >
                                                Potenziale
                                                {renderPdvAddettoSortIcon("potenziale")}
                                              </button>
                                            </TableHead>
                                            <TableHead className="text-right min-w-[150px]" aria-sort={pdvAddettoSortKey === "saturazionePotenzialePct" ? (pdvAddettoSortDir === "asc" ? "ascending" : "descending") : "none"}>
                                              <button
                                                type="button"
                                                className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground ml-auto"
                                                onClick={() => togglePdvAddettoSort("saturazionePotenzialePct")}
                                                data-testid="button-saturation-pdv-addetto-sort-saturazionePotenzialePct"
                                              >
                                                Saturazione
                                                {renderPdvAddettoSortIcon("saturazionePotenzialePct")}
                                              </button>
                                            </TableHead>
                                          </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                          {pdvAddetti.map((a, idx) => {
                                            const aSat = a.saturazionePotenzialePct;
                                            const aBar = aSat == null ? 0 : Math.min(100, Math.max(0, aSat));
                                            return (
                                              <TableRow
                                                key={a.key}
                                                data-testid={`pdv-addetto-saturation-row-${g.key}-${a.key}`}
                                              >
                                                <TableCell className="text-center text-xs text-muted-foreground tabular-nums font-medium">
                                                  {idx + 1}
                                                </TableCell>
                                                <TableCell className="font-medium">{a.label}</TableCell>
                                                <TableCell className="text-right tabular-nums">{a.simAttivate}</TableCell>
                                                <TableCell className="text-right tabular-nums">{a.clienti}</TableCell>
                                                <TableCell className="text-right tabular-nums">{a.conProdotti}</TableCell>
                                                <TableCell className="text-right tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                                                  {fmtEuro(a.fatturato)}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-amber-600 dark:text-amber-400">
                                                  {fmtEuro(a.potenziale)}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums">
                                                  {aSat == null ? (
                                                    <span className="text-muted-foreground">—</span>
                                                  ) : (
                                                    <div className="flex flex-col items-end gap-1">
                                                      <div className="flex items-baseline gap-2">
                                                        <span className="font-semibold">{fmtPct(aSat)}</span>
                                                        <span className="text-[10px] text-muted-foreground">
                                                          {fmtEuroZero(a.gettoneBase)} / {fmtEuroZero(a.potenzialeBaseTotale)}
                                                        </span>
                                                      </div>
                                                      <div className="h-1.5 w-24 rounded-full bg-muted overflow-hidden">
                                                        <div
                                                          className="h-full rounded-full bg-primary"
                                                          style={{ width: `${aBar}%` }}
                                                        />
                                                      </div>
                                                    </div>
                                                  )}
                                                </TableCell>
                                              </TableRow>
                                            );
                                          })}
                                        </TableBody>
                                      </Table>
                                    </div>
                                  )}
                                  <div>
                                    {entityDim === "negozio" && (
                                      <p className="text-xs font-semibold text-foreground mb-1.5">
                                        Dettaglio clienti ({rows.length})
                                      </p>
                                    )}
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
                                          <TableRow key={r.journeyId} data-testid={`detail-saturation-sim-${r.journeyId}`}>
                                            <TableCell className="font-medium">
                                              <button
                                                type="button"
                                                className="text-left text-primary hover:underline"
                                                onClick={() => onOpenJourney(r.journeyId)}
                                                data-testid={`button-saturation-open-${r.journeyId}`}
                                              >
                                                <span data-testid={`text-saturation-sim-cliente-${r.journeyId}`}>
                                                  {r.cliente || "Senza nominativo"}
                                                </span>
                                              </button>
                                            </TableCell>
                                            <TableCell className="text-right tabular-nums">
                                              {r.simAttive}
                                            </TableCell>
                                            <TableCell className="text-right tabular-nums" data-testid={`text-saturation-sim-piste-${r.journeyId}`}>
                                              {r.pisteAttive}/{CJ_MAX_PISTE}
                                            </TableCell>
                                            <TableCell className="text-right tabular-nums font-semibold" data-testid={`text-saturation-sim-saturazione-${r.journeyId}`}>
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
                                </div>
                              </TableCell>
                            </TableRow>
                            );
                          })()}
                        </Fragment>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
