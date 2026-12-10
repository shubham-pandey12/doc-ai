import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'ViralLens Docs',
  description: 'Multi-user chat with your documents using RAG',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // Browser extensions (e.g. Bitdefender's bis_* attributes) inject attributes before hydration.
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen bg-neutral-50 text-neutral-900 antialiased" suppressHydrationWarning>
        {children}
      </body>
    </html>
  );
}
