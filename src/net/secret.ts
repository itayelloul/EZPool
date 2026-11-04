/**
 * Per-device secret for signing LAN requests (Section 4.4). Stored in the OS keychain/keystore by pairing.
 * Until pairing exists (Section 4.3), a dev build can set EXPO_PUBLIC_DEV_DEVICE_SECRET; that value is bundled into
 * the app, so it is for the semester demo only.
 */
import * as SecureStore from 'expo-secure-store';

const key = (deviceId: string) => `ezpool.deviceSecret.${deviceId}`;

export async function getDeviceSecret(deviceId: string): Promise<string> {
  const stored = await SecureStore.getItemAsync(key(deviceId)).catch(() => null);
  const secret = stored ?? process.env.EXPO_PUBLIC_DEV_DEVICE_SECRET;
  if (!secret) throw new Error('This phone is not paired with the controller yet.');
  return secret;
}

export const saveDeviceSecret = (deviceId: string, secret: string) => SecureStore.setItemAsync(key(deviceId), secret);
