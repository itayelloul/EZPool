import { Stack, type ErrorBoundaryProps } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { DataProvider } from '../data/DataProvider';
import { colors, font, radius, space } from '../theme';

export default function RootLayout() {
  return (
    <DataProvider>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerTintColor: colors.primary, contentStyle: { backgroundColor: colors.bg } }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="supply" options={{ title: 'Supply and refill' }} />
        <Stack.Screen name="add-test" options={{ title: 'Add test' }} />
        <Stack.Screen name="calibration" options={{ title: 'Calibration' }} />
        <Stack.Screen name="setup" options={{ title: 'Setup' }} />
      </Stack>
    </DataProvider>
  );
}

/** Last-resort screen if a render crashes. The device is unaffected, so say so. */
export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
  return (
    <View style={styles.wrap}>
      <Text style={styles.title} accessibilityRole="header">Something went wrong in the app</Text>
      <Text style={styles.body}>Your pool is not affected. Dosing continues on the device.</Text>
      <Pressable onPress={retry} style={styles.button} accessibilityRole="button" accessibilityLabel="Try again">
        <Text style={styles.buttonText}>Try again</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md, backgroundColor: colors.bg },
  title: { fontSize: font.h2, fontWeight: '700', color: colors.text, textAlign: 'center' },
  body: { fontSize: font.body, color: colors.text, textAlign: 'center' },
  button: { backgroundColor: colors.primary, borderRadius: radius.sm, paddingHorizontal: space.xl, paddingVertical: space.md },
  buttonText: { color: colors.primaryText, fontWeight: '600', fontSize: font.body },
});
