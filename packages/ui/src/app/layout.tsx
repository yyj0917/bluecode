import type { Metadata } from 'next';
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
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
