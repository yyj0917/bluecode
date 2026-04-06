'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const navigation = [
  { href: '/', label: 'Dashboard' },
  { href: '/workflow', label: 'Workflow' },
  { href: '/history', label: 'History' },
  { href: '/tokens', label: 'Tokens' },
];

function isActive(pathname: string, href: string): boolean {
  if (href === '/') {
    return pathname === '/';
  }

  return pathname.startsWith(href);
}

export function Sidebar() {
  const pathname = usePathname();

  return (
    <aside className="flex h-full w-full flex-col border-r border-white/10 bg-[var(--color-sidebar)] text-slate-100">
      <div className="border-b border-white/10 px-5 py-6">
        <Link href="/" className="text-lg font-semibold tracking-tight text-white">
          🔵 BlueCode
        </Link>
      </div>

      <nav className="flex-1 px-3 py-4">
        <ul className="space-y-1">
          {navigation.map((item) => {
            const active = isActive(pathname, item.href);

            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  className={[
                    'flex items-center rounded-[var(--radius-card)] px-3 py-2 text-sm font-medium transition',
                    active
                      ? 'bg-[var(--color-sidebar-active)] text-white shadow-[var(--shadow-card)]'
                      : 'text-slate-300 hover:bg-white/5 hover:text-white',
                  ].join(' ')}
                >
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="border-t border-white/10 px-5 py-4 text-xs text-slate-400">v0.1.0</div>
    </aside>
  );
}
