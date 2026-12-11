import { useCallback, useEffect } from 'react';
import { Bell, Check, CheckCheck, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { formatDateTime } from '@/lib/utils';
import { notificationService } from '@/services/notificationService';

export function NotificationsPage() {
  const { profile } = useAuth();
  const userId = profile?.id;
  const userRole = profile?.role;

  const query = useCallback(
    () => notificationService.listForUser(userId ?? '', userRole),
    [userId, userRole],
  );
  const { data, error, isLoading, refetch, setData } = useAsyncQuery(query, {
    enabled: Boolean(userId),
  });
  const items = data ?? [];

  useEffect(() => {
    if (!userId) return;
    return notificationService.subscribeToUserNotifications(
      userId,
      (incoming) => {
        setData((prev) => {
          const list = prev ?? [];
          if (list.some((n) => n.id === incoming.id)) return list;
          return [incoming, ...list];
        });
      },
      userRole,
    );
  }, [userId, userRole, setData]);

  const handleMarkRead = async (id: string) => {
    const res = await notificationService.markAsRead(id);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    setData((prev) =>
      (prev ?? []).map((item) => (item.id === id ? { ...item, is_read: true } : item)),
    );
    toast.success('Notification marked as read');
  };

  const handleMarkAllRead = async () => {
    if (!userId) return;
    const res = await notificationService.markAllAsRead(userId);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    setData((prev) => (prev ?? []).map((item) => ({ ...item, is_read: true })));
    toast.success('All notifications marked as read');
  };

  const unreadCount = items.filter((i) => !i.is_read).length;

  return (
    <div>
      <PageHeader
        title="Notifications"
        description="Real-time complaint status updates, routing alerts, feedback requests, and SLA escalation notices."
        actions={
          <>
            {unreadCount > 0 ? (
              <Button variant="outline" size="sm" onClick={handleMarkAllRead}>
                <CheckCheck className="h-3.5 w-3.5" />
                Mark All Read
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={refetch}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>Notification Feed</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <LoadingState message="Loading notifications..." />
          ) : error ? (
            <ErrorState message={error} onRetry={refetch} />
          ) : items.length === 0 ? (
            <EmptyState
              icon={<Bell className="h-6 w-6 text-slate-400" />}
              title="No notifications yet"
              description="Alerts from complaint submission, AI analysis, officer dispatch, SLA warnings, and resolution updates will appear here."
            />
          ) : (
            <div className="space-y-3">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 p-4 sm:flex-row sm:items-center"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-navy-900">{item.title}</p>
                      <Badge variant="default">{item.notification_type.replace('_', ' ')}</Badge>
                      {!item.is_read ? <Badge variant="teal">Unread</Badge> : null}
                    </div>
                    <p className="text-sm text-slate-600">{item.message}</p>
                    <p className="text-xs text-slate-400">{formatDateTime(item.created_at)}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {item.complaint_id &&
                    (profile?.role === 'citizen' ||
                      profile?.role === 'officer' ||
                      profile?.role === 'department_head' ||
                      profile?.role === 'admin') ? (
                      <Link
                        to={
                          profile.role === 'officer'
                            ? `/officer/queue/${item.complaint_id}`
                            : profile.role === 'department_head'
                              ? `/department/complaints/${item.complaint_id}`
                              : profile.role === 'admin'
                                ? `/admin/complaints/${item.complaint_id}`
                                : `/citizen/complaints/${item.complaint_id}`
                        }
                        onClick={() => {
                          if (!item.is_read) {
                            void handleMarkRead(item.id);
                          }
                        }}
                      >
                        <Button variant="outline" size="sm">
                          View Ticket
                        </Button>
                      </Link>
                    ) : null}
                    {!item.is_read ? (
                      <Button variant="outline" size="sm" onClick={() => handleMarkRead(item.id)}>
                        <Check className="h-3.5 w-3.5" />
                        Mark Read
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
