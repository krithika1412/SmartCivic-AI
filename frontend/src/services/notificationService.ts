import { supabase } from '@/lib/supabase';
import type { NotificationItem, ServiceResult } from '@/types';

/** Real-time and persistent notifications service backed by Supabase. */
export const notificationService = {
  async listForUser(userId: string): Promise<ServiceResult<NotificationItem[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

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

  subscribeToUserNotifications(
    userId: string,
    onInsert: (item: NotificationItem) => void,
  ): () => void {
    if (!supabase || !userId) {
      return () => undefined;
    }

    const channel = supabase
      .channel(`notifications:${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          if (payload.new) {
            onInsert(payload.new as NotificationItem);
          }
        },
      )
      .subscribe();

    return () => {
      void supabase?.removeChannel(channel);
    };
  },
};
