import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { fmtMinuteOfDay } from '../lib/display';
import type { UserProfile } from '../data/types';
import { colors, font, radius, space } from '../theme';
import { Card } from './Card';

const STEP = 30;

/** Push and email toggles plus quiet hours (Section 5.4). Quiet hours hold warnings only; safety alerts always send. */
export function NotificationSettings({ user, onChange }: {
  user: UserProfile; onChange: (patch: Partial<UserProfile>) => void;
}) {
  const quietOn = user.quietStartMin !== user.quietEndMin;
  const shift = (key: 'quietStartMin' | 'quietEndMin', by: number) =>
    onChange({ [key]: (((user[key] + by) % 1440) + 1440) % 1440 });
  return (
    <Card title="Notifications">
      <Row label="Push notifications">
        <Switch value={user.notifyPush} onValueChange={v => onChange({ notifyPush: v })}
          accessibilityLabel="Push notifications" />
      </Row>
      <Row label="Email">
        <Switch value={user.notifyEmail} onValueChange={v => onChange({ notifyEmail: v })} accessibilityLabel="Email" />
      </Row>
      <Row label="Quiet hours">
        <Switch value={quietOn} accessibilityLabel="Quiet hours"
          onValueChange={v => onChange(v ? { quietStartMin: 22 * 60, quietEndMin: 7 * 60 } : { quietEndMin: user.quietStartMin })} />
      </Row>
      {quietOn && (
        <>
          <TimeStepper label="From" min={user.quietStartMin} onStep={by => shift('quietStartMin', by)} />
          <TimeStepper label="Until" min={user.quietEndMin} onStep={by => shift('quietEndMin', by)} />
        </>
      )}
      <Text style={styles.note}>
        Safety alerts always send, even during quiet hours. Alerts held during quiet hours still appear here right away.
      </Text>
    </Card>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <View style={styles.row}><Text style={styles.label}>{label}</Text>{children}</View>;
}

function TimeStepper({ label, min, onStep }: { label: string; min: number; onStep: (by: number) => void }) {
  const time = fmtMinuteOfDay(min);
  return (
    <View style={styles.row} accessible accessibilityRole="adjustable" accessibilityLabel={`Quiet hours ${label.toLowerCase()}`}
      accessibilityValue={{ text: time }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={e => onStep(e.nativeEvent.actionName === 'increment' ? STEP : -STEP)}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.stepper}>
        <Pressable onPress={() => onStep(-STEP)} style={styles.stepBtn} accessibilityRole="button" accessibilityLabel={`${label} earlier`}>
          <Text style={styles.stepText}>−</Text>
        </Pressable>
        <Text style={styles.time}>{time}</Text>
        <Pressable onPress={() => onStep(STEP)} style={styles.stepBtn} accessibilityRole="button" accessibilityLabel={`${label} later`}>
          <Text style={styles.stepText}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 40 },
  label: { fontSize: font.body, color: colors.text },
  note: { fontSize: font.small, color: colors.textMuted, lineHeight: 18 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  stepBtn: {
    width: 36, height: 36, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border,
    alignItems: 'center', justifyContent: 'center',
  },
  stepText: { fontSize: font.h2, color: colors.primary },
  time: { fontSize: font.body, color: colors.text, minWidth: 80, textAlign: 'center', fontVariant: ['tabular-nums'] },
});
