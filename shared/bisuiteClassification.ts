import { categorizeCanvassArticle, type CanvassIndex } from './canvassMapping';
export type { CanvassIndex } from './canvassMapping';
import { resolveCanvassKpiTarget, type CanvassKpiRule } from './canvassKpiRules';

export type ArticleType = 'canvass' | 'prodotti' | 'servizi';

export type PistaCanvass =
  | 'mobile'
  | 'fisso'
  | 'cb'
  | 'iva'
  | 'assicurazioni'
  | 'protecta'
  | 'energia'
  // Piste Vodafone/Fastweb (Task #527) — conteggio pezzi, senza premi/obiettivi.
  | 'luce'
  | 'gas'
  | 'iva_mobile'
  | 'iva_wireline'
  | 'vas';

/**
 * Piste specifiche del modello gara Vodafone/Fastweb (Task #527).
 * Dal Task #528 sono configurabili con obiettivi/soglie/premi in
 * Configurazione Gara (blocchi vfPisteConfig / vfPisteRSConfig); senza
 * config restano a solo conteggio pezzi (comportamento invariato).
 */
export const VF_COUNT_ONLY_PISTAS: readonly PistaCanvass[] = [
  'luce',
  'gas',
  'iva_mobile',
  'iva_wireline',
  'vas',
] as const;

/** Alias leggibile post-Task #528: le piste VF non sono più "solo conteggio". */
export const VF_PISTAS = VF_COUNT_ONLY_PISTAS;

/** Chiave di una pista Vodafone/Fastweb. */
export type VfPistaKey = 'luce' | 'gas' | 'iva_mobile' | 'iva_wireline' | 'vas';

/**
 * Task #527 — piste WindTre-only: non devono comparire nel modello gara
 * Vodafone/Fastweb (né in config, né in dashboard/report/export VF).
 */
export const WINDTRE_ONLY_PISTAS: readonly PistaCanvass[] = [
  'assicurazioni',
  'protecta',
  'energia',
] as const;

/**
 * Task #534 — tassonomia unica delle piste della pagina Vendite BiSuite per
 * modello brand. Grafico "Andamento KPI", Tabella PDV × Pista (Pezzi) e i
 * relativi export DEVONO consumare questi elenchi (mai duplicare le liste
 * nei componenti): stesso ordine, stesse piste, stessi totali.
 */
export const VENDITE_PISTE_WINDTRE: readonly PistaCanvass[] = [
  'mobile',
  'fisso',
  'energia',
  'assicurazioni',
  'protecta',
] as const;

/**
 * Nel filtro Vendite WindTre restano disponibili anche CB e P.IVA, che sono
 * elementi storici WindTre mostrati come KPI extra. Le piste VF dedicate
 * (luce/gas/iva_mobile/iva_wireline/vas) non devono mai comparire.
 */
export const VENDITE_FILTER_PISTE_WINDTRE: readonly PistaCanvass[] = [
  'mobile',
  'fisso',
  'cb',
  'iva',
  'assicurazioni',
  'protecta',
  'energia',
] as const;

/** Piste Vendite del modello Vodafone/Fastweb: NIENTE energia/assicurazioni/
 * protecta/iva generica — energia è divisa in luce+gas, la P.IVA in
 * iva_mobile/iva_wireline/vas, e CB è una pista di prima classe. */
export const VENDITE_PISTE_VF: readonly PistaCanvass[] = [
  'mobile',
  'fisso',
  'cb',
  'luce',
  'gas',
  'iva_mobile',
  'iva_wireline',
  'vas',
] as const;

/** Elenco piste della Tabella PDV × Pista (Pezzi) per il modello attivo. */
export function venditePisteForModel(isVfOrg: boolean): readonly PistaCanvass[] {
  return isVfOrg ? VENDITE_PISTE_VF : VENDITE_PISTE_WINDTRE;
}

/** Piste ammesse nel selettore della pagina Vendite per il modello attivo. */
export function venditeFilterPisteForModel(isVfOrg: boolean): readonly PistaCanvass[] {
  return isVfOrg ? VENDITE_PISTE_VF : VENDITE_FILTER_PISTE_WINDTRE;
}

/** Serie pista del grafico "Andamento KPI nel periodo" (WindTre storico:
 * 4 piste, senza protecta; VF: tutte le piste del modello). */
export const TREND_PISTE_WINDTRE: readonly PistaCanvass[] = [
  'mobile',
  'fisso',
  'energia',
  'assicurazioni',
] as const;

export function trendPisteForModel(isVfOrg: boolean): readonly PistaCanvass[] {
  return isVfOrg ? VENDITE_PISTE_VF : TREND_PISTE_WINDTRE;
}

/** KPI extra del grafico (serie oltre le piste). Per VF niente IVA generica
 * (spaccata in piste dedicate) né CB extra (è già una pista). */
export type TrendExtraKey = 'iva' | 'cb' | 'telefoni';
export const TREND_EXTRA_WINDTRE: readonly TrendExtraKey[] = ['iva', 'cb', 'telefoni'] as const;
export const TREND_EXTRA_VF: readonly TrendExtraKey[] = ['telefoni'] as const;

export function trendExtraForModel(isVfOrg: boolean): readonly TrendExtraKey[] {
  return isVfOrg ? TREND_EXTRA_VF : TREND_EXTRA_WINDTRE;
}

/** Colonne extra della Tabella PDV × Pista (Pezzi) per modello: per VF
 * cadono IVA (piste dedicate) e CB (colonna pista), restano Telefoni e €. */
