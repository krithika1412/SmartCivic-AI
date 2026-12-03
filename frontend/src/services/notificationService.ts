import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import type { NotificationItem, ServiceResult } from '@/types';

type NotificationListener = (item: NotificationItem) => void;

interface UserNotificationSubscription {
  channel: RealtimeChannel;
  listeners: Set<NotificationListener>;
}

// Track one active Realtime channel per userId across all mounted components (TopNav, dashboards, NotificationsPage)
// so concurrent mounts never call `.on('postgres_changes', ...)` on an already-subscribed channel.
const activeUserSubscriptions = new Map<string, UserNotificationSubscription>();
let channelInstanceSeq = 0;

/** Real-time and persistent notifications service backed by Supabase. */
export const notificationService = {
  async listForUser(userId: string): Promise<ServiceResult<NotificationItem[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    try {
      const { data, error } = await supabase
        .from('notifications')
        .select('id, user_id, complaint_id, title, message, notification_type, is_read, created_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(30);

      if (error) {
        return { data: null, error: error.message };
      }

      return { data: (data ?? []) as NotificationItem[], error: null };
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
  ): () => void {
    const client = supabase;
    if (!client || !userId) {
      return () => undefined;
    }

    try {
      let entry = activeUserSubscriptions.get(userId);

      if (!entry) {
        const listeners = new Set<NotificationListener>([onInsert]);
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
        entry.listeners.add(onInsert);
      }

      const activeEntry = entry;
      let cleaned = false;

      return () => {
        if (cleaned) return;
        cleaned = true;

        activeEntry.listeners.delete(onInsert);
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
