import { useEffect, useState } from 'react';
import type { ErrorListener, Listener, Unsubscribe } from '../data/source';

export interface Subscription<T> {
  data: T | undefined;
  /** True until the first value (cached or live) arrives, or the listener fails. */
  loading: boolean;
  /** The value came from the on-device snapshot and has not been confirmed live. */
  fromCache: boolean;
  hasPendingWrites: boolean;
  /** The listener failed. data keeps the last good value, if any. */
  error: Error | null;
}

/** Holds the latest value from a live listener, with its snapshot metadata. */
export function useSubscription<T>(
  subscribe: (cb: Listener<T>, onError: ErrorListener) => Unsubscribe, deps: readonly unknown[],
): Subscription<T> {
  const [state, setState] = useState<Subscription<T>>({
    data: undefined, loading: true, fromCache: false, hasPendingWrites: false, error: null,
  });
  useEffect(() => {
    setState(s => ({ ...s, loading: true, error: null }));
    return subscribe(
      (data, meta) => setState({ data, loading: false, error: null, ...meta }),
      error => setState(s => ({ ...s, loading: false, error })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}