export type PezziExtraColKey = 'iva' | 'cb' | 'telefoni' | 'accEuro' | 'srvEuro';
export const PEZZI_EXTRA_COL_KEYS_WINDTRE: readonly PezziExtraColKey[] = ['iva', 'cb', 'telefoni', 'accEuro', 'srvEuro'] as const;
export const PEZZI_EXTRA_COL_KEYS_VF: readonly PezziExtraColKey[] = ['telefoni', 'accEuro', 'srvEuro'] as const;

export function pezziExtraColKeysForModel(isVfOrg: boolean): readonly PezziExtraColKey[] {
  return isVfOrg ? PEZZI_EXTRA_COL_KEYS_VF : PEZZI_EXTRA_COL_KEYS_WINDTRE;
}

export interface CategoryClassification {
  type: ArticleType;
  pista?: PistaCanvass;
  excludedFromPiste?: boolean;
}

const EXCLUDED_CATEGORIES = new Set(['ARROTONDAMENTO']);

const CATEGORY_MAP: Record<string, CategoryClassification> = {
  'UNTIED': { type: 'canvass', pista: 'mobile' },
  'TIED CF': { type: 'canvass', pista: 'mobile' },
  'TIED IVA': { type: 'canvass', pista: 'mobile' },
  'ALTRE GA': { type: 'canvass', pista: 'mobile' },
  'ADD-ON GA': { type: 'canvass', pista: 'mobile' },
  'VERY MOBILE': { type: 'canvass', pista: 'mobile' },

  'ADSL/FIBRA/FWA CF': { type: 'canvass', pista: 'fisso' },
  'ADSL/FIBRA/FWA IVA': { type: 'canvass', pista: 'fisso' },
  'FISSO VOCE': { type: 'canvass', pista: 'fisso' },
  'ADD-ON FISSI': { type: 'canvass', pista: 'fisso' },

  // MIA/RIVINCOLO restano le categorie CB esplicite. Le categorie di
  // migrazione sono promosse a CB in classifyArticle, con le eccezioni
  // descrittive applicate prima del conteggio; gli altri eventi CB restano
  // canvass senza contribuire ai pezzi CB.
  'RIVINCOLO': { type: 'canvass', pista: 'cb' },
  'MIA UNTIED': { type: 'canvass', pista: 'cb' },
  'MIA TIED': { type: 'canvass', pista: 'cb' },
  'WINDTRE SECURITY PRO CB': { type: 'canvass' },
  'ALTRI EVENTI CB': { type: 'canvass' },
  'ADD-ON CB': { type: 'canvass' },
  'MIGRAZIONE EXTRA TRAMITE ASK': { type: 'canvass' },

  'ASSICURAZIONI': { type: 'canvass', pista: 'assicurazioni' },
  'ASSICURAZIONI BUSINESS PRO': { type: 'canvass', pista: 'assicurazioni' },
  'WINDTRE SECURITY PRO GA': { type: 'canvass', pista: 'assicurazioni' },

  'ALLARMI': { type: 'canvass', pista: 'protecta' },

  'ENERGIA W3': { type: 'canvass', pista: 'energia' },
  'ACEA ENERGIA': { type: 'canvass', pista: 'energia' },

  'TELEFONIA': { type: 'prodotti' },
  'MODEM/ROUTER': { type: 'prodotti' },
  'SMART DEVICE': { type: 'prodotti' },
  'INTERNET DEVICE': { type: 'prodotti' },
  'SIM': { type: 'prodotti' },
  'RICARICHE': { type: 'prodotti' },
  'ACCESSORI': { type: 'prodotti' },
  'GARANZIE': { type: 'prodotti' },
  'RICAMBI': { type: 'prodotti' },
  'RICAMBI PC': { type: 'prodotti' },
  'DEPOSITO CAUZIONALE': { type: 'prodotti' },
  'COSTO ATTIVAZIONE': { type: 'prodotti' },
  'EPAY': { type: 'prodotti' },
  'OPZIONI': { type: 'prodotti' },
  'GARANTEASY': { type: 'servizi' },
  'DEMO TELEFONIA WIND3': { type: 'prodotti' },
  'TELEFONIA TRADE-IN': { type: 'prodotti' },
  'ALTRO': { type: 'prodotti' },

  'SPEDIZIONE': { type: 'servizi' },
  'ASSISTENZA': { type: 'servizi' },
};

export function classifyCategory(categoryName: string): CategoryClassification | null {
  const key = categoryName.toUpperCase().trim();
  return CATEGORY_MAP[key] || null;
}

const CB_MIGRATION_EXCLUSIONS = [
  "MIGRAZIONE BUSINESS 1928",
  "RICHIESTA INSERIMENTO MIGRAZIONE SU TOOL ASK",
] as const;

function normalizeCbMigrationText(value: string): string {
  return value.normalize("NFKC").toUpperCase().replace(/\s+/g, " ").trim();
}

function containsMigration(value: string): boolean {
  return /\bMIGRAZION[EI]\b/.test(normalizeCbMigrationText(value));
}

/** True for BiSuite categories or types that identify a migration. */
export function isCbMigration(categoriaNome: string, tipologiaNome = ""): boolean {
  return containsMigration(categoriaNome) || containsMigration(tipologiaNome);
}

