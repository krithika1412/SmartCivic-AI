import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import type { NotificationItem, ServiceResult, UserRole } from '@/types';

type NotificationListener = (item: NotificationItem) => void;

interface UserNotificationSubscription {
  channel: RealtimeChannel;
  listeners: Set<NotificationListener>;
}

const CITIZEN_ONLY_TITLE_PATTERNS = [
  /^Complaint Submitted:/i,
  /^AI Analysis Completed:/i,
  /^Complaint\s+.+\s+(Triaged|Assigned|Submitted)$/i,
  /^Officer Accepted:/i,
  /^Work Started:/i,
  /^Your Complaint Has Been Resolved!/i,
  /^Feedback Requested:/i,
  /^Additional Information Requested:/i,
  /^Complaint\s+.+\s+Put On Hold$/i,
  /^Complaint\s+.+\s+Rejected$/i,
  /^Complaint Closed:/i,
  /^Officer Update on /i,
  /^Officer Assigned for /i,
  /^Escalation Update:/i,
  /^Supervisor Reviewed Verification:/i,
  /^Complaint\s+.+\s+Escalated$/i,
];

const OFFICER_ONLY_TITLE_PATTERNS = [
  /^New Ticket Assigned:/i,
  /^\[HIGH PRIORITY\] Assigned /i,
  /^Ticket Assigned:/i,
  /^Potential Duplicate Suggestion:/i,
  /^Duplicate Complaint Linked:/i,
  /^Supporting Report Received:/i,
  /^SLA Warning:/i,
  /^Action Required — Reopened:/i,
  /^Work Approved:/i,
  /^Supervisor Escalation Response:/i,
  /^Complaint Cancelled:/i,
  /^Complaint Reopened by Citizen:/i,
];

const SUPERVISOR_ONLY_TITLE_PATTERNS = [
  /^\[HIGH SEVERITY ESCALATION\]/i,
  /^Escalated Complaint:/i,
  /^Approved Escalation:/i,
  /^Routing Review Alert:/i,
  /^Unacknowledged Ticket Escalated:/i,
  /^SLA Breach Escalation/i,
  /^Disputed Partial Resolution:/i,
  /^Assistance \/ Reassignment Requested:/i,
  /^Repeated Unresolved Complaint:/i,
];

const DEPT_HEAD_ONLY_TITLE_PATTERNS = [
  /^\[HIGH PRIORITY\] Department Ticket /i,
  /^Department Ticket Routed:/i,
];

/**
 * Verifies whether a notification belongs to the signed-in user's role.
 * Mirrors PostgreSQL `notifications_select_own_or_admin` RLS policy and safely handles
 * legacy rows where `target_role` is null.
 */
export function isNotificationAllowedForRole(
  item: NotificationItem,
  role?: UserRole | null,
): boolean {
  if (!role || role === 'admin') {
    return true;
  }

  if (item.target_role) {
    return item.target_role === role;
  }

  const title = item.title ?? '';

  if (role === 'officer') {
    if (
      item.notification_type === 'feedback_request' ||
      item.notification_type === 'info_request' ||
      item.notification_type === 'resolution'
    ) {
      return false;
    }
    if (
      CITIZEN_ONLY_TITLE_PATTERNS.some((rx) => rx.test(title)) ||
      SUPERVISOR_ONLY_TITLE_PATTERNS.some((rx) => rx.test(title)) ||
      DEPT_HEAD_ONLY_TITLE_PATTERNS.some((rx) => rx.test(title))
    ) {
      return false;
    }
    // Citizen reopening/hold status updates have title `Complaint Reopened: SC-...`
    if (/^Complaint Reopened:/i.test(title) && item.notification_type === 'status_update') {
      return false;
    }
    return true;
  }

  if (role === 'citizen') {
    if (
      OFFICER_ONLY_TITLE_PATTERNS.some((rx) => rx.test(title)) ||
      SUPERVISOR_ONLY_TITLE_PATTERNS.some((rx) => rx.test(title)) ||
      DEPT_HEAD_ONLY_TITLE_PATTERNS.some((rx) => rx.test(title))
    ) {
      return false;
    }
    return true;
  }

  if (role === 'supervisor') {
    if (
      CITIZEN_ONLY_TITLE_PATTERNS.some((rx) => rx.test(title)) ||
      OFFICER_ONLY_TITLE_PATTERNS.some((rx) => rx.test(title))
    ) {
      return false;
    }
    return true;
  }

  if (role === 'department_head') {
    if (CITIZEN_ONLY_TITLE_PATTERNS.some((rx) => rx.test(title))) {
      return false;
    }
    return true;
  }

  return true;
}

/**
 * Inserts one or more notifications with explicit `target_role`, falling back gracefully if
 * migration `0016` has not yet added `target_role` to PostgreSQL.
 */
