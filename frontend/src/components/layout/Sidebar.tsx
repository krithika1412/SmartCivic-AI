import { useEffect } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  Building2,
  ClipboardList,
  FilePlus2,
  Landmark,
  LayoutDashboard,
  Map,
  MapPin,
  ShieldCheck,
  UserCircle,
  Users,
  X,
} from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { APP_NAME, ROLE_LABELS, SIDEBAR_NAV_ITEMS, type NavItemConfig } from '@/lib/constants';
import { cn } from '@/lib/utils';
import type { UserRole } from '@/types';

const ICON_MAP: Record<NavItemConfig['iconName'], React.ComponentType<{ className?: string }>> = {
  AlertTriangle,
  LayoutDashboard,
  FilePlus2,
  ClipboardList,
  MapPin,
  ShieldCheck,
  Building2,
  Map,
  Users,
  BarChart3,
  Bell,
  UserCircle,
};

interface SidebarProps {
  role: UserRole;
  isOpen: boolean;
  onClose: () => void;
}

export function Sidebar({ role, isOpen, onClose }: SidebarProps) {
  const navItems = SIDEBAR_NAV_ITEMS.filter((item) => item.roles.includes(role));

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [isOpen, onClose]);

  return (
    <>
      {/* Mobile backdrop */}
      {isOpen ? (
        <div
          className="fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-xs lg:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      ) : null}

      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-64 flex-col bg-navy-900 text-slate-100 transition-transform duration-200 lg:static lg:translate-x-0',
          isOpen ? 'translate-x-0' : '-translate-x-full',
        )}
        aria-label="Primary Sidebar Navigation"
      >
        {/* Brand header */}
        <div className="flex h-16 items-center justify-between border-b border-white/10 px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-600 text-white shadow-xs">
              <Landmark className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-bold tracking-tight text-white">{APP_NAME}</p>
              <p className="text-[11px] font-medium text-teal-300">{ROLE_LABELS[role]}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-300 hover:bg-white/10 hover:text-white lg:hidden"
            aria-label="Close navigation menu"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Navigation links */}
        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          {navItems.map((item) => {
            const Icon = ICON_MAP[item.iconName];
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={
                  item.to === '/citizen' ||
                  item.to === '/officer' ||
                  item.to === '/department' ||
                  item.to === '/supervisor' ||
                  item.to === '/admin'
                }
                onClick={onClose}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400',
                    isActive
                      ? 'bg-teal-600 text-white shadow-xs'
                      : 'text-slate-300 hover:bg-navy-700/70 hover:text-white',
                  )
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        {/* System footer */}
        <div className="border-t border-white/10 px-4 py-3 text-xs text-slate-400">
          <p className="font-medium text-slate-300">SmartCivic AI Portal</p>
          <p className="mt-0.5">Municipal Operations Suite</p>
        </div>
      </aside>
    </>
  );
}
