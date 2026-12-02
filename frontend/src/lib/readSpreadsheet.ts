import { parseCsv, type Cell } from "./scheduleUpload";

export type SheetRows = { name?: string; rows: Cell[][] }[];

/** Read an uploaded .xlsx (every sheet) or .csv file into rows. Browser only. */
export async function readSpreadsheet(file: File): Promise<SheetRows> {
    const name = file.name.toLowerCase();
    if (name.endsWith(".xls")) throw new Error("Old .xls files can’t be read here. In Excel, use File › Save As › Excel Workbook (.xlsx) or CSV, then upload that.");
    if (name.endsWith(".xlsx")) {
        // Loaded on first use so the Excel reader is not part of the page's initial download.
        const { default: readXlsxFile } = await import("read-excel-file/browser");
        const sheets = await readXlsxFile(file);
        return sheets.map((s) => ({ name: s.sheet, rows: s.data as Cell[][] }));
    }
    if (name.endsWith(".csv") || name.endsWith(".txt") || file.type.startsWith("text/")) return [{ rows: parseCsv(await file.text()) }];
    throw new Error("Upload an Excel workbook (.xlsx) or a CSV file.");
}
