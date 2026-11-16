/** Product filters select customers, never truncate their journey/KPIs. */
export interface CjProductFilters {
  categorie?: string[];
  tipologie?: string[];
  etichette?: string[];
  canoni?: string[];
}

export interface CjProductRow {
  journeyId: string;
  categoria?: string | null;
  tipologia?: string | null;
  descrizione?: string | null;
  canone?: string | null;
}

export const EMPTY_CJ_PRODUCT_FILTERS: CjProductFilters = {};

/** Canonical decimal amount; missing/invalid values must not become zero. */
export function cjCanoneValue(value: string | null | undefined): string | null {
  if (value == null) return null;
  let text = value.trim().replace(/€/g, "").replace(/\s/g, "");
  if (!text) return null;
  if (text.includes(",") && text.includes(".")) {
    text = text.lastIndexOf(",") > text.lastIndexOf(".")
      ? text.replace(/\./g, "").replace(",", ".")
      : text.replace(/,/g, "");
  } else {
    text = text.replace(",", ".");
  }
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const amount = Number(text);
  return Number.isFinite(amount) ? amount.toFixed(2) : null;
}

export function cjCanoneLabel(value: string): string {
  return new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" }).format(Number(value));
}

export function isCjProductFilterActive(filters: CjProductFilters): boolean {
  return [filters.categorie, filters.tipologie, filters.etichette, filters.canoni]
    .some(values => !!values?.length);
}

export function matchesCjProductFilters(row: CjProductRow, filters: CjProductFilters): boolean {
  const matches = (values: string[] | undefined, value: string | null | undefined) =>
    !values?.length || (value != null && values.includes(value.trim()));
  return matches(filters.categorie, row.categoria)
    && matches(filters.tipologie, row.tipologia)
    && matches(filters.etichette, row.descrizione)
    && matches(filters.canoni, cjCanoneValue(row.canone));
}

/** OR within each field; AND across fields on the SAME sold article. */
export function cjProductJourneyIds(rows: CjProductRow[], filters: CjProductFilters): Set<string> | null {
  if (!isCjProductFilterActive(filters)) return null;
  return new Set(rows.filter(row => matchesCjProductFilters(row, filters)).map(row => row.journeyId));
}

export function cjProductFilterOptions(rows: CjProductRow[]) {
  const options = (field: "categoria" | "tipologia" | "descrizione") =>
    [...new Set(rows.map(row => row[field]?.trim()).filter((v): v is string => !!v))]
      .sort((a, b) => a.localeCompare(b, "it"))
      .map(value => ({ value, label: value }));
  return {
    categorie: options("categoria"),
    tipologie: options("tipologia"),
    etichette: options("descrizione"),
    canoni: [...new Set(rows.map(row => cjCanoneValue(row.canone)).filter((v): v is string => v != null))]
      .sort((a, b) => Number(a) - Number(b))
      .map(value => ({ value, label: cjCanoneLabel(value) })),
  };
}