/** Exact excluded migration labels are ignored wherever BiSuite stores them. */
export function isExcludedCbMigration(
  categoriaNome: string,
  tipologiaNome = "",
  descrizione = "",
): boolean {
  const fields = [categoriaNome, tipologiaNome, descrizione].map(normalizeCbMigrationText);
  if (!fields.some(containsMigration)) return false;
  return CB_MIGRATION_EXCLUSIONS.some((excluded) => {
    const normalizedExcluded = normalizeCbMigrationText(excluded);
    return fields.some((field) => field === normalizedExcluded);
  });
}

/**
 * Task #317 — mappa la pista "libera" del listino canvass Vodafone/Fastweb
 * (es. "PISTA MOBILE", "PISTA IVA", "ENERGIA FASTWEB") sulla PistaCanvass
 * usata dalla UI di Vendite BiSuite. Ritorna undefined se non riconosciuta
 * (l'articolo resta comunque "canvass", solo senza chip pista).
 */
export function pistaFromCanvassListino(pista: string): PistaCanvass | undefined {
  const p = (pista || '').toUpperCase();
  if (/\bIVA\b/.test(p)) return 'iva';
  if (p.includes('MOBILE')) return 'mobile';
  if (p.includes('FISSO')) return 'fisso';
  if (p.includes('CB')) return 'cb';
  if (p.includes('ENERGIA')) return 'energia';
  if (p.includes('VERISURE') || p.includes('ALLARM')) return 'protecta';
  if (p.includes('ASSICURA')) return 'assicurazioni';
  return undefined;
}

/** Forma minima del match listino necessaria alla risoluzione fine pista. */
export interface CanvassMatchLike {
  pista: string;
  categoria: string;
  tipologia: string;
  nomeEtichetta?: string;
}

/**
 * Task #527 — risoluzione FINE della pista VF dal match listino
 * (pista + categoria + tipologia), deterministica e fail-closed:
 *  - PISTA IVA + categoria "IVA VOCE"            → iva_mobile;
 *  - PISTA IVA + categoria "IVA RETE FISSA"      → iva_wireline;
 *  - PISTA IVA + Soluzioni Digitali / Easy Rent  → vas;
 *  - ENERGIA … + tipologia LUCE                  → luce;
 *  - ENERGIA … + tipologia GAS                   → gas;
 *  - ogni altra combinazione ricade sulla pista generica del listino
 *    (`iva`/`energia`/…): MAI attribuita a una sottopista per supposizione.
 */
export function pistaFromCanvassMatch(match: CanvassMatchLike): PistaCanvass | undefined {
  const pista = (match.pista || '').toUpperCase();
  const cat = (match.categoria || '').toUpperCase();
  const tip = (match.tipologia || '').toUpperCase();
  if (/\bIVA\b/.test(pista)) {
    if (cat.includes('IVA VOCE')) return 'iva_mobile';
    if (cat.includes('IVA RETE FISSA')) return 'iva_wireline';
    if (
      cat.includes('SOLUZIONI') || cat.includes('EASY RENT') ||
      tip.includes('SOLUZIONI DIGITALI') || tip.includes('EASY RENT')
    ) {
      return 'vas';
    }
    return 'iva';
  }
  if (pista.includes('ENERGIA')) {
    if (tip.includes('GAS')) return 'gas';
    if (tip.includes('LUCE')) return 'luce';
    return 'energia';
  }
  return pistaFromCanvassListino(match.pista);
}

/** Forma minima di articolo BiSuite per la classificazione brand-aware. */
export interface ClassifiableArticle {
  codice?: unknown;
  categoria?: { nome?: unknown } | null;
  tipologia?: { nome?: unknown } | null;
  descrizione?: unknown;
  dettaglio?: {
    domandeRisposte?: Array<{ domanda?: string; domandaTesto?: string; risposta?: string }>;
  } | null;
}

function normalizeVfUpsellingText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

const VF_UPSELLING_QUESTION_KEYS: Readonly<Record<string, string>> = {
  'RETE SICURA 2 0': 'rete-sicura-mobile',
  'RETE SICURA 2 0 CB': 'rete-sicura-mobile',
  'RETE SICURA FAMILY': 'rete-sicura-family',
  'RETE SICURA FAMILY CB': 'rete-sicura-family',
  'FASTWEB PROTECT': 'fastweb-protect',
  'VODAFONE CLUB GA': 'vodafone-club',
  'VODAFONE CLUB CB': 'vodafone-club',
  'FASTWEB UP PLUS': 'fastweb-up-plus',
  'ONE NUMBER': 'one-number',
  'VODAFONE ONE NUMBER GA E CB': 'one-number',
  'KASKO SMARTPHONE FACILE GA': 'kasko',
  'KASKO SMARTPHONE FACILE CB': 'kasko',
  'KASKO GA': 'kasko',
  'KASKO CB': 'kasko',
  'VODAFONE CLUB ABBINATE ALLA VENDITA DI UN TNP': 'vodafone-club-tnp',
  'VODAFONE CLUB PLUS GA': 'vodafone-club-plus',
  'VODAFONE CLUB PLUS CB': 'vodafone-club-plus',
  'TRADE IN DIGITALE': 'trade-in-digitale',
  'FORWARD TRADE IN': 'trade-in-digitale',
  'EXTENDER': 'wifi-extender',
  'SUPER WI FI EXTENDER 6 GA': 'wifi-extender',
  'SUPER WI FI EXTENDER 6 CB': 'wifi-extender',
  'VODAFONE SEVEN BOOSTER WI FI 7 GA': 'seven-booster',
  'VODAFONE SEVEN BOOSTER WI FI 7 CB': 'seven-booster',
  'FASTWEB SEVEN BOOSTER': 'seven-booster',
  'TRADE IN': 'trade-in',
  'TRADE IN CB': 'trade-in',
};

