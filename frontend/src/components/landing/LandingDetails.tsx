import { motion } from 'framer-motion';
import { BookOpenCheck, Lock, RefreshCw, SearchCheck, ShieldAlert, Trash2, UploadCloud } from 'lucide-react';

export function LandingDetails() {
  return (
    <>
      <section id="how-it-works" className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20">
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: 0.35 }}
          className="max-w-xl"
        >
          <h2 className="font-serif text-3xl font-medium tracking-tight text-[var(--text-primary)]">
            How it works
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
            Built for precision retrieval and transparent verification—never black-box summaries.
          </p>
        </motion.div>

        <div className="mt-10 grid grid-cols-1 gap-6 md:grid-cols-3">
          {[
            {
              step: '01',
              icon: UploadCloud,
              title: 'Upload Private Files',
              body: 'Upload PDF, TXT, and Markdown files up to 25 MB. Layout-aware extraction preserves headings, page ranges, and multi-row tables with repeated headers.',
            },
            {
              step: '02',
              icon: SearchCheck,
              title: 'Hybrid Search & Grounding',
              body: 'Combines vector similarity search and BM25 keyword retrieval with reciprocal-rank fusion and a local reranker.',
            },
            {
              step: '03',
              icon: BookOpenCheck,
              title: 'Verify Every Source',
              body: 'Hover or click any inline citation to inspect the exact document, section heading path, page range, and verbatim excerpt side-by-side.',
            },
          ].map((item, idx) => {
            const Icon = item.icon;
            return (
              <motion.div
                key={item.step}
                initial={{ opacity: 0, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: 0.25 }}
                transition={{ duration: 0.34, delay: idx * 0.08 }}
                whileHover={{ y: -4 }}
                className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-6 shadow-2xs transition-colors hover:border-[var(--accent-border)] hover:shadow-md"
              >
                <div className="flex items-center justify-between">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent-border)]">
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="font-mono text-xs font-semibold text-[var(--text-muted)]">
                    {item.step}
                  </span>
                </div>
                <h3 className="mt-5 text-base font-semibold text-[var(--text-primary)]">
                  {item.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                  {item.body}
                </p>
              </motion.div>
            );
          })}
        </div>
      </section>

      <section
        id="privacy"
        className="border-y border-[var(--border-default)] bg-[var(--bg-sidebar)]/70"
      >
        <div className="mx-auto grid max-w-6xl grid-cols-1 gap-10 px-4 py-16 sm:px-6 sm:py-20 lg:grid-cols-12">
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.3 }}
            transition={{ duration: 0.35 }}
            className="lg:col-span-4"
          >
            <h2 className="font-serif text-3xl font-medium tracking-tight text-[var(--text-primary)]">
              Privacy &amp; Grounding Principles
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">
              Every design decision reflects how ViralLens Docs actually stores, indexes, and
              retrieves your data—no inflated claims.
            </p>
          </motion.div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-8">
            {[
              {
                icon: Lock,
                title: 'Per-user partitioned indexes',
                body: 'Vector partitions, keyword queries, and uploaded files are scoped strictly to your authenticated user ID.',
              },
              {
                icon: RefreshCw,
                title: 'Atomic version replacement',
                body: 'Re-uploading a filename replaces the previous version in one transaction so outdated passages are never retrieved.',
              },
              {
                icon: Trash2,
                title: 'Permanent deletion with citation scrubbing',
                body: 'Deleting a document removes the file, chunks, and index entries, and scrubs its excerpts from saved chat citations.',
              },
              {
                icon: ShieldAlert,
                title: 'Clear answers when document evidence is limited',
                body: 'The assistant can search again, read a file, or explain what the documents cover.',
              },
            ].map((item, idx) => {
              const Icon = item.icon;
              return (
                <motion.div
                  key={item.title}
                  initial={{ opacity: 0, y: 12 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true, amount: 0.25 }}
                  transition={{ duration: 0.3, delay: idx * 0.06 }}
                  whileHover={{ y: -2 }}
                  className="flex items-start gap-3.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-2xs transition-colors hover:border-[var(--border-strong)]"
                >
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                    <Icon className="h-4 w-4" />
                  </span>
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                      {item.title}
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                      {item.body}
                    </p>
                  </div>
                </motion.div>
              );
            })}
          </div>
        </div>
      </section>
    </>
  );
}
