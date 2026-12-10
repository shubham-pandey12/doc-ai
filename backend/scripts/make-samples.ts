import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../..');
const SAMPLES_DIR = path.join(ROOT_DIR, 'samples');

function wrapText(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ' ' + word;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

async function createSamplePolicy(): Promise<void> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const pagesContent = [
    {
      heading: 'ViralLens Remote Work & Equipment Policy',
      sections: [
        {
          title: '1. Purpose and Scope',
          body: 'This policy defines expectations for remote and hybrid employees at ViralLens Inc. All full-time staff and contractors working outside the San Francisco headquarters must follow these guidelines for working hours, communication, and company-issued hardware.',
        },
        {
          title: '2. Core Collaboration Hours',
          body: 'Employees may structure their workday flexibly around core collaboration hours from 10:00 AM to 3:00 PM Pacific Time, Monday through Thursday. Fridays are designated as focus days with no recurring internal meetings unless approved by a department lead.',
        },
        {
          title: '3. Home Office Stipend',
          body: 'New full-time employees receive a one-time $1,200 home office stipend during their first 90 days to purchase an ergonomic chair, standing desk, external monitor, or lighting. Receipts must be submitted through Expensify within 30 days of purchase.',
        },
      ],
    },
    {
      heading: 'Page 2 — Security and Equipment Standards',
      sections: [
        {
          title: '4. Device Security Requirements',
          body: 'Company laptops must maintain full-disk encryption (FileVault or BitLocker), automatic screen lock after 5 minutes of inactivity, and OS security updates installed within 14 days of release. Personal devices may not store customer documents or production credentials.',
        },
        {
          title: '5. Network and Travel Policy',
          body: 'When working from public Wi-Fi networks, employees must connect through the ViralLens WireGuard VPN before accessing internal dashboards or repositories. International remote work is permitted for up to 30 calendar days per year with prior manager and legal approval.',
        },
        {
          title: '6. Lost or Stolen Hardware',
          body: 'Any lost or stolen company device must be reported to security@virallens.example within 4 hours of discovery so IT can remotely lock and wipe the machine. Replacement hardware is shipped via overnight courier.',
        },
      ],
    },
    {
      heading: 'Page 3 — Time Off and Expense Reimbursement',
      sections: [
        {
          title: '7. Paid Time Off and Sick Leave',
          body: 'Full-time employees accrue 20 days of paid vacation per year plus 10 paid company holidays and unlimited sick leave. Vacation requests of five or more consecutive business days should be submitted in Rippling at least two weeks in advance.',
        },
        {
          title: '8. Internet and Coworking Reimbursement',
          body: 'ViralLens reimburses up to $100 per month for residential high-speed internet and up to $250 per month for coworking space day passes. Monthly reimbursement claims are processed on the last business day of each month.',
        },
        {
          title: '9. Policy Review',
          body: 'People Operations reviews this policy annually in January. Questions or exception requests may be directed to people-ops@virallens.example. Effective Date: January 15, 2026.',
        },
      ],
    },
  ];

  for (const pageData of pagesContent) {
    const page = pdf.addPage([612, 792]);
    let y = 740;

    page.drawText(pageData.heading, {
      x: 50,
      y,
      size: 16,
      font: bold,
      color: rgb(0.1, 0.1, 0.1),
    });
    y -= 36;

    for (const section of pageData.sections) {
      page.drawText(section.title, {
        x: 50,
        y,
        size: 12,
        font: bold,
        color: rgb(0.15, 0.15, 0.15),
      });
      y -= 20;

      for (const line of wrapText(section.body, 82)) {
        page.drawText(line, {
          x: 50,
          y,
          size: 10.5,
          font,
          color: rgb(0.2, 0.2, 0.2),
        });
        y -= 16;
      }
      y -= 18;
    }
  }

  const bytes = await pdf.save();
  await fs.promises.writeFile(path.join(SAMPLES_DIR, 'sample-policy.pdf'), bytes);
}

