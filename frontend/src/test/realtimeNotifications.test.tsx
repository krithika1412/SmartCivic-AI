import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationItem } from '@/types';

const mockRemoveChannel = vi.fn().mockResolvedValue('ok');
const mockChannelFactory = vi.fn();

type MockChannelRecord = {
  topic: string;
  subscribed: boolean;
  onCallback: ((payload: { new?: unknown }) => void) | null;
  on: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
};

let createdChannels: MockChannelRecord[] = [];
const activeChannelsByTopic = new Map<string, MockChannelRecord>();

vi.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    channel: (topic: string) => mockChannelFactory(topic),
    removeChannel: (channel: unknown) => mockRemoveChannel(channel),
  },
}));

// Import after mocking @/lib/supabase so notificationService uses the controlled Realtime client mock
import { notificationService } from '@/services/notificationService';

function buildRealisticSupabaseMock() {
  createdChannels = [];
  activeChannelsByTopic.clear();

  mockChannelFactory.mockImplementation((topic: string) => {
    const existing = activeChannelsByTopic.get(topic);
    if (existing) {
      return existing;
    }

    const record: MockChannelRecord = {
      topic,
      subscribed: false,
      onCallback: null,
      on: vi.fn((_eventType: string, _filter: unknown, cb: (payload: { new?: unknown }) => void) => {
        // Reproduce exact @supabase/realtime-js guard that caused the post-login white screen
        if (record.subscribed) {
          throw new Error(`cannot add postgres_changes callbacks for realtime:${topic} after subscribe()`);
        }
        record.onCallback = cb;
        return record;
      }),
      subscribe: vi.fn((statusCb?: (status: string, err?: unknown) => void) => {
        record.subscribed = true;
        statusCb?.('SUBSCRIBED');
        return record;
      }),
    };

    activeChannelsByTopic.set(topic, record);
    createdChannels.push(record);
    return record;
  });

  mockRemoveChannel.mockImplementation(async (channel: MockChannelRecord) => {
    activeChannelsByTopic.delete(channel.topic);
    return 'ok';
  });
}

describe('notificationService.subscribeToUserNotifications (Realtime stability)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    buildRealisticSupabaseMock();
  });

  it('registers postgres_changes before subscribe() and shares one channel across concurrent subscribers', () => {
    const topNavHandler = vi.fn();
    const dashboardHandler = vi.fn();
    const pageHandler = vi.fn();

    const unsub1 = notificationService.subscribeToUserNotifications('user-123', topNavHandler);
    const unsub2 = notificationService.subscribeToUserNotifications('user-123', dashboardHandler);
    const unsub3 = notificationService.subscribeToUserNotifications('user-123', pageHandler);

    // Only a single Realtime channel should exist for user-123
    expect(createdChannels).toHaveLength(1);
    const ch = createdChannels[0];
    expect(ch.on).toHaveBeenCalledTimes(1);
    expect(ch.subscribe).toHaveBeenCalledTimes(1);
    expect(ch.on.mock.invocationCallOrder[0]).toBeLessThan(ch.subscribe.mock.invocationCallOrder[0]);

    // Broadcast incoming INSERT notification to all active subscribers safely
    const incoming: NotificationItem = {
      id: 'notif-1',
      user_id: 'user-123',
      complaint_id: 'cmp-1',
      title: 'Complaint Assigned',
      message: 'Assigned to Roads officer.',
      notification_type: 'assignment',
      is_read: false,
      created_at: '2026-12-03T10:00:00Z',
    };
    ch.onCallback?.({ new: incoming });

    expect(topNavHandler).toHaveBeenCalledWith(incoming);
    expect(dashboardHandler).toHaveBeenCalledWith(incoming);
    expect(pageHandler).toHaveBeenCalledWith(incoming);

    // Removing partial unmounts keeps the shared channel open until the last subscriber unmounts
    unsub1();
    unsub2();
    expect(mockRemoveChannel).not.toHaveBeenCalled();

    unsub3();
    expect(mockRemoveChannel).toHaveBeenCalledTimes(1);
    expect(mockRemoveChannel).toHaveBeenCalledWith(ch);

    // Repeated cleanup calls are idempotent
    unsub3();
    expect(mockRemoveChannel).toHaveBeenCalledTimes(1);
  });

  it('re-subscribes cleanly after logout/unmount without hitting after subscribe() errors', () => {
    const cb1 = vi.fn();
    const unsub1 = notificationService.subscribeToUserNotifications('user-abc', cb1);
    unsub1();

    const cb2 = vi.fn();
    expect(() => {
      const unsub2 = notificationService.subscribeToUserNotifications('user-abc', cb2);
      unsub2();
    }).not.toThrow();

    expect(createdChannels).toHaveLength(2);
    expect(createdChannels[0].topic).not.toBe(createdChannels[1].topic);
  });

  it('does not crash caller if Realtime initialization throws unexpectedly', () => {
    mockChannelFactory.mockImplementationOnce(() => {
      throw new Error('WebSocket unavailable in restricted browser');
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let unsub: (() => void) | undefined;
    expect(() => {
      unsub = notificationService.subscribeToUserNotifications('user-safe', vi.fn());
    }).not.toThrow();

    expect(typeof unsub).toBe('function');
    unsub?.();
    warnSpy.mockRestore();
  });
});
