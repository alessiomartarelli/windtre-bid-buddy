import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import * as XLSX from "xlsx";
import { CJ_DRIVER_ORDER } from "@shared/customerJourney";
import type { CustomerJourney, CustomerJourneyItem, CjDriver } from "@shared/schema";
import type { CjPhoneCommercialSale } from "@shared/customerJourneyPhoneCommercial";
import {
  CJ_DRIVER_EMOJI, LIST_FIXED_COLS,
  type CjExportDriverSummary, type CjListJourney, type CjGettoneAnalysisExportData,
  journeyTitle, journeyOperator, detailJourneyOperator, detailMeta, detailFileBase,
  driverTableHead, driverTableBody, contractsHead, contractsBody,
  journeyGettoneRows,
  detailExcelHeaderRows,
  listSubtitle, listPdfHead, listPdfBody,
  listExcelHeaderRows, listExcelHead, listExcelBody,
  CJ_EXPORT_KPI_LEGEND, detailStoreKpiRows, listStoreKpiHead, listStoreKpiValues,
  gettoneAnalysisFileBase, gettoneAnalysisSubtitle,
  gettoneAnalysisPdfHead, gettoneAnalysisPdfBody,
  gettoneAnalysisExcelHeaderRows, gettoneAnalysisExcelHead, gettoneAnalysisExcelBody,
  gettoneAnalysisSummaryRows,
} from "@shared/customerJourneyExport";
import { CJ_DRIVER_ICONS } from "./customerJourneyIcons";

export type DriverSummary = CjExportDriverSummary;

export interface JourneyExportData {
  journey: CustomerJourney;
  items: (CustomerJourneyItem & { pdvDestinazioneEffettiva?: string | null })[];
  drivers: DriverSummary[];
  phoneCommercialSales?: CjPhoneCommercialSale[];
}

export interface JourneyListExportData {
  journeys: CjListJourney[];
  filterLabel?: string;
}