async function createSampleTable(): Promise<void> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const page = pdf.addPage([612, 792]);
  let y = 748;

  page.drawText('ViralLens Quarterly Cloud & Vendor Budget Report (Q1 2026)', {
    x: 40,
    y,
    size: 14,
    font: bold,
    color: rgb(0.1, 0.1, 0.1),
  });
  y -= 22;

  const intro =
    'This report summarizes departmental software, infrastructure, and vendor spend for Q1 2026. Each row lists the department, primary vendor service, quarterly budget allocation, and approval status for finance review.';
  for (const line of wrapText(intro, 92)) {
    page.drawText(line, { x: 40, y, size: 9.5, font, color: rgb(0.2, 0.2, 0.2) });
    y -= 14;
  }
  y -= 14;

  // 4-column, 8-row table (plus header row) drawn at clearly separated x positions
  const colX = [40, 175, 355, 480];
  const header = ['Department', 'Vendor Service', 'Q1 Budget', 'Status'];
  const rows: [string, string, string, string][] = [
    ['Engineering', 'AWS Cloud Compute', '$42,500', 'Approved'],
    ['Engineering', 'GitHub Enterprise', '$8,400', 'Approved'],
    ['Data Science', 'OpenAI Embeddings', '$12,200', 'Approved'],
    ['Data Science', 'Anthropic Claude API', '$18,900', 'Approved'],
    ['Security', 'Cloudflare Zero Trust', '$6,750', 'Under Review'],
    ['Design', 'Figma Organization', '$5,100', 'Approved'],
    ['Operations', 'Datadog Monitoring', '$14,300', 'Approved'],
    ['Customer Support', 'Zendesk Suite Pro', '$9,850', 'Pending Renewal'],
  ];

  // Draw header
  header.forEach((cell, idx) => {
    page.drawText(cell, { x: colX[idx]!, y, size: 10, font: bold, color: rgb(0.1, 0.1, 0.1) });
  });
  y -= 20;

  // Draw 8 rows
  for (const row of rows) {
    row.forEach((cell, idx) => {
      page.drawText(cell, { x: colX[idx]!, y, size: 9.5, font, color: rgb(0.2, 0.2, 0.2) });
    });
    y -= 18;
  }

  y -= 18;
  page.drawText('Regional Infrastructure Allocation Notes', {
    x: 40,
    y,
    size: 11,
    font: bold,
    color: rgb(0.1, 0.1, 0.1),
  });
  y -= 16;

  const notes = [
    'Engineering cloud compute spend in US-East and EU-West is capped at $42,500 for Q1 2026, with automatic billing alerts triggered at 80% utilization. Any reserved instance commitments over $15,000 require VP Engineering and Finance sign-off prior to execution.',
    'Data Science allocates $12,200 to OpenAI text-embedding-3-small batch indexing and $18,900 to Anthropic Claude API inference. Cost per thousand indexed documents is tracked weekly to keep gross margins above 78% across all enterprise tiers.',
    'Security is evaluating Cloudflare Zero Trust for contractor VPN replacement; once approved, legacy bastion hosts will be decommissioned by the end of Q2 2026. Customer Support renewal with Zendesk Suite Pro includes 25 agent seats and automated SLA reporting.',
    'All vendor invoices must reference a valid purchase order number and be submitted to accounts-payable@virallens.example on Net-30 terms. Quarterly variance reviews occur on the first Tuesday of April, July, October, and January.',
    'Department leads must reconcile actual spend against budgeted amounts within 10 business days of quarter close. Unused budget does not automatically roll over into the following quarter unless explicitly approved by the CFO.',
  ];

  for (const para of notes) {
    for (const line of wrapText(para, 92)) {
      page.drawText(line, { x: 40, y, size: 9.5, font, color: rgb(0.2, 0.2, 0.2) });
      y -= 14;
    }
    y -= 10;
  }

  const bytes = await pdf.save();
  await fs.promises.writeFile(path.join(SAMPLES_DIR, 'sample-table.pdf'), bytes);
}

