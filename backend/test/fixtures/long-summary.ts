import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export const summaryFacts = [
  'The review begins by assigning Estuary Logistics to lead the pilot.',
  'The review requires a telemetry audit before the pilot can expand.',
  'The review ends with a seven-day rollback window after the rollout.',
];

export async function makeLongSummaryPdf(pageCount = 13, blankPage?: number): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const body = await pdf.embedFont(StandardFonts.Helvetica);
  const heading = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.12, 0.2, 0.27);
  for (let number = 1; number <= pageCount; number++) {
    const page = pdf.addPage([612, 792]);
    const draw = (text: string, y: number, size = 10, font = body) => page.drawText(text, { x: 48, y, size, font, color: ink });
    draw(`Page ${number} of ${pageCount}`, 30, 9);
    if (number === blankPage) continue;
    draw(`Operations review - Section ${number}`, 747, 15, heading);
    let y = 716;
    if (number === 1 || number === Math.ceil(pageCount / 2)) {
      draw(summaryFacts[number === 1 ? 0 : 1]!, y);
      y -= 18;
    }
    for (let line = 1; line <= 38; line++) {
      draw(`Record ${number}-${line} tracks review evidence, ownership and checklist status.`, y);
      y -= 16;
    }
    if (number === pageCount) draw(summaryFacts[2]!, y);
  }
  return Buffer.from(await pdf.save());
}