const VF_UPSELLING_OFFER_KEYS: Readonly<Record<string, string>> = {
  'RETE SICURA 2 0 GA': 'rete-sicura-mobile',
  'RETE SICURA 2 0 CB': 'rete-sicura-mobile',
  'RETE SICURA FAMILY GA': 'rete-sicura-family',
  'RETE SICURA FAMILY CB': 'rete-sicura-family',
  'FASTWEB PROTECT': 'fastweb-protect',
  'VODAFONE CLUB': 'vodafone-club',
  'VODAFONE CLUB GA': 'vodafone-club',
  'VODAFONE CLUB CB': 'vodafone-club',
  'FASTWEB UP PLUS': 'fastweb-up-plus',
  'ONE NUMBER GA CB': 'one-number',
  'VODAFONE ONE NUMBER GA E CB': 'one-number',
  'KASKO GA': 'kasko',
  'KASKO CB': 'kasko',
  'VODAFONE CLUB PLUS GA': 'vodafone-club-plus',
  'VODAFONE CLUB PLUS': 'vodafone-club-plus',
  'TRADE IN DIGITALE': 'trade-in-digitale',
  'SUPER WIFI EXTENDER IN CB': 'wifi-extender',
  'SUPER WI FI EXTENDER 6 GA': 'wifi-extender',
  'SUPER WI FI EXTENDER 6 CB': 'wifi-extender',
  'VODAFONE SEVEN BOOSTER WI FI 7 GA': 'seven-booster',
  'VODAFONE SEVEN BOOSTER WI FI 7 CB': 'seven-booster',
  'FASTWEB SEVEN BOOSTER': 'seven-booster',
  'TRADE IN': 'trade-in',
};

const VF_UPSELLING_SIGNAL_LABELS: Readonly<Record<string, string>> = {
  'rete-sicura-mobile': 'Rete Sicura 2.0',
  'rete-sicura-family': 'Rete Sicura Family',
  'fastweb-protect': 'Fastweb Protect',
  'vodafone-club': 'Vodafone Club',
  'fastweb-up-plus': 'Fastweb Up Plus',
  'one-number': 'One Number',
  'kasko': 'Kasko',
  'vodafone-club-tnp': 'Vodafone Club abbinata a TNP',
  'vodafone-club-plus': 'Vodafone Club Plus',
  'trade-in-digitale': 'Trade In Digitale',
  'wifi-extender': 'Wi-Fi Extender',
  'seven-booster': 'Seven Booster Wi-Fi',
  'trade-in': 'Trade In',
};

export interface VfUpsellingSignal {
  key: string;
  label: string;
}

function vfUpsellingOfferKey(label: string): string | undefined {
  const normalized = normalizeVfUpsellingText(label);
  return VF_UPSELLING_OFFER_KEYS[normalized];
}

function isAffirmativeVfUpsellingAnswer(value: unknown): boolean {
  const normalized = normalizeVfUpsellingText(value);
  return normalized === 'SI' || normalized === 'YES' || normalized === 'TRUE' || normalized === '1';
}

function isVfTnpInCbArticle(
  article: ClassifiableArticle,
  match?: CanvassMatchLike | null,
): boolean {
  const identityFields = [
    match?.nomeEtichetta,
    match?.categoria,
    match?.tipologia,
    article.categoria?.nome,
    article.tipologia?.nome,
  ];
  return identityFields.some((value) => {
    const normalized = normalizeVfUpsellingText(value);
    return normalized === 'TNP IN CB'
      || normalized.startsWith('SOLO TNP IN CB')
      || (normalized.startsWith('SOLO TNP ') && normalized.endsWith(' IN CB'))
      || normalized.endsWith(' TNP IN CB');
  });
}

/**
 * Volumi Upselling Vodafone/Fastweb: esclusivamente le voci del prospetto
 * commerciale. Ogni risposta affermativa ammessa vale un volume; la stessa
 * voce presente sia nell'etichetta dell'offerta sia nelle domande è deduplicata.
 */
export function getVfUpsellingSignals(
  article: ClassifiableArticle,
  match?: CanvassMatchLike | null,
): VfUpsellingSignal[] {
  // I TNP venduti in CB sono prodotti, non Upselling. L'esclusione vale per
  // l'intero articolo, anche se contiene risposte normalmente ammesse.
  if (isVfTnpInCbArticle(article, match)) return [];

  const signals = new Set<string>();
  const offerKey = vfUpsellingOfferKey(match?.nomeEtichetta ?? '');
  if (offerKey) signals.add(offerKey);
  for (const dr of article.dettaglio?.domandeRisposte ?? []) {
    if (!isAffirmativeVfUpsellingAnswer(dr.risposta)) continue;
    const question = normalizeVfUpsellingText(dr.domandaTesto ?? dr.domanda);
    const key = VF_UPSELLING_QUESTION_KEYS[question];
    if (key) signals.add(key);
  }
  return Array.from(signals, (key) => ({
    key,
    label: VF_UPSELLING_SIGNAL_LABELS[key] ?? key,
  }));
}

export function countVfUpsellingVolumes(
  article: ClassifiableArticle,
  match?: CanvassMatchLike | null,
): number {
  return getVfUpsellingSignals(article, match).length;
}

