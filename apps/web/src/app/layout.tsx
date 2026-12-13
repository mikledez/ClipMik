import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import './globals.css';

export const metadata: Metadata = {
  title: 'ClipMik',
  description: 'Cut vertical clips from local stream recordings',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link href="/" className="brand">
            ClipMik
          </Link>
          <span className="muted">local clip maker</span>
        </header>
        <main className="container">{children}</main>
      </body>
    </html>
  );
}
