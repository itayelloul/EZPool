import { StyleSheet, Text, View } from 'react-native';
import type { Tone } from '../lib/display';
import { font, radius, space, toneColors } from '../theme';

export function Pill({ text, tone = 'neutral' }: { text: string; tone?: Tone }) {
  const c = toneColors[tone];
  return (
    <View style={[styles.pill, { backgroundColor: c.bg }]}>
      <Text style={[styles.text, { color: c.fg }]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { borderRadius: radius.pill, paddingHorizontal: space.sm + 2, paddingVertical: 3, alignSelf: 'flex-start' },
  text: { fontSize: font.small, fontWeight: '600' },
});