/**
 * Classificatore brand-aware (Task #317): se è disponibile l'indice del
 * listino canvass Vodafone/Fastweb (org con brand VF), prova prima il match
 * canvass (codice → offerId → categoria/tipologia); se combacia, l'articolo
 * è "canvass" con la pista derivata dal listino. Altrimenti ricade sulla
 * mappa categorie WindTre (comportamento invariato per org WindTre/senza
 * brand VF, dove canvassIndex è null/undefined).
 */
export function classifyArticle(
  article: ClassifiableArticle,
  canvassIndex?: CanvassIndex | null,
  kpiRules?: CanvassKpiRule[] | null,
): CategoryClassification | null {
  const categoriaNome = String(article.categoria?.nome ?? "").trim();
  const tipologiaNome = String(article.tipologia?.nome ?? "").trim();
  const descrizione = String(article.descrizione ?? "").trim();
  // Garanteasy è un servizio anche per le organizzazioni con listino VF:
  // il match canvass non deve trasformarlo in un pezzo di pista.
  if (categoriaNome.toUpperCase() === 'GARANTEASY') {
    return { type: 'servizi' };
  }
  if (canvassIndex) {
    const match = categorizeCanvassArticle(article, canvassIndex);
    const upsellingVolumes = countVfUpsellingVolumes(article, match);
    // Regole KPI per-org (solo org VF, dove esiste il canvassIndex): la prima
    // regola abilitata che matcha vince SULLA classificazione automatica.
    // Target 'escludi' = l'articolo non conta in nessuna pista KPI.
    const target = resolveCanvassKpiTarget(article, kpiRules);
    if (target === 'escludi') {
      if (match) return { type: 'canvass', excludedFromPiste: true };
        const fallback = classifyCategory(categoriaNome);
      return fallback ? { type: fallback.type, excludedFromPiste: true } : null;
    }
    if (target) {
      if (target === 'cb' && upsellingVolumes === 0) {
        return match ? { type: 'canvass' } : { type: classifyCategory(String(article.categoria?.nome ?? '').trim())?.type ?? 'canvass' };
      }
      return { type: 'canvass', pista: target };
    }
    if (match) {
      const pista = pistaFromCanvassMatch(match);
      return { type: 'canvass', pista: pista === 'cb' && upsellingVolumes === 0 ? undefined : pista };
    }
  }
  if (isCbMigration(categoriaNome, tipologiaNome)) {
    return isExcludedCbMigration(categoriaNome, tipologiaNome, descrizione)
      ? { type: 'canvass' }
      : { type: 'canvass', pista: 'cb' };
  }
  const fallback = classifyCategory(categoriaNome);
  if (fallback?.pista === 'cb' && isExcludedCbMigration(categoriaNome, tipologiaNome, descrizione)) {
    return { ...fallback, pista: undefined };
  }
  return fallback;
}

/** Sottotipo informativo del Canvass Mobile VF, non una nuova SIM Gara.
 * Usa il match del listino (anche per codice), non la sola descrizione libera. */
export function isFastwebMobileRecharge(
  article: ClassifiableArticle,
  canvassIndex?: CanvassIndex | null,
  classification?: CategoryClassification | null,
): boolean {
  if (!canvassIndex || classification?.type !== 'canvass' || classification.pista !== 'mobile' || classification.excludedFromPiste) return false;
  const match = categorizeCanvassArticle(article, canvassIndex);
  return match?.brand === 'fastweb'
    && pistaFromCanvassMatch(match) === 'mobile'
    && match.categoria.trim().toUpperCase() === 'MOBILE FASTWEB'
    && /^RICARICA (PURA|AUTOMATICA)$/.test(match.tipologia.trim().toUpperCase());
}

export const PISTA_CANVASS_LABELS: Record<PistaCanvass, string> = {
  mobile: 'Mobile',
  fisso: 'Fisso',
  cb: 'CB',
  iva: 'P.IVA',
  assicurazioni: 'Assicurazioni',
  protecta: 'Windtre Protetti',
  energia: 'Energia',
  luce: 'Luce',
  gas: 'Gas',
  iva_mobile: 'IVA Mobile',
  iva_wireline: 'IVA Wireline',
  vas: 'VAS',
};

/**
 * Label piste per le org con brand Vodafone/Fastweb: lì "Windtre Protetti"
 * non esiste — si prendono lead per Verisure. Le altre piste restano uguali.
 */
export const PISTA_CANVASS_LABELS_VF: Record<PistaCanvass, string> = {
  ...PISTA_CANVASS_LABELS,
  cb: 'Upselling',
  protecta: 'Verisure',
};

/** Restituisce le label piste corrette per il contesto (VF = Verisure). */
export function getPistaCanvassLabels(isVfOrg: boolean): Record<PistaCanvass, string> {
  return isVfOrg ? PISTA_CANVASS_LABELS_VF : PISTA_CANVASS_LABELS;
}

export const PISTA_CANVASS_COLORS: Record<PistaCanvass, string> = {
  mobile: 'bg-blue-500/10 text-blue-700 border-blue-500/20',
  fisso: 'bg-purple-500/10 text-purple-700 border-purple-500/20',
  cb: 'bg-amber-500/10 text-amber-700 border-amber-500/20',
  iva: 'bg-indigo-500/10 text-indigo-700 border-indigo-500/20',
  assicurazioni: 'bg-teal-500/10 text-teal-700 border-teal-500/20',
  protecta: 'bg-red-500/10 text-red-700 border-red-500/20',
  energia: 'bg-green-500/10 text-green-700 border-green-500/20',
  luce: 'bg-yellow-500/10 text-yellow-700 border-yellow-500/20',
  gas: 'bg-sky-500/10 text-sky-700 border-sky-500/20',
  iva_mobile: 'bg-violet-500/10 text-violet-700 border-violet-500/20',
  iva_wireline: 'bg-fuchsia-500/10 text-fuchsia-700 border-fuchsia-500/20',
  vas: 'bg-lime-500/10 text-lime-700 border-lime-500/20',
};