export async function insertRoleNotifications(
  rows: Array<Record<string, unknown>>,
): Promise<void> {
  if (!supabase || rows.length === 0) return;

  const { error } = await supabase.from('notifications').insert(rows);
  if (error && /target_role/i.test(error.message)) {
    const legacyRows = rows.map((row) => {
      const rest = { ...row };
      delete rest.target_role;
      return rest;
    });
    await supabase.from('notifications').insert(legacyRows);
  }
}

// Track one active Realtime channel per userId across all mounted components (TopNav, dashboards, NotificationsPage)
// so concurrent mounts never call `.on('postgres_changes', ...)` on an already-subscribed channel.
const activeUserSubscriptions = new Map<string, UserNotificationSubscription>();
let channelInstanceSeq = 0;

/** Real-time and persistent notifications service backed by Supabase. */
export const notificationService = {
  async listForUser(
    userId: string,
    role?: UserRole,
  ): Promise<ServiceResult<NotificationItem[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    try {
      let query = supabase
        .from('notifications')
        .select(
          'id, user_id, complaint_id, title, message, notification_type, target_role, is_read, created_at',
        )
        .eq('user_id', userId);

      if (role && role !== 'admin' && typeof query.or === 'function') {
        query = query.or(`target_role.eq.${role},target_role.is.null`);
      }

      let { data, error } = await query
        .order('created_at', { ascending: false })
        .limit(30);

      if (error && /target_role/i.test(error.message)) {
        const legacyRes = await supabase
          .from('notifications')
          .select('id, user_id, complaint_id, title, message, notification_type, is_read, created_at')
          .eq('user_id', userId)
          .order('created_at', { ascending: false })
          .limit(30);
        data = (legacyRes.data ?? []).map((item) => ({ ...item, target_role: null }));
        error = legacyRes.error;
      }

      if (error) {
        return { data: null, error: error.message };
      }

      const rows = ((data ?? []) as NotificationItem[]).filter((item) =>
        isNotificationAllowedForRole(item, role),
      );
      return { data: rows, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Unable to load notifications.',
      };
    }
  },

  async markAsRead(notificationId: string): Promise<ServiceResult<null>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { error } = await supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('id', notificationId);

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: null, error: null };
  },

  async markAllAsRead(userId: string): Promise<ServiceResult<null>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { error } = await supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('user_id', userId)
      .eq('is_read', false);

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: null, error: null };
  },

  /**
   * Subscribe to real-time INSERT notifications for `userId`.
   * Reuses a single shared channel per user, always attaches `.on('postgres_changes', ...)`
   * strictly BEFORE calling `.subscribe()`, and safely removes the channel once all listeners unmount.
   */
  subscribeToUserNotifications(
    userId: string,
    onInsert: NotificationListener,
    role?: UserRole,
  ): () => void {
    const client = supabase;
    if (!client || !userId) {
      return () => undefined;
    }

    const scopedListener: NotificationListener = (item) => {
      if (isNotificationAllowedForRole(item, role)) {
        onInsert(item);
      }
    };

    try {
      let entry = activeUserSubscriptions.get(userId);

      if (!entry) {
        const listeners = new Set<NotificationListener>([scopedListener]);
        // Monotonic topic prevents Supabase RealtimeClient from returning a dying/subscribed channel instance
        const channelTopic = `notifications:${userId}:${++channelInstanceSeq}`;
        const channel = client.channel(channelTopic);

        // Register all postgres_changes listeners BEFORE calling .subscribe()
        channel.on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'notifications',
            filter: `user_id=eq.${userId}`,
          },
          (payload) => {
            if (!payload?.new) return;
            const item = payload.new as NotificationItem;
            const current = activeUserSubscriptions.get(userId);
            if (!current) return;
            for (const listener of Array.from(current.listeners)) {
              try {
                listener(item);
              } catch (listenerErr) {
                console.warn('Notification listener callback error:', listenerErr);
              }
            }
          },
        );

        entry = { channel, listeners };
        activeUserSubscriptions.set(userId, entry);

        channel.subscribe((status, err) => {
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            console.warn(`Notification realtime subscription ${status.toLowerCase()}`, err);
          }
        });
      } else {
        entry.listeners.add(scopedListener);
      }

      const activeEntry = entry;
      let cleaned = false;

      return () => {
        if (cleaned) return;
        cleaned = true;

        activeEntry.listeners.delete(scopedListener);
        if (activeEntry.listeners.size === 0) {
          if (activeUserSubscriptions.get(userId) === activeEntry) {
            activeUserSubscriptions.delete(userId);
          }
          try {
            void client.removeChannel(activeEntry.channel);
          } catch (cleanupErr) {
            console.warn('Failed to remove notification channel cleanly:', cleanupErr);
          }
        }
      };
    } catch (err) {
      console.warn('Failed to initialize realtime notifications subscription:', err);
      return () => undefined;
    }
  },
};
