import { useEffect, useRef, useState } from 'react';
import { Bell, ChevronDown, LogOut, Menu, UserCircle } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/contexts/AuthContext';
import { ROLE_LABELS } from '@/lib/constants';
import { formatDateTime, getInitials } from '@/lib/utils';
import { notificationService } from '@/services/notificationService';
import type { NotificationItem } from '@/types';

interface TopNavProps {
  onMenuToggle: () => void;
}

export function TopNav({ onMenuToggle }: TopNavProps) {
  const { profile, signOut } = useAuth();
  const navigate = useNavigate();

  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifError, setNotifError] = useState<string | null>(null);
  const [isLoadingNotifs, setIsLoadingNotifs] = useState(false);

  const notifRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(event.target as Node)) {
        setIsNotifOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(event.target as Node)) {
        setIsProfileOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsNotifOpen(false);
        setIsProfileOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!profile?.id) return;
    let active = true;

    const loadNotifications = async () => {
      setIsLoadingNotifs(true);
      try {
        const res = await notificationService.listForUser(profile.id, profile.role);
        if (!active) return;
        if (res.error) {
          setNotifError(res.error);
          setNotifications([]);
        } else {
          setNotifError(null);
          setNotifications(res.data ?? []);
        }
      } catch (err) {
        if (!active) return;
        setNotifError(err instanceof Error ? err.message : 'Unable to load notifications.');
        setNotifications([]);
      } finally {
        if (active) setIsLoadingNotifs(false);
      }
    };

    void loadNotifications();
    const unsubscribe = notificationService.subscribeToUserNotifications(
      profile.id,
      (incoming) => {
        setNotifications((prev) =>
          prev.some((item) => item.id === incoming.id) ? prev : [incoming, ...prev],
        );
        toast.info(incoming.title, { description: incoming.message });
      },
      profile.role,
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [profile?.id, profile?.role]);

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  const handleNotificationClick = (item: NotificationItem) => {
    setIsNotifOpen(false);
    if (!item.is_read && notificationService.markAsRead) {
      setNotifications((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, is_read: true } : n)),
      );
      void notificationService.markAsRead(item.id);
    }
    if (item.complaint_id) {
      if (profile?.role === 'officer') {
        navigate(`/officer/queue/${item.complaint_id}`);
      } else if (profile?.role === 'citizen') {
        navigate(`/citizen/complaints/${item.complaint_id}`);
      } else if (profile?.role === 'department_head') {
        navigate(`/department/complaints/${item.complaint_id}`);
      } else if (profile?.role === 'admin') {
        navigate(`/admin/complaints/${item.complaint_id}`);
      } else {
        navigate('/notifications');
      }
    } else {
      navigate('/notifications');
    }
  };

  const handleSignOut = async () => {
    setIsProfileOpen(false);
    await signOut();
    toast.success('Signed out of SmartCivic AI');
    navigate('/login');
  };

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-slate-200 bg-white px-4 sm:px-6">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onMenuToggle}
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 lg:hidden"
          aria-label="Open navigation menu"
        >
          <Menu className="h-5 w-5" />
        </button>
        <div className="hidden sm:flex sm:items-center sm:gap-2">
          <span className="text-sm font-semibold text-navy-900">Municipal Operations Console</span>
          {profile ? <Badge variant="teal">{ROLE_LABELS[profile.role]}</Badge> : null}
        </div>
      </div>

      <div className="flex items-center gap-2 sm:gap-3">
        {/* Notifications dropdown */}
        <div className="relative" ref={notifRef}>
          <button
            type="button"
            onClick={() => setIsNotifOpen((prev) => !prev)}
            className="relative inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-navy-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
            aria-label="Toggle notifications"
            aria-expanded={isNotifOpen}
            aria-haspopup="true"
          >
            <Bell className="h-4 w-4" />
            {unreadCount > 0 ? (
              <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-teal-600 px-1 text-[10px] font-bold text-white">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            ) : null}
          </button>

          {isNotifOpen ? (
            <div className="absolute right-0 mt-2 w-80 rounded-xl border border-slate-200 bg-white p-3 shadow-lg">
              <div className="mb-2 flex items-center justify-between border-b border-slate-100 pb-2">
                <span className="text-sm font-semibold text-navy-900">Notifications</span>
                <Link
                  to="/notifications"
                  onClick={() => setIsNotifOpen(false)}
                  className="text-xs font-medium text-teal-600 hover:text-teal-700"
                >
                  View all
                </Link>
              </div>
              {isLoadingNotifs ? (
                <p className="py-6 text-center text-xs text-slate-500">Loading notifications...</p>
              ) : notifError ? (
                <p className="py-4 text-xs text-slate-500">
                  Notifications unavailable: {notifError}
                </p>
              ) : notifications.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-500">No notifications yet.</p>
              ) : (
                <ul className="max-h-64 space-y-2 overflow-y-auto">
                  {notifications.slice(0, 5).map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => handleNotificationClick(item)}
                        className={`w-full cursor-pointer rounded-lg border p-2.5 text-left text-xs transition-colors hover:border-teal-300 ${
                          item.is_read
                            ? 'border-slate-100 bg-slate-50'
                            : 'border-teal-200 bg-teal-50/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <p className="font-semibold text-navy-900">{item.title}</p>
                          {!item.is_read ? <Badge variant="teal">New</Badge> : null}
                        </div>
                        <p className="mt-0.5 text-slate-600">{item.message}</p>
                        <p className="mt-1 text-[11px] text-slate-400">
                          {formatDateTime(item.created_at)}
                        </p>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>

        {/* Profile menu */}
        <div className="relative" ref={profileRef}>
          <button
            type="button"
            onClick={() => setIsProfileOpen((prev) => !prev)}
            className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-left hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
            aria-label="Open profile menu"
            aria-expanded={isProfileOpen}
            aria-haspopup="menu"
          >
            <div className="flex h-7 w-7 items-center justify-center rounded-full bg-navy-800 text-xs font-semibold text-white">
              {getInitials(profile?.full_name, profile?.email)}
            </div>
            <div className="hidden text-xs md:block">
              <p className="font-semibold text-navy-900 leading-tight">
                {profile?.full_name ?? 'User'}
              </p>
              <p className="text-slate-500 leading-tight">{profile?.email ?? ''}</p>
            </div>
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          </button>

          {isProfileOpen ? (
            <div className="absolute right-0 mt-2 w-56 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
              <div className="border-b border-slate-100 px-3 py-2">
                <p className="truncate text-sm font-semibold text-navy-900">
                  {profile?.full_name}
                </p>
                <p className="truncate text-xs text-slate-500">{profile?.email}</p>
              </div>
              <Link
                to="/profile"
                onClick={() => setIsProfileOpen(false)}
                className="mt-1 flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-700 hover:bg-slate-100"
              >
                <UserCircle className="h-4 w-4 text-slate-500" />
                <span>My Profile</span>
              </Link>
              <button
                type="button"
                onClick={handleSignOut}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-red-600 hover:bg-red-50 cursor-pointer"
              >
                <LogOut className="h-4 w-4" />
                <span>Sign Out</span>
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