export const TYPE_LABELS: Record<ArticleType, string> = {
  canvass: 'Canvass',
  prodotti: 'Prodotti',
  servizi: 'Servizi',
};

export const TYPE_COLORS: Record<ArticleType, string> = {
  canvass: 'bg-orange-500/10 text-orange-700 border-orange-500/20',
  prodotti: 'bg-slate-500/10 text-slate-700 border-slate-500/20',
  servizi: 'bg-cyan-500/10 text-cyan-700 border-cyan-500/20',
};

export interface ClassifiedArticle {
  categoriaNome: string;
  tipologiaNome: string;
  descrizione: string;
  type: ArticleType;
  pista?: PistaCanvass;
  /** Ricarica Fastweb inclusa nel Canvass Mobile, mai una nuova SIM. */
  fastwebRecharge?: boolean;
  /** Contributi volumetrici per pista. Nel modello VF un'offerta base può
   * contribuire alla propria pista e a più voci Upselling selezionate. */
  pistaCounts?: Partial<Record<PistaCanvass, number>>;
  prezzo: number;
  /** Importo imponibile BiSuite (`dettaglio.importoImponibile`), 0 se assente.
   * Usato per gli importi Accessori/Servizi (parità con la Dashboard Gara). */
  importoImponibile: number;
  importoScontrino: number;
  importoFinanziato: number;
  importoCredito: number;
  /**
   * Flag ufficiale BiSuite (`dettaglio.scontrino`): 1 = articolo da
   * scontrinare (finisce nello scontrino fiscale), 0 = NON da
   * scontrinare. Da preferire al check `importoScontrino > 0` perché
   * BiSuite a volte popola `importoScontrino` anche per articoli con
   * `scontrino=0`, e viceversa lascia `importoScontrino=0` per articoli
   * con `scontrino=1` finanziati o a credito.
   */
  scontrinato: boolean;
  /** Coupon Caring (MIA TIED/UNTIED + tipologia COUPON CARING …): escluso
   * dai pezzi CB, conteggiato nel report dedicato. */
  couponCaring?: boolean;
  /** Assicurazione "Impianto OK" Luce/Gas: esclusa dalla pista Assicurazioni
   * e dai punti gara; vale solo come gettone extra dedicato. */
  impiantoOk?: boolean;
  /** Componenti commerciali che generano i volumi Upselling VF. Le etichette
   * descrivono il servizio venduto, non l'offerta base Mobile/Fisso. */
  upsellingSignals?: VfUpsellingSignal[];
  /** Solo pista Fisso: risposta SI alla domanda NETFLIX. */
  netflix?: boolean;
  /** Solo pista Mobile: SIM venduta con telefono incluso VAR / finanziato. */
  telefonoVar?: boolean;
  telefonoFinanziato?: boolean;
}

/** Informazioni "di cui" del Dettaglio Canvass, lette dalle risposte BiSuite. */
export function canvassAnswerFlags(
  pista: PistaCanvass | undefined,
  domande: Array<{ domanda?: string; domandaTesto?: string; risposta?: string }> | undefined,
): Pick<ClassifiedArticle, 'netflix' | 'telefonoVar' | 'telefonoFinanziato'> {
  if (pista !== 'fisso' && pista !== 'mobile') return {};
  const yes = (domande ?? [])
    .filter((d) => String(d.risposta ?? '').trim().toUpperCase() === 'SI')
    .map((d) => String(d.domandaTesto ?? d.domanda ?? '').trim().toUpperCase());
  if (pista === 'fisso') return { netflix: yes.includes('NETFLIX') || undefined };
  return {
    telefonoVar: yes.some((q) => q.startsWith('TELEFONO INCLUSO VAR')) || undefined,
    telefonoFinanziato: yes.some((q) =>
      /^TELEFONO INCLUSO (COMPASS|FINDOMESTIC|MULTI FINANZIAMENTO)|^TNP (COMPASS\/SMARTPHONE EASY|BUSINESS FINANZIAMENTO COMPASS)/.test(q),
    ) || undefined,
  };
}

export interface SaleClassification {
  articles: ClassifiedArticle[];
  countByType: Record<ArticleType, number>;
  amountByType: Record<ArticleType, number>;
  countByPista: Partial<Record<PistaCanvass, number>>;
  amountByPista: Partial<Record<PistaCanvass, number>>;
  hasCanvass: boolean;
  primaryPista: PistaCanvass | null;
  /** Coupon Caring: pezzi e importo (esclusi dai pezzi/importi pista CB). */
  couponCaring: { pezzi: number; importo: number };
  /** Impianto OK: gettoni extra esclusi dalla pista Assicurazioni. */
  impiantoOk: { pezzi: number; importo: number };
}

export function classifiedArticlePistaCounts(
  article: Pick<ClassifiedArticle, 'pista' | 'pistaCounts'>,
): Partial<Record<PistaCanvass, number>> {
  if (article.pistaCounts) return article.pistaCounts;
  return article.pista ? { [article.pista]: 1 } : {};
}

