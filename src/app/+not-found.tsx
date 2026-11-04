import { Link, Stack } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { colors, font, space } from '../theme';

export default function NotFound() {
  return (
    <View style={styles.wrap}>
      <Stack.Screen options={{ title: 'Not found' }} />
      <Text style={styles.text}>That screen does not exist.</Text>
      <Link href="/" style={styles.link}>Go to Home</Link>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md, backgroundColor: colors.bg },
  text: { fontSize: font.body, color: colors.text },
  link: { fontSize: font.body, color: colors.primary, fontWeight: '600' },
});