// Rasterizza un'icona lucide (la stessa mostrata a schermo) in un PNG dataURL,
// così l'export PDF mostra esattamente l'icona della UI. Async perché passa da
// un <img> con sorgente SVG.
function iconToPngDataUrl(driver: CjDriver, px = 64): Promise<string | null> {
  const Icon = CJ_DRIVER_ICONS[driver];
  if (!Icon) return Promise.resolve(null);
  const svg = renderToStaticMarkup(
    createElement(Icon, {
      color: "#1f2937",
      width: px,
      height: px,
      strokeWidth: 2,
      xmlns: "http://www.w3.org/2000/svg",
    } as any),
  );
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = px;
        canvas.height = px;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, px, px);
        resolve(canvas.toDataURL("image/png"));
      } catch {
        resolve(null);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

async function buildIconMap(): Promise<Record<string, string>> {
  const entries = await Promise.all(
    CJ_DRIVER_ORDER.map(async (d) => [d, await iconToPngDataUrl(d)] as const),
  );
  const map: Record<string, string> = {};
  for (const [d, png] of entries) {
    if (png) map[d] = png;
  }
  return map;
}

export async function exportJourneyPdf(data: JourneyExportData): Promise<void> {
  const { journey, items, drivers, phoneCommercialSales } = data;
  const iconMap = await buildIconMap();
  const doc = new jsPDF();
  const pageW = doc.internal.pageSize.getWidth();

  doc.setFontSize(18);
  doc.setTextColor(40, 40, 40);
  doc.text("Customer Journey", 14, 20);

  doc.setFontSize(13);
  doc.text(journeyTitle(journey), 14, 28);

  doc.setFontSize(10);
  doc.setTextColor(110, 110, 110);
  doc.text(detailMeta(journey), 14, 34);
  doc.setFontSize(9);
  const operatorLines = doc.splitTextToSize(`Operatore journey: ${detailJourneyOperator(journey, items)}`, pageW - 28);
  doc.text(operatorLines, 14, 39);
  const driverTitleY = Math.max(46, 39 + operatorLines.length * 4 + 3);

  // Sezione Driver: icona + nome + stato.
  doc.setFontSize(13);
  doc.setTextColor(40, 40, 40);
  doc.text("Driver", 14, driverTitleY);

  autoTable(doc, {
    startY: driverTitleY + 4,
    head: [driverTableHead()],
    body: driverTableBody(drivers, false),
    styles: { fontSize: 9, cellPadding: 2, valign: "middle" },
    headStyles: { fillColor: [99, 102, 241] },
    columnStyles: { 0: { cellWidth: 10 } },
    didDrawCell: (hook) => {
      if (hook.section !== "body" || hook.column.index !== 0) return;
      const driver = CJ_DRIVER_ORDER[hook.row.index];
      const png = iconMap[driver];
      if (!png) return;
      const size = 5;
      const x = hook.cell.x + (hook.cell.width - size) / 2;
      const y = hook.cell.y + (hook.cell.height - size) / 2;
      doc.addImage(png, "PNG", x, y, size, size);
    },
  });

  autoTable(doc, {
    startY: ((doc as any).lastAutoTable?.finalY ?? 60) + 8,
    head: [["Negozi e KPI del cliente", "Dettaglio"]],
    body: [...detailStoreKpiRows(items, drivers), ["Criterio KPI", CJ_EXPORT_KPI_LEGEND]],
    styles: { fontSize: 9, cellPadding: 2, overflow: "linebreak" },
    headStyles: { fillColor: [99, 102, 241] },
    rowPageBreak: "avoid",
  });

  autoTable(doc, {
    startY: ((doc as any).lastAutoTable?.finalY ?? 60) + 8,
    head: [["Gettoni (base ed extra separati)", "€ / numero"]],
    body: journeyGettoneRows(journey, items),
    styles: { fontSize: 9 }, headStyles: { fillColor: [99, 102, 241] },
  });
  // Sezione Contratti.
  const afterDrivers = (doc as any).lastAutoTable?.finalY ?? 60;
  doc.setFontSize(13);
  doc.text(`Contratti (${items.length})`, 14, afterDrivers + 10);

  if (items.length > 0) {
    const contractRows = contractsBody(items, false, journey, phoneCommercialSales);
    autoTable(doc, {
      startY: afterDrivers + 14,
      head: [contractsHead().slice(0, 17)],
      body: contractRows.map(row => row.slice(0, 17)),
      styles: { fontSize: 7.5, cellPadding: 1.5, valign: "middle", overflow: "linebreak" },
      headStyles: { fillColor: [99, 102, 241], fontSize: 7.5 },
      columnStyles: { 0: { cellWidth: 8 }, 2: { cellWidth: 32 } },
      didDrawCell: (hook) => {
        if (hook.section !== "body" || hook.column.index !== 0) return;
        const it = items[hook.row.index];
        const png = it ? iconMap[it.driver] : undefined;
        if (!png) return;
        const size = 4;
        const x = hook.cell.x + (hook.cell.width - size) / 2;
        const y = hook.cell.y + (hook.cell.height - size) / 2;
        doc.addImage(png, "PNG", x, y, size, size);
      },
    });
    const provenanceRows = contractRows.filter((_, i) => items[i].driver === "telefono")
      .map(row => [
        `${row[2]}\nContratto: ${row[3]}\nICCID smartphone: ${row[15]}\n${row[16]}`,
        ...row.slice(17),
      ]);
    if (provenanceRows.length > 0) {
      // Keep provenance separate from the dense contract table, and do not
      // detach the SIM/article references from their smartphone/channel/role
      // across pages (unless a single row is taller than an entire page).
      doc.addPage();
      autoTable(doc, {
        startY: 20,
        head: [["Smartphone", ...contractsHead().slice(17)]],
        body: provenanceRows,
        rowPageBreak: "avoid",
        showHead: "everyPage",
        styles: { fontSize: 8, cellPadding: 2, valign: "top", overflow: "linebreak" },
        headStyles: { fillColor: [99, 102, 241] },
        columnStyles: {
          0: { cellWidth: 64 },
          1: { cellWidth: 27 },
          2: { cellWidth: 32 },
          3: { cellWidth: "auto" },
        },
      });
    }
  }

  void pageW;
  doc.save(`${detailFileBase(journey)}.pdf`);
}

export function exportJourneyExcel(data: JourneyExportData): void {
  const { journey, items, drivers, phoneCommercialSales } = data;
  const workbook = XLSX.utils.book_new();

  const driverRows: (string | number)[][] = [
    ...detailExcelHeaderRows(journey, items),
    driverTableHead(),
    ...driverTableBody(drivers, true),
  ];
  const wsDriver = XLSX.utils.aoa_to_sheet(driverRows);
  wsDriver["!cols"] = [{ wch: 4 }, { wch: 18 }, { wch: 14 }, { wch: 10 }];
  XLSX.utils.book_append_sheet(workbook, wsDriver, "Driver");

  const wsKpi = XLSX.utils.aoa_to_sheet([
    ...detailExcelHeaderRows(journey, items),
    ...detailStoreKpiRows(items, drivers),
    ["Criterio KPI", CJ_EXPORT_KPI_LEGEND],
  ]);
  wsKpi["!cols"] = [{ wch: 32 }, { wch: 90 }];
  XLSX.utils.book_append_sheet(workbook, wsKpi, "Negozi e KPI");

  const contractRows: (string | number)[][] = [
    contractsHead(),
    ...contractsBody(items, true, journey, phoneCommercialSales),
  ];
  const wsContracts = XLSX.utils.aoa_to_sheet(contractRows);
  wsContracts["!cols"] = [
    { wch: 4 }, { wch: 16 }, { wch: 30 }, { wch: 16 }, { wch: 18 }, { wch: 18 },
    { wch: 24 }, { wch: 24 }, { wch: 18 }, { wch: 10 }, { wch: 12 }, { wch: 12 },
    { wch: 14 }, { wch: 9 }, { wch: 20 }, { wch: 24 }, { wch: 45 }, { wch: 35 },
    { wch: 55 }, { wch: 70 },
  ];
  XLSX.utils.book_append_sheet(workbook, wsContracts, "Contratti");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(journeyGettoneRows(journey, items)), "Gettoni");

  XLSX.writeFile(workbook, `${detailFileBase(journey)}.xlsx`);
}