export function classificationPistaCounts(
  article: ClassifiableArticle,
  classification: CategoryClassification,
  canvassIndex?: CanvassIndex | null,
): Partial<Record<PistaCanvass, number>> {
  const counts: Partial<Record<PistaCanvass, number>> = {};
  if (classification.excludedFromPiste) return counts;
  if (classification.pista && (!canvassIndex || classification.pista !== 'cb')) {
    counts[classification.pista] = 1;
  }
  if (canvassIndex) {
    const match = categorizeCanvassArticle(article, canvassIndex);
    const upselling = countVfUpsellingVolumes(article, match);
    if (upselling > 0) counts.cb = upselling;
  } else if (classification.pista === 'cb') {
    counts.cb = 1;
  }
  return counts;
}

/**
 * Coupon Caring: offerte MIA TIED / MIA UNTIED con tipologia
 * "COUPON CARING TIED" / "COUPON CARING UNTIED". NON contano nei pezzi CB:
 * vengono conteggiate in un report dedicato (dashboard + allegato Telegram).
 */
export function isCouponCaring(categoriaNome: string, tipologiaNome: string): boolean {
  const cat = categoriaNome.toUpperCase().trim();
  if (cat !== 'MIA TIED' && cat !== 'MIA UNTIED') return false;
  return tipologiaNome.toUpperCase().trim().startsWith('COUPON CARING');
}

/**
 * Gettone extra "Impianto OK": BiSuite lo invia nella categoria
 * ASSICURAZIONI / tipologia ASSICURAZIONI LUCE E GAS, distinguendo LUCE e GAS
 * nella descrizione. Non è un pezzo Assicurazioni e non genera punti gara.
 */
export function isAssicurazioneImpiantoOk(
  categoriaNome: string,
  tipologiaNome: string,
  descrizione: string,
): boolean {
  return categoriaNome.toUpperCase().trim() === 'ASSICURAZIONI'
    && tipologiaNome.toUpperCase().trim() === 'ASSICURAZIONI LUCE E GAS'
    && /^IMPIANTO OK(?:\s|$)/.test(descrizione.toUpperCase().trim());
}

/** Forma minima di articolo classificato per il conteggio "pezzi IVA". */
export interface PezzoIvaInput {
  pista?: PistaCanvass;
  categoriaNome: string;
  descrizione?: string;
}

export type CanvassDetailLabelMode = 'category' | 'windtre-report' | 'vf';

export interface CanvassDetailLabelInput {
  pista?: PistaCanvass;
  categoriaNome?: string;
  tipologiaNome?: string;
  descrizione?: string;
}

/**
 * Etichetta condivisa per il breakdown articoli Canvass in Vendite BiSuite e
 * nel report Telegram. WindTre dettaglia Energia come CF/IVA e Assicurazioni
 * con la descrizione prodotto; il modello VF mostra il nome dell'offerta.
 */
export function canvassDetailLabel(
  article: CanvassDetailLabelInput,
  mode: CanvassDetailLabelMode = 'category',
): string {
  const categoria = article.categoriaNome?.trim() ?? '';
  const tipologia = article.tipologiaNome?.trim() ?? '';
  const descrizione = article.descrizione?.trim() ?? '';

  let label = categoria || tipologia || descrizione || 'N/D';
  if (mode === 'vf') {
    label = descrizione || tipologia || categoria || 'N/D';
  } else if (mode === 'windtre-report' && article.pista === 'assicurazioni') {
    label = descrizione || tipologia || categoria || 'N/D';
  } else if (mode === 'windtre-report' && article.pista === 'energia') {
    label = descrizione.toUpperCase().includes('BUSINESS') ? 'IVA' : 'CF';
  }

  return label.toUpperCase();
}

/**
 * Task #377 — "Pezzo IVA" (business) per pista canvass:
 *  - MOBILE: categoria "TIED IVA";
 *  - FISSO: categoria/descrizione ADSL/FIBRA/FWA IVA;
 *  - ENERGIA: offerta business dalla descrizione (regola condivisa
 *    `energiaClienteFromDescrizione`: descrizione contiene "BUSINESS");
 *  - PROTETTI (Windtre Protetti/Verisure): descrizione contiene "BUSINESS";
 *  - ASSICURAZIONI: categoria "ASSICURAZIONI BUSINESS PRO";
 *  - P.IVA (pista dedicata listino VF): per definizione è tutta business.
 * CB e piste sconosciute: mai pezzo IVA.
 */
export function isPezzoIva(art: PezzoIvaInput): boolean {
  if (!art.pista) return false;
  const cat = (art.categoriaNome || '').toUpperCase().trim();
  const desc = (art.descrizione || '').toUpperCase();
  switch (art.pista) {
    case 'mobile':
      return cat === 'TIED IVA';
    case 'fisso':
      return cat === 'ADSL/FIBRA/FWA IVA' ||
        (cat.includes('ADSL/FIBRA/FWA') && /\bIVA\b/.test(cat)) ||
        (desc.includes('ADSL/FIBRA/FWA') && /\bIVA\b/.test(desc));
    case 'energia':
      // Stessa regola di energiaClienteFromDescrizione (shared/venditeReport.ts),
      // inlined per evitare un import circolare: business ⇔ la descrizione
      // dell'offerta contiene "BUSINESS" (copre "MICROBUSINESS").
      return desc.includes('BUSINESS');
    case 'protecta':
      return desc.includes('BUSINESS');
    case 'assicurazioni':
      return cat === 'ASSICURAZIONI BUSINESS PRO';
    case 'iva':
      return true;
    // Task #527 — le sottopiste P.IVA del listino VF sono per definizione
    // tutte business; Luce/Gas seguono la stessa regola di Energia.
    case 'iva_mobile':
    case 'iva_wireline':
    case 'vas':
      return true;
    case 'luce':
    case 'gas':
      return desc.includes('BUSINESS');
    default:
      return false;
  }
}

