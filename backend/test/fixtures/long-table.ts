import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export const policyRows = [['Policy', 'Owner', 'Review cycle'], ...Array.from({ length: 40 }, (_, i) =>
  [`Policy ${i + 1}`, `Team ${i % 5}`, 'Annual'])];
export const assetRows = [['Asset', 'Location', 'Category'], ['Heron Router', 'North office', 'Network'], ['Swift Switch', 'South office', 'Network']];

/** Draw two tables with identical column positions and regular-weight headers. */
export async function makeTwoPageTablePdf(firstPage: string[][], secondPage: string[][], continuationLabel?: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const columns = [45, 200, 400];
  for (const [index, rows] of [firstPage, secondPage].entries()) {
    const page = pdf.addPage([612, 792]);
    if (index === 1 && continuationLabel) page.drawText(continuationLabel, { x: 45, y: 762, size: 10, font });
    for (const [row, cells] of rows.entries()) {
      for (const [col, text] of cells.entries()) {
        page.drawText(text, { x: columns[col]!, y: 740 - row * 16, size: 10, font });
      }
    }
  }
  return Buffer.from(await pdf.save());
}

/** A text PDF longer than the whole-document context limit, with a single table across 12 pages. */
export async function makeLongTablePdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const headers = ['Supplier', 'Service Description', 'Yearly Budget', 'Status'];
  const columns = [45, 189, 397, 507];
  const ink = rgb(0.09, 0.16, 0.23);
  const pageCount = 13;

  for (let number = 1; number <= pageCount; number++) {
    const page = pdf.addPage([612, 792]);
    page.drawText('Procurement Register', { x: 45, y: 758, size: 15, font: bold, color: ink });
    page.drawText(`Page ${number} of ${pageCount}`, { x: 45, y: 27, size: 9, font: regular, color: ink });
    let y = number === 1 ? 127 : 721;

    const drawRow = (cells: string[], header = false) => {
      const font = header ? bold : regular;
      const size = 9;
      if (header) page.drawRectangle({ x: 40, y: y - 4, width: 530, height: 16, color: rgb(0.88, 0.93, 0.97) });
      for (const [i, text] of cells.entries()) {
        if (!text) continue;
        const x = i === 2 && !header ? 476 - font.widthOfTextAtSize(text, size) : columns[i]!;
        page.drawText(text, { x, y, size, font, color: ink });
      }
      page.drawLine({ start: { x: 40, y: y - 5 }, end: { x: 570, y: y - 5 }, thickness: 0.35, color: rgb(0.77, 0.81, 0.86) });
      y -= 17;
    };

    if (number === pageCount) {
      // A different table begins at the top of the next page, in the same column positions.
      drawRow(['Asset', 'Location', 'Room Number', 'Category'], true);
      drawRow(['Heron Router', 'North office', '5721', 'Network']);
      drawRow(['Swift Switch', 'South office', '8618', 'Network']);
    } else if (number === 12) {
      // A short final page and a blank middle cell must not lose the row or shift its budget.
      drawRow(['Osprey Network', '', '$93,750', 'Active']);
    } else {
      if (number === 1 || number === 6) drawRow(headers, true);
      const count = number === 1 ? 1 : 38;
      for (let row = 0; row < count; row++) {
        const id = (number - 1) * 38 + row + 1;
        if (number === 2 && row === 0) {
          drawRow(['Cedarpoint Transit', 'Regional freight and dispatch contract', '$72,600', 'Active']);
        } else if (number === 6 && row === 0) {
          drawRow(['Sunbird Systems', 'Remote site telemetry installation', '$81,375', 'Active']);
        } else {
          drawRow([`Service Provider ${id}`, 'Scheduled maintenance and support contract', `$${12_000 + id}`, 'Active']);
        }
      }
    }
  }
  return Buffer.from(await pdf.save());
}
