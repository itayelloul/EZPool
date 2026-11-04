/** Confirmation dialog that also works on web, where React Native's Alert.alert does nothing. */
import { Alert, Platform } from 'react-native';

export function confirmAction(title: string, message: string, confirmText: string, onConfirm: () => void, destructive = false) {
  if (Platform.OS === 'web') {
    if (globalThis.confirm?.(`${title}\n\n${message}`)) onConfirm();
    return;
  }
  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: confirmText, style: destructive ? 'destructive' : 'default', onPress: onConfirm },
  ]);
}
