import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import type { NearbyState } from '../hooks/useNearbyController';
import { colors, font, radius, space } from '../theme';
import { Card } from './Card';

export function Field({ label, error, warning, hint, ...input }: TextInputProps & {
  label: string; error?: string | null; warning?: string | null; hint?: string;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput {...input} accessibilityLabel={label}
        style={[styles.input, !!error && styles.inputError, input.editable === false && styles.inputDisabled]}
        placeholderTextColor={colors.textMuted} />
      {error ? <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text>
        : warning ? <Text style={styles.warning}>{warning}</Text>
          : hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange }: {
  label?: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void;
}) {
  return (
    <View style={styles.field}>
      {label && <Text style={styles.label}>{label}</Text>}
      <View style={styles.segments} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {options.map(o => (
          <Pressable key={o.value} onPress={() => onChange(o.value)} style={[styles.segment, value === o.value && styles.segmentOn]}
            accessibilityRole="radio" accessibilityState={{ checked: value === o.value }} accessibilityLabel={o.label}>
            <Text style={[styles.segmentText, value === o.value && styles.segmentTextOn]}>{o.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export function Button({ title, onPress, kind = 'primary', disabled, busy, accessibilityHint }: {
  title: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'danger'; disabled?: boolean; busy?: boolean;
  accessibilityHint?: string;
}) {
  const off = disabled || busy;
  return (
    <Pressable onPress={onPress} disabled={off} accessibilityRole="button" accessibilityLabel={title}
      accessibilityState={{ disabled: !!off, busy: !!busy }} accessibilityHint={accessibilityHint}
      style={[styles.button, kind === 'primary' && styles.primary, kind === 'danger' && styles.danger, off && styles.disabled]}>
      {busy ? <ActivityIndicator color={kind === 'secondary' ? colors.primary : colors.primaryText} />
        : <Text style={[styles.buttonText, kind !== 'secondary' && styles.buttonTextOn]}>{title}</Text>}
    </Pressable>
  );
}

/** Explains why controls that need the phone next to the controller are disabled (constraint 8). */
export function NearbyOnlyNotice({ state, what, onConnect }: { state: NearbyState; what: string; onConnect?: () => void }) {
  if (state === 'connected') return null;
  return (
    <Card>
      <Text style={styles.noticeTitle}>{state === 'connecting' ? 'Connecting to your controller…' : 'Connect over Bluetooth'}</Text>
      {state === 'away' && (
        <>
          <Text style={styles.body}>
            {what} only work while this phone is connected to the controller over Bluetooth, within about 10 m of it, so
            nobody can dose your pool remotely. Viewing data still works anywhere.
          </Text>
          {onConnect && <Button title="Connect" kind="secondary" onPress={onConnect} />}
        </>
      )}
    </Card>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return <View style={styles.row}><Text style={styles.body}>{label}</Text>{children}</View>;
}

const styles = StyleSheet.create({
  field: { gap: 4 },
  label: { fontSize: font.small, fontWeight: '600', color: colors.textMuted },
  input: {
    borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: space.md,
    paddingVertical: space.sm + 2, fontSize: font.title, color: colors.text, backgroundColor: colors.card,
  },
  inputError: { borderColor: colors.bad },
  inputDisabled: { backgroundColor: colors.neutralBg, color: colors.textMuted },
  error: { fontSize: font.small, color: colors.bad },
  warning: { fontSize: font.small, color: colors.warn },
  hint: { fontSize: font.small, color: colors.textMuted },
  segments: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  segment: {
    paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card,
  },
  segmentOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  segmentText: { fontSize: font.body, color: colors.text, fontWeight: '500' },
  segmentTextOn: { color: colors.primaryText },
  button: {
    minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg,
    borderRadius: radius.sm, borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.card,
  },
  primary: { backgroundColor: colors.primary },
  danger: { backgroundColor: colors.bad, borderColor: colors.bad },
  disabled: { opacity: 0.45 },
  buttonText: { fontSize: font.body, fontWeight: '600', color: colors.primary },
  buttonTextOn: { color: colors.primaryText },
  noticeTitle: { fontSize: font.title, fontWeight: '600', color: colors.text },
  body: { fontSize: font.body, color: colors.text, lineHeight: 21 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 40, gap: space.md },
});
