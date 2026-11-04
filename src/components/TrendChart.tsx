/**
 * Line chart with a shaded target band, dose markers and owner-test markers, drawn with react-native-svg.
 * Victory Native (Table E-2) needs Skia; its current release requires a Skia package Expo SDK 58 does not ship,
 * so this is the plan's react-native-svg fallback (Section 3). Swap the internals here if Victory is adopted later.
 */
import { useState } from 'react';
import { StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Svg, { Circle, G, Line, Path, Polygon, Rect, Text as SvgText } from 'react-native-svg';
import type { ChartMarker, ChartPoint, RangeKey } from '../lib/trends';
import { yDomain } from '../lib/trends';
import { colors, font, space } from '../theme';

const PAD = { left: 40, right: 8, top: 14, bottom: 22 };
const MARKER = { chlorine: colors.primary, acid: '#7A4FB5', test: colors.text } as const;

function xLabel(tMs: number, range: RangeKey) {
  const d = new Date(tMs);
  if (range === '24h') return d.toLocaleTimeString([], { hour: 'numeric' });
  if (range === '1y') return d.toLocaleDateString([], { month: 'short' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function TrendChart({ points, band, markers = [], fromMs, toMs, range, digits, minSpan, height = 160, a11ySummary }: {
  points: ChartPoint[]; band: [number, number] | null; markers?: ChartMarker[];
  fromMs: number; toMs: number; range: RangeKey; digits: number; minSpan: number; height?: number; a11ySummary: string;
}) {
  const [width, setWidth] = useState(0);
  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);
  const [yLo, yHi] = yDomain(points, band, minSpan);
  const plotW = Math.max(1, width - PAD.left - PAD.right);
  const plotH = height - PAD.top - PAD.bottom;
  const x = (t: number) => PAD.left + ((t - fromMs) / (toMs - fromMs)) * plotW;
  const y = (v: number) => PAD.top + (1 - (v - yLo) / (yHi - yLo)) * plotH;

  let d = '';
  let pen = false;
  for (const p of points) {
    if (p.v == null || p.tMs < fromMs) { pen = false; continue; }
    d += `${pen ? 'L' : 'M'}${x(p.tMs).toFixed(1)},${y(p.v).toFixed(1)}`;
    pen = true;
  }
  const yTicks = band ? [band[0], band[1]] : [yLo + (yHi - yLo) * 0.1, yHi - (yHi - yLo) * 0.1];
  const xTicks = [fromMs, (fromMs + toMs) / 2, toMs];

  return (
    <View onLayout={onLayout} accessible accessibilityRole="image" accessibilityLabel={a11ySummary}>
      {width > 0 && (
        <Svg width={width} height={height}>
          {band && (
            <Rect x={PAD.left} width={plotW} y={y(band[1])} height={Math.max(0, y(band[0]) - y(band[1]))} fill={colors.band} />
          )}
          <Line x1={PAD.left} x2={PAD.left + plotW} y1={PAD.top + plotH} y2={PAD.top + plotH} stroke={colors.border} />
          {yTicks.map(v => (
            <SvgText key={`y${v}`} x={PAD.left - 6} y={y(v) + 4} fontSize={11} fill={colors.textMuted} textAnchor="end">
              {v.toFixed(digits)}
            </SvgText>
          ))}
          {xTicks.map((t, i) => (
            <SvgText key={`x${i}`} x={x(t)} y={height - 6} fontSize={11} fill={colors.textMuted}
              textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}>
              {xLabel(t, range)}
            </SvgText>
          ))}
          {d && <Path d={d} stroke={colors.text} strokeWidth={2} fill="none" strokeLinejoin="round" />}
          <G>
            {markers.filter(m => m.tMs >= fromMs).map((m, i) => {
              const mx = x(m.tMs);
              if (m.kind === 'test' && m.v != null) {
                return <Circle key={i} cx={mx} cy={y(m.v)} r={4.5} stroke={MARKER.test} strokeWidth={2} fill={colors.card} />;
              }
              const my = PAD.top + plotH - 2;
              return m.kind === 'chlorine'
                ? <Polygon key={i} points={`${mx - 4},${my - 7} ${mx + 4},${my - 7} ${mx},${my}`} fill={MARKER.chlorine} />
                : <Rect key={i} x={mx - 3.5} y={my - 7} width={7} height={7} fill={MARKER.acid} />;
            })}
          </G>
        </Svg>
      )}
    </View>
  );
}

/** Text legend so marker meaning never depends on color alone. */
export function ChartLegend({ items }: { items: ('band' | 'chlorine' | 'acid' | 'test')[] }) {
  const text = { band: '▭ target band', chlorine: '▼ chlorine dose', acid: '■ acid dose', test: '○ your test' };
  return (
    <View style={styles.legend} accessible={false} importantForAccessibility="no-hide-descendants">
      {items.map(i => <Text key={i} style={styles.legendText}>{text[i]}</Text>)}
    </View>
  );
}

const styles = StyleSheet.create({
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  legendText: { fontSize: font.small, color: colors.textMuted },
});
