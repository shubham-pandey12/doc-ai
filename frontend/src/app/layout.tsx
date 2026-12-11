import type { Metadata } from 'next';
import { Inter, Newsreader, JetBrains_Mono } from 'next/font/google';
import { MotionRoot } from '@/components/MotionRoot';
import { ToastProvider } from '@/components/ToastProvider';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const newsreader = Newsreader({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-newsreader',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'ViralLens Docs — Grounded AI Document Intelligence',
  description:
    'Upload private PDF, TXT, and Markdown documents and ask natural-language questions with verifiable inline source citations.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // Browser extensions (e.g. Bitdefender's bis_* attributes) inject attributes before hydration.
    <html
      lang="en"
      data-scroll-behavior="smooth"
      className={`${inter.variable} ${newsreader.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <body
        className="min-h-screen bg-[var(--bg-canvas)] font-sans text-[var(--text-primary)] antialiased selection:bg-[#CCFBF1] selection:text-[#0F766E]"
        suppressHydrationWarning
      >
        <MotionRoot>
          <ToastProvider>{children}</ToastProvider>
        </MotionRoot>
      </body>
    </html>
  );
}
