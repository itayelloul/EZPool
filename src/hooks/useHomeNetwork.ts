import { useNetInfo } from '@react-native-community/netinfo';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useData } from '../data/DataProvider';
import { HOME_CHECK_CACHE_MS, createHomeNetworkChecker, createHttpLocalDevice, type LocalDevice } from '../net/local';
import { getDeviceSecret } from '../net/secret';
import { useDevice } from './data';

/** The controller's LAN API: the mock controller in mock mode, otherwise signed HTTP to status.lanIp. */
export function useLocalDevice(): LocalDevice | null {
  const { mockLocal, deviceId } = useData();
  const device = useDevice();
  const lanIp = device.data?.status.lanIp;
  return useMemo(() => {
    if (mockLocal) return mockLocal;
    if (!lanIp) return null;
    return createHttpLocalDevice({ lanIp, secret: () => getDeviceSecret(deviceId) });
  }, [mockLocal, lanIp, deviceId]);
}

export type HomeState = 'checking' | 'home' | 'away';

/**
 * Whether manual dose and calibration are available (constraint 8): Wi-Fi and the controller answering.
 * Re-checks when the network changes and every 10 s while the screen is mounted.
 */
export function useHomeNetwork(): { state: HomeState; device: LocalDevice | null; recheck: () => void } {
  const { mockLocal } = useData();
  const net = useNetInfo();
  const device = useLocalDevice();
  const checker = useRef(createHomeNetworkChecker());
  const [state, setState] = useState<HomeState>('checking');
  const [tick, setTick] = useState(0);
  // The mock controller has no real network, so only its reachable flag counts.
  const onWifi = !!mockLocal || net.type === 'wifi' || net.type === 'ethernet';
  const reachableKey = mockLocal ? String(mockLocal.reachable) : '';

  useEffect(() => {
    let live = true;
    checker.current(onWifi, device, `${net.type}|${reachableKey}|${tick}`).then(ok => { if (live) setState(ok ? 'home' : 'away'); });
    return () => { live = false; };
  }, [onWifi, device, net.type, reachableKey, tick]);

  useEffect(() => {
    const t = setInterval(() => setTick(x => x + 1), HOME_CHECK_CACHE_MS);
    // The demo's "simulate away from home" switch re-checks every screen at once.
    const off = mockLocal?.onReachableChange(() => setTick(x => x + 1));
    return () => { clearInterval(t); off?.(); };
  }, [mockLocal]);

  return { state, device: state === 'home' ? device : null, recheck: () => setTick(x => x + 1) };
}
