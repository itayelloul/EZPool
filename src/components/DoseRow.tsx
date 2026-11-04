import { StyleSheet, Text, View } from 'react-native';
import { clockTime, shortDate } from '../lib/display';
import { doseReasonText, fmtFc, fmtFlOz, fmtMl, fmtPh } from '../lib/format';
import type { Dose } from '../data/types';
import { colors, font, radius, space } from '../theme';
import { Pill } from './Pill';

/** One dose log entry: what happened, why, and the readings before and after. */
export function DoseRow({ dose, fcTargetPpm }: { dose: Dose; fcTargetPpm: number }) {
  const skipped = dose.status === 'skipped';
  const before = dose.chem === 'chlorine' ? dose.fcBefore : dose.phBefore;
  const after = dose.chem === 'chlorine' ? dose.fcAfter : dose.phAfter;
  const fmt = (v: number) => (dose.chem === 'chlorine' ? fmtFc(v) : `pH ${fmtPh(v)}`);
  const metaText = skipped ? '' : `${fmtMl(dose.ml)}${before != null ? `, before ${fmt(before)}, after ${after != null ? fmt(after) : 'pending'}` : ''}.`;
  return (
    <View style={styles.row} accessible
      accessibilityLabel={`${shortDate(dose.ts)} ${clockTime(dose.ts)}. ${doseReasonText(dose, fcTargetPpm)} ${metaText}`}>
      <View style={styles.top}>
        <Pill text={skipped ? 'Skipped' : dose.chem === 'chlorine' ? 'Chlorine' : 'Acid'}
          tone={skipped ? 'warn' : 'neutral'} />
        <Text style={styles.time}>{shortDate(dose.ts)} · {clockTime(dose.ts)}</Text>
      </View>
      <Text style={styles.text}>{doseReasonText(dose, fcTargetPpm)}</Text>
      {!skipped && (
        <Text style={styles.meta}>
          {fmtMl(dose.ml)} ({fmtFlOz(dose.ml)})
          {before != null ? ` · before ${fmt(before)} · after ${after != null ? fmt(after) : 'pending'}` : ''}
        </Text>
      )}
      {dose.forecastNote && <Text style={styles.meta}>{dose.forecastNote}</Text>}
      {dose.reason === 'skipped_pending_dose_covers' && (
        <View style={styles.explainer}>
          <Text style={styles.explainerTitle}>Pending chemical</Text>
          <Text style={styles.meta}>
            Chlorine takes time to mix through the whole pool, so the sensor sees an earlier dose a little at a time.
            The device counts what is still mixing before it adds more, which keeps it from overdosing.
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingVertical: space.md, gap: 6 },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  time: { fontSize: font.small, color: colors.textMuted },
  text: { fontSize: font.body, color: colors.text, lineHeight: 21 },
  meta: { fontSize: font.small, color: colors.textMuted, lineHeight: 18 },
  explainer: { backgroundColor: colors.neutralBg, borderRadius: radius.sm, padding: space.sm, gap: 2 },
  explainerTitle: { fontSize: font.small, fontWeight: '600', color: colors.text },
});
