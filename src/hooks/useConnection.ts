import { useNetInfo } from '@react-native-community/netinfo';
import { describeBleConnection, describeConnection, type ConnectionView } from '../lib/connection';
import type { Device } from '../data/types';
import { useBle } from './useBle';
import type { Subscription } from './useSubscription';

/** Phone network (NetInfo) plus device heartbeat; in the Bluetooth build, the Bluetooth link instead.
 *  Unknown reachability counts as online. */
export function useConnection(device: Subscription<Device | null>, nowMs: number): ConnectionView | null {
  const net = useNetInfo();
  const ble = useBle();
  if (!device.data) return null;
  if (ble) return describeBleConnection({ link: ble.link, lastSeenMs: ble.lastSeenMs, nowMs, error: ble.linkError });
  const phoneOnline = net.isConnected !== false && net.isInternetReachable !== false;
  return describeConnection({
    phoneOnline, fromCache: device.fromCache, nowMs,
    lastSeenMs: device.data.status.lastSeen, flowOk: device.data.status.flowOk,
  });
}