export async function exportJourneyListPdf(data: JourneyListExportData): Promise<void> {
  const { journeys, filterLabel } = data;
  const iconMap = await buildIconMap();
  const doc = new jsPDF({ orientation: "landscape" });

  doc.setFontSize(18);
  doc.setTextColor(40, 40, 40);
  doc.text("Customer Journey — Elenco", 14, 18);

  doc.setFontSize(10);
  doc.setTextColor(110, 110, 110);
  const subtitleLines = doc.splitTextToSize(
    listSubtitle(journeys, filterLabel, new Date()),
    doc.internal.pageSize.getWidth() - 28,
  );
  doc.text(subtitleLines, 14, 25);

  const totalDrivers = CJ_DRIVER_ORDER.length;
  autoTable(doc, {
    startY: Math.max(30, 25 + subtitleLines.length * 5),
    head: [listPdfHead()],
    body: listPdfBody(journeys),
    styles: { fontSize: 8, cellPadding: 1.8, valign: "middle", overflow: "linebreak" },
    headStyles: { fillColor: [99, 102, 241], fontSize: 8, halign: "center", minCellHeight: 9 },
    rowPageBreak: "avoid",
    columnStyles: {
      0: { cellWidth: 50 },
      1: { cellWidth: 20 },
      3: { cellWidth: 18 },
      4: { cellWidth: 16, halign: "center" },
      ...Object.fromEntries(
        CJ_DRIVER_ORDER.map((_, i) => [LIST_FIXED_COLS + i, { cellWidth: 16, halign: "center" }]),
      ),
    },
    didDrawCell: (hook) => {
      const driverIdx = hook.column.index - LIST_FIXED_COLS;
      if (driverIdx < 0 || driverIdx >= totalDrivers) return;
      if (hook.section === "head") {
        const png = iconMap[CJ_DRIVER_ORDER[driverIdx]];
        if (!png) return;
        const size = 5;
        const x = hook.cell.x + (hook.cell.width - size) / 2;
        const y = hook.cell.y + (hook.cell.height - size) / 2;
        doc.addImage(png, "PNG", x, y, size, size);
      }
    },
  });

  if (journeys.length > 0) {
    doc.addPage();
    doc.setFontSize(14);
    doc.setTextColor(40, 40, 40);
    doc.text("Negozi e KPI per cliente", 14, 18);
    doc.setFontSize(9);
    const legendLines = doc.splitTextToSize(CJ_EXPORT_KPI_LEGEND, doc.internal.pageSize.getWidth() - 28);
    doc.text(legendLines, 14, 25);
    autoTable(doc, {
      startY: 28 + legendLines.length * 4,
      head: [["Cliente / CF-P.IVA", ...listStoreKpiHead()]],
      body: journeys.map(j => [`${journeyTitle(j)}\n${j.customerKey}\nOperatore: ${journeyOperator(j)}`, ...listStoreKpiValues(j)]),
      styles: { fontSize: 9, cellPadding: 2, valign: "top", overflow: "linebreak" },
      headStyles: { fillColor: [99, 102, 241] },
      rowPageBreak: "avoid",
      showHead: "everyPage",
    });
  }

  doc.save("customer_journey_elenco.pdf");
}

