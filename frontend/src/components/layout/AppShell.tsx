import { useState } from 'react';
import { Outlet } from 'react-router-dom';
import { ConfigurationNotice } from '@/components/common/ConfigurationNotice';
import { Sidebar } from '@/components/layout/Sidebar';
import { TopNav } from '@/components/layout/TopNav';
import { useAuth } from '@/contexts/AuthContext';

/**
 * Authenticated application shell with responsive navy sidebar, sticky top navigation,
 * skip-to-content accessibility link, and white/neutral content workspace.
 */
export function AppShell() {
  const { profile } = useAuth();
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  const role = profile?.role ?? 'citizen';

  return (
    <div className="flex min-h-screen bg-slate-100/70">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-teal-600 focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white focus:shadow-md"
      >
        Skip to main content
      </a>

      <Sidebar
        role={role}
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopNav onMenuToggle={() => setIsSidebarOpen((prev) => !prev)} />
        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 px-4 py-6 outline-none sm:px-6 lg:px-8"
        >
          <div className="mx-auto max-w-7xl">
            <ConfigurationNotice />
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