async function createSampleNotes(): Promise<void> {
  const content = [
    'ViralLens Docs — Sprint 14 Meeting Notes',
    'Date: March 18, 2026',
    'Attendees: Maya (PM), Devon (Backend), Priya (Frontend), Alex (Security)',
    '',
    'Key Decisions:',
    '1. Launch v1 with PDF and TXT support only; defer DOCX and OCR for scanned PDFs to v2.',
    '2. Keep retrieval strict: if cosine similarity is below MIN_SCORE, respond "Not found in your documents".',
    '3. Re-uploading a file with the same filename must replace the previous document atomically so stale answers never appear.',
    '',
    'Action Items:',
    '- Devon: finish position-aware PDF table extraction and chunking tests by Friday.',
    '- Priya: add drag-and-drop upload with replace confirmation dialog on /documents.',
    '- Alex: verify cross-user isolation tests for documents and chunks.',
    '',
  ].join('\n');

  await fs.promises.writeFile(path.join(SAMPLES_DIR, 'sample-notes.txt'), content, 'utf8');
}

/**
 * A fictional resume with a typical layout: a short Education section followed by other headings,
 * and two-column lines ("Company | City", "Role | Dates") above bullet points. Used to test that
 * chunking keeps short sections' headings and keeps job headers with their bullets.
 */
async function createSampleResume(): Promise<void> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([612, 792]);
  let y = 750;
  const text = (t: string, x: number, size = 10, f = font) => page.drawText(t, { x, y, size, font: f, color: rgb(0.1, 0.1, 0.1) });
  const row = (left: string, right: string, f = font) => {
    text(left, 50, 10, f);
    text(right, 420, 10, font);
    y -= 15;
  };
  const heading = (t: string) => {
    y -= 8;
    text(t, 50, 13, bold);
    y -= 18;
  };
  const bullet = (t: string) => {
    for (const [i, line] of wrapText(t, 95).entries()) {
      text((i === 0 ? '- ' : '  ') + line, 60);
      y -= 14;
    }
  };

  text('Jordan Rivera', 50, 18, bold);
  y -= 22;
  row('Email: jordan.rivera@example.test', 'Portfolio: jordanrivera.example');
  heading('Education');
  row('Northfield Institute of Technology', 'Austin, TX', bold);
  row('Bachelor of Science - Computer Engineering; GPA: 3.7', 'Aug 2016 - May 2020');
  heading('Skills Summary');
  bullet('Languages: Go, Python, TypeScript, SQL');
  bullet('Infrastructure: Kubernetes, Terraform, AWS, PostgreSQL, Redis');
  heading('Work Experience');
  row('Harborline Logistics', 'Denver, CO', bold);
  row('Senior Backend Engineer', 'Jun 2022 - Present');
  bullet('Led the migration of the shipment tracking service from a monolith to 6 Go microservices, cutting p95 latency from 900 ms to 180 ms.');
  bullet('Mentored 4 junior engineers and ran the weekly architecture review.');
  row('Quillstone Analytics', 'Remote', bold);
  row('Software Engineer', 'Jul 2020 - May 2022');
  bullet('Built the billing pipeline in Python that processed 2 million invoices per month.');
  heading('Certifications');
  bullet('AWS Certified Solutions Architect - Associate (2023)');

  const bytes = await pdf.save();
  await fs.promises.writeFile(path.join(SAMPLES_DIR, 'sample-resume.pdf'), bytes);
}

async function main(): Promise<void> {
  await fs.promises.mkdir(SAMPLES_DIR, { recursive: true });
  await createSamplePolicy();
  await createSampleTable();
  await createSampleNotes();
  await createSampleResume();
  console.log(`Generated sample documents in ${SAMPLES_DIR}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