export function exportJourneyListExcel(data: JourneyListExportData): void {
  const { journeys, filterLabel } = data;
  const workbook = XLSX.utils.book_new();

  const rows: (string | number)[][] = [
    ...listExcelHeaderRows(journeys, filterLabel, new Date()),
    [CJ_EXPORT_KPI_LEGEND],
    listExcelHead(),
    ...listExcelBody(journeys),
  ];

  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = [
    { wch: 32 }, { wch: 28 }, { wch: 32 }, { wch: 32 },
    { wch: 10 }, { wch: 18 }, { wch: 16 }, { wch: 10 }, { wch: 14 },
    ...CJ_DRIVER_ORDER.map(() => ({ wch: 6 })),
    ...[18, 22, 18, 45, 45].map(wch => ({ wch })),
  ];
  XLSX.utils.book_append_sheet(workbook, ws, "Elenco");

  XLSX.writeFile(workbook, "customer_journey_elenco.xlsx");
}

export type GettoneAnalysisExportData = CjGettoneAnalysisExportData;

export function exportGettoneAnalysisPdf(data: GettoneAnalysisExportData): void {
  const exportedAt = new Date();
  const doc = new jsPDF({ orientation: "landscape" });
  const pageW = doc.internal.pageSize.getWidth();

  doc.setFontSize(18);
  doc.setTextColor(40, 40, 40);
  doc.text("Customer Journey — Analisi gettoni", 14, 18);

  doc.setFontSize(9.5);
  doc.setTextColor(110, 110, 110);
  const subtitleLines = doc.splitTextToSize(
    gettoneAnalysisSubtitle(data, exportedAt),
    pageW - 28,
  );
  doc.text(subtitleLines, 14, 25);

  autoTable(doc, {
    startY: Math.max(31, 25 + subtitleLines.length * 4.5 + 2),
    head: [gettoneAnalysisPdfHead(data.entityLabel)],
    body: gettoneAnalysisPdfBody(data.groups, data.cohortGroups),
    styles: { fontSize: 7.5, cellPadding: 1.6, valign: "middle", overflow: "linebreak" },
    headStyles: { fillColor: [99, 102, 241], fontSize: 7.5, halign: "center" },
    rowPageBreak: "avoid",
    showHead: "everyPage",
    columnStyles: {
      0: { cellWidth: 44 },
      1: { cellWidth: 13, halign: "right" },
      2: { cellWidth: 15, halign: "right" },
      3: { cellWidth: 17, halign: "right" },
      4: { cellWidth: 17, halign: "right" },
      5: { cellWidth: 17, halign: "right" },
      6: { cellWidth: 19, halign: "right" },
      7: { cellWidth: 21, halign: "right" },
      8: { cellWidth: 21, halign: "right" },
      9: { cellWidth: 22, halign: "right" },
      10: { cellWidth: 23, halign: "right" },
      11: { cellWidth: 40 },
    },
  });

  autoTable(doc, {
    startY: ((doc as any).lastAutoTable?.finalY ?? 60) + 8,
    head: [["Riepilogo coorte e quadranti", "Valore"]],
    body: gettoneAnalysisSummaryRows(data.groups, data.totals, data.cohortGroups),
    styles: { fontSize: 8.5, cellPadding: 1.8, overflow: "linebreak" },
    headStyles: { fillColor: [99, 102, 241], fontSize: 8.5 },
    columnStyles: { 0: { cellWidth: 75 }, 1: { cellWidth: 45, halign: "right" } },
    rowPageBreak: "avoid",
  });

  doc.save(`${gettoneAnalysisFileBase(data.entityLabel)}.pdf`);
}

export function exportGettoneAnalysisExcel(data: GettoneAnalysisExportData): void {
  const exportedAt = new Date();
  const workbook = XLSX.utils.book_new();

  const rows: (string | number)[][] = [
    ...gettoneAnalysisExcelHeaderRows(data, exportedAt),
    gettoneAnalysisExcelHead(data.entityLabel),
    ...gettoneAnalysisExcelBody(data.groups, data.cohortGroups),
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = [
    { wch: 30 }, { wch: 8 }, { wch: 10 }, { wch: 11 },
    { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 17 },
    { wch: 15 }, { wch: 16 }, { wch: 16 }, { wch: 24 },
  ];
  XLSX.utils.book_append_sheet(workbook, ws, "Analisi gettoni");

  const summarySheet = XLSX.utils.aoa_to_sheet([
    ["Indicatore", "Valore"],
    ...gettoneAnalysisSummaryRows(data.groups, data.totals, data.cohortGroups),
  ]);
  summarySheet["!cols"] = [{ wch: 34 }, { wch: 24 }];
  XLSX.utils.book_append_sheet(workbook, summarySheet, "Riepilogo");

  XLSX.writeFile(workbook, `${gettoneAnalysisFileBase(data.entityLabel)}.xlsx`);
}
