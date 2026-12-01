import { useCallback, useEffect, useState } from 'react';
import type { ServiceResult } from '@/types';

interface UseAsyncQueryOptions {
  enabled?: boolean;
}

interface UseAsyncQueryResult<T> {
  data: T | null;
  error: string | null;
  isLoading: boolean;
  refetch: () => Promise<void>;
  setData: React.Dispatch<React.SetStateAction<T | null>>;
}

/**
 * Shared async query hook for service calls returning `ServiceResult<T>`.
 */
export function useAsyncQuery<T>(
  queryFn: () => Promise<ServiceResult<T>>,
  options: UseAsyncQueryOptions = {},
): UseAsyncQueryResult<T> {
  const { enabled = true } = options;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(enabled);

  const execute = useCallback(async () => {
    if (!enabled) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    const res = await queryFn();
    if (res.error) {
      setError(res.error);
      setData(null);
    } else {
      setError(null);
      setData(res.data);
    }
    setIsLoading(false);
  }, [enabled, queryFn]);

  useEffect(() => {
    let active = true;
    if (!enabled) {
      return () => {
        active = false;
      };
    }

    void (async () => {
      const res = await queryFn();
      if (!active) return;
      if (res.error) {
        setError(res.error);
        setData(null);
      } else {
        setError(null);
        setData(res.data);
      }
      setIsLoading(false);
    })();

    return () => {
      active = false;
    };
  }, [enabled, queryFn]);

  return { data, error, isLoading, refetch: execute, setData };
}
