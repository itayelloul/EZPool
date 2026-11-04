import { ScrollView, StyleSheet, Text } from 'react-native';
import { colors, font, space } from '../theme';
import { Card } from './Card';

/** Stand-in for screens built in later phases, listing what the screen will hold (Build Plan Section 5). */
export function Placeholder({ phase, items }: { phase: string; items: string[] }) {
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Card title={`Coming in ${phase}`}>
        {items.map(i => <Text key={i} style={styles.item}>• {i}</Text>)}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg },
  item: { fontSize: font.body, color: colors.text, lineHeight: 22 },
});
