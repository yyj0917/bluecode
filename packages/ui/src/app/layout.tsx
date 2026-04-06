import type { Metadata } from 'next';
import { Sidebar } from '@/components/layout/Sidebar';
import './globals.css';

export const metadata: Metadata = {
  title: 'BlueCode',
  description: 'AI-powered code review dashboard',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen antialiased">
        <div className="grid min-h-screen lg:grid-cols-[260px_1fr]">
          <div className="min-h-screen">
            <Sidebar />
          </div>
          <main className="min-h-screen bg-transparent">
            <div className="mx-auto min-h-screen max-w-7xl px-6 py-8 lg:px-10">{children}</div>
          </main>
        </div>
      </body>
    </html>
  );
}
