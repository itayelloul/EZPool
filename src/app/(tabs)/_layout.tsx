import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router';
import type { ComponentProps } from 'react';
import type { ColorValue } from 'react-native';
import { useAlerts } from '../../hooks/data';
import { colors } from '../../theme';

type IconName = ComponentProps<typeof Ionicons>['name'];
const icon = (name: IconName) => ({ color, size }: { color: ColorValue; size: number }) =>
  <Ionicons name={name} color={color as string} size={size} />;

export default function TabLayout() {
  const alerts = useAlerts();
  const active = alerts.data?.filter(a => a.resolvedTs == null && !a.seen).length ?? 0;
  return (
    <Tabs screenOptions={{ tabBarActiveTintColor: colors.primary, headerTintColor: colors.text }}>
      <Tabs.Screen name="index" options={{ title: 'Home', tabBarIcon: icon('water') }} />
      <Tabs.Screen name="trends" options={{ title: 'Trends', tabBarIcon: icon('stats-chart') }} />
      <Tabs.Screen name="alerts" options={{
        title: 'Alerts', tabBarIcon: icon('notifications'), tabBarBadge: active > 0 ? active : undefined,
        tabBarAccessibilityLabel: active > 0 ? `Alerts, ${active} new` : 'Alerts',
      }} />
      <Tabs.Screen name="dose-log" options={{ title: 'Dose log', tabBarIcon: icon('list') }} />
    </Tabs>
  );
}
