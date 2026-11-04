/**
 * Build-time config. EXPO_PUBLIC_* values are inlined by Expo at bundle time.
 * Pairing is hardcoded to one device for the semester demo (Build Plan Section 4.3).
 */
export const DATA_SOURCE = (process.env.EXPO_PUBLIC_DATA_SOURCE ?? 'mock') as 'mock' | 'firebase';
export const DEV_DEVICE_ID = process.env.EXPO_PUBLIC_DEVICE_ID ?? 'demo-device';
