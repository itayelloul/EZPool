import { useNetInfo } from '@react-native-community/netinfo';
import { describeConnection, type ConnectionView } from '../lib/connection';
import type { Device } from '../data/types';
import type { Subscription } from './useSubscription';

/** Phone network (NetInfo) plus device heartbeat. Unknown reachability counts as online. */
export function useConnection(device: Subscription<Device | null>, nowMs: number): ConnectionView | null {
  const net = useNetInfo();
  if (!device.data) return null;
  const phoneOnline = net.isConnected !== false && net.isInternetReachable !== false;
  return describeConnection({
    phoneOnline, fromCache: device.fromCache, nowMs,
    lastSeenMs: device.data.status.lastSeen, flowOk: device.data.status.flowOk,
  });
}