const _warnedCategories = new Set<string>();

export function classifySaleArticles(
  rawData: any,
  canvassIndex?: CanvassIndex | null,
  kpiRules?: CanvassKpiRule[] | null,
): SaleClassification {
  const articoli = rawData?.articoli || [];
  const articles: ClassifiedArticle[] = [];
  const countByType: Record<ArticleType, number> = { canvass: 0, prodotti: 0, servizi: 0 };
  const amountByType: Record<ArticleType, number> = { canvass: 0, prodotti: 0, servizi: 0 };
  const countByPista: Partial<Record<PistaCanvass, number>> = {};
  const amountByPista: Partial<Record<PistaCanvass, number>> = {};
  const couponCaring = { pezzi: 0, importo: 0 };
  const impiantoOk = { pezzi: 0, importo: 0 };

  for (const art of articoli) {
    const catNome = (art.categoria?.nome || '').trim();
    if (EXCLUDED_CATEGORIES.has(catNome.toUpperCase())) continue;
    const tipNome = (art.tipologia?.nome || '').trim();
    const desc = (art.descrizione || '').trim();
    const prezzo = parseFloat(art.dettaglio?.prezzo || '0') || 0;
    const importoImponibile = parseFloat(art.dettaglio?.importoImponibile || '0') || 0;
    const importoScontrino = parseFloat(art.dettaglio?.importoScontrino || '0') || 0;
    const importoFinanziato = parseFloat(art.dettaglio?.importoFinanziato || '0') || 0;
    const importoCredito = parseFloat(art.dettaglio?.importoCredito || '0') || 0;
    // Flag ufficiale BiSuite: 1 = da scontrinare, 0 = no.
    const flagScontrinoRaw = art.dettaglio?.scontrino;
    const scontrinato =
      flagScontrinoRaw === 1 ||
      flagScontrinoRaw === '1' ||
      flagScontrinoRaw === true;
    const classification = classifyArticle(art, canvassIndex, kpiRules);

    if (classification) {
      // Coupon Caring: resta canvass ma NON conta nella pista CB; viene
      // conteggiato a parte per il report dedicato (solo path WindTre:
      // la classificazione da listino VF non produce queste categorie).
      const coupon = classification.type === 'canvass' && isCouponCaring(catNome, tipNome);
      const impianto = classification.type === 'canvass' && isAssicurazioneImpiantoOk(catNome, tipNome, desc);
      const excludedFromPista = coupon || impianto;
      const pista = excludedFromPista ? undefined : classification.pista;
      const pistaCounts = excludedFromPista ? {} : classificationPistaCounts(art, classification, canvassIndex);
      const upsellingSignals = !excludedFromPista && canvassIndex
        ? getVfUpsellingSignals(art, categorizeCanvassArticle(art, canvassIndex))
        : [];
      const classified: ClassifiedArticle = {
        categoriaNome: catNome,
        tipologiaNome: tipNome,
        descrizione: desc,
        type: classification.type,
        pista,
        fastwebRecharge: isFastwebMobileRecharge(art, canvassIndex, classification) || undefined,
        pistaCounts,
        couponCaring: coupon || undefined,
        impiantoOk: impianto || undefined,
        upsellingSignals: upsellingSignals.length > 0 ? upsellingSignals : undefined,
        ...canvassAnswerFlags(pista, art.dettaglio?.domandeRisposte),
        prezzo,
        importoImponibile,
        importoScontrino,
        importoFinanziato,
        importoCredito,
        scontrinato,
      };
      articles.push(classified);
      countByType[classification.type]++;
      amountByType[classification.type] += prezzo;
      if (coupon) {
        couponCaring.pezzi++;
        couponCaring.importo += prezzo;
      }
      if (impianto) {
        impiantoOk.pezzi++;
        impiantoOk.importo += prezzo;
      }
      for (const [pistaKey, volume] of Object.entries(pistaCounts) as [PistaCanvass, number][]) {
        countByPista[pistaKey] = (countByPista[pistaKey] || 0) + volume;
        if (pistaKey === pista) {
          amountByPista[pistaKey] = (amountByPista[pistaKey] || 0) + prezzo;
        }
      }
    } else if (catNome) {
      if (typeof window !== 'undefined' && !_warnedCategories.has(catNome)) {
        _warnedCategories.add(catNome);
        console.warn(`[BiSuite Classification] Unknown category "${catNome}" — defaulting to "prodotti"`);
      }
      articles.push({
        categoriaNome: catNome,
        tipologiaNome: tipNome,
        descrizione: desc,
        type: 'prodotti',
        prezzo,
        importoImponibile,
        importoScontrino,
        importoFinanziato,
        importoCredito,
        scontrinato,
      });
      countByType.prodotti++;
      amountByType.prodotti += prezzo;
    }
  }

  const pistaEntries = Object.entries(countByPista) as [PistaCanvass, number][];
  const primaryPista = pistaEntries.length > 0
    ? pistaEntries.sort(([, a], [, b]) => b - a)[0][0]
    : null;

  return {
    articles,
    countByType,
    amountByType,
    countByPista,
    amountByPista,
    hasCanvass: countByType.canvass > 0,
    primaryPista,
    couponCaring,
    impiantoOk,
  };
}
