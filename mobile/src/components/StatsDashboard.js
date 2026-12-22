import React, { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import Svg, { Line, Path, Rect, Text as SvgText } from "react-native-svg";
import Button from "./Button";
import Icon from "./Icon";
import KindIcon from "./KindIcon";
import { TextButton } from "./ui";
import { computeStats, fmtHours, hourLabel, WEEKDAYS, WEEKDAYS_LONG } from "../stats";
import { colors, dateStr, fmtDay, fmtTime, KIND_COLOR, KIND_LABEL, UI_LOCALE, unusualSettings, whereText } from "../theme";

// Validated on the dark panel (see the data-viz palette check): one hue for every magnitude
// chart, a fixed categorical order for the three crossing types.
const BAR = "#3987e5";

/** Rounded data-end (top), square at the baseline. */
function barPath(x, y, w, h, r) {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/** One-series column chart. Only the peak is labelled; tap a column to read it. */
function Columns({ series, width, height = 120, tickEvery = 1, tickLabel = (s) => s.short, tip }) {
  const [sel, setSel] = useState(null);
  const top = 18, bottom = 20, plotH = height - top - bottom, n = series.length;
  const slot = width / n, bw = Math.max(2, Math.min(24, slot - 2));
  const max = Math.max(1, ...series.map((s) => s.value));
  const peak = series.reduce((b, s, i) => (s.value > series[b].value ? i : b), 0);
  const shown = sel != null ? sel : series[peak].value ? peak : null;
  return (
    <View>
      <Text style={{ color: colors.text, fontSize: 12.5, fontWeight: "700", minHeight: 18 }}>{sel != null ? tip(series[sel]) : " "}</Text>
      <Svg width={width} height={height} accessible accessibilityLabel={`Chart. ${tip(series[peak])}`}>
        <Line x1={0} x2={width} y1={top + plotH + 0.5} y2={top + plotH + 0.5} stroke={colors.line} strokeWidth={1} />
        {series.map((s, i) => {
          const h = s.value ? Math.max(2, (s.value / max) * plotH) : 0;
          const x = i * slot + (slot - bw) / 2;
          return h ? <Path key={`b${i}`} d={barPath(x, top + plotH - h, bw, h, 4)} fill={BAR} opacity={sel == null || sel === i ? 1 : 0.55} /> : null;
        })}
        {series.map((s, i) =>
          i % tickEvery === 0 ? (
            <SvgText
              key={`t${i}`}
              x={i * slot + slot / 2 < 22 ? 0 : i * slot + slot / 2 > width - 22 ? width : i * slot + slot / 2}
              y={height - 5}
              fontSize={10}
              fill={colors.muted}
              textAnchor={i * slot + slot / 2 < 22 ? "start" : i * slot + slot / 2 > width - 22 ? "end" : "middle"}
            >
              {tickLabel(s, i)}
            </SvgText>
          ) : null
        )}
        {shown != null ? (
          <SvgText
            x={shown * slot + slot / 2 < 16 ? 0 : shown * slot + slot / 2 > width - 16 ? width : shown * slot + slot / 2}
            y={top + plotH - (series[shown].value / max) * plotH - 5}
            fontSize={11}
            fontWeight="700"
            fill={colors.text}
            textAnchor={shown * slot + slot / 2 < 16 ? "start" : shown * slot + slot / 2 > width - 16 ? "end" : "middle"}
          >
            {String(series[shown].value)}
          </SvgText>
        ) : null}
        {/* hit areas: the whole slot, taller than the bar */}
        {series.map((s, i) => (
          <Rect key={`h${i}`} x={i * slot} y={0} width={slot} height={top + plotH} fill="transparent" onPress={() => setSel(sel === i ? null : i)} />
        ))}
      </Svg>
    </View>
  );
}

function Card({ title, sub, children, table }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <View style={{ backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderRadius: 16, padding: 14, marginBottom: 10 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" }}>
        <View style={{ flex: 1 }}>
          <Text accessibilityRole="header" style={{ color: colors.text, fontWeight: "700", fontSize: 15 }}>{title}</Text>
          {sub ? <Text style={{ color: colors.muted, fontSize: 12.5, marginTop: 2 }}>{sub}</Text> : null}
        </View>
        {table ? (
          <TextButton title={asTable ? "Chart" : "Table"} accessibilityLabel={`${title}: show as ${asTable ? "a chart" : "a table"}`} onPress={() => setAsTable(!asTable)} style={{ marginTop: -14, marginBottom: -10, marginRight: -6 }} />
        ) : null}
      </View>
      <View style={{ marginTop: 8 }}>
        {asTable && table ? (
          table.rows.map(([a, b], i) => (
            <View key={i} style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: colors.line }}>
              <Text style={{ color: colors.text, fontSize: 13 }}>{a}</Text>
              <Text style={{ color: colors.text, fontSize: 13, fontVariant: ["tabular-nums"] }}>{b}</Text>
            </View>
          ))
        ) : (
          children
        )}
      </View>
    </View>
  );
}

function Tile({ label, value, sub, onPress }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? "button" : undefined}
      style={{ flexBasis: "48%", flexGrow: 1, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderRadius: 14, padding: 12 }}
    >
      <Text style={{ color: colors.muted, fontSize: 12.5 }}>{label}</Text>
      <Text style={{ color: colors.text, fontSize: 26, fontWeight: "800", marginTop: 2 }}>{value}</Text>
      {sub ? <Text style={{ color: colors.muted, fontSize: 12, marginTop: 2 }}>{sub}</Text> : null}
    </Pressable>
  );
}

function HBar({ label, n, max, onPress }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}, ${n}. Show on the map`} style={{ minHeight: 48, justifyContent: "center" }}>
      <Text style={{ color: colors.text, fontSize: 13 }} numberOfLines={1}>
        {label}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 3 }}>
        <View style={{ height: 10, width: `${Math.max(3, (n / max) * 88)}%`, backgroundColor: BAR, borderTopRightRadius: 4, borderBottomRightRadius: 4 }} />
        <Text style={{ color: colors.muted, fontSize: 12.5 }}>{n}</Text>
      </View>
    </Pressable>
  );
}

/** The summary a result opens on. Callbacks drill into the map & list. */
export default function StatsDashboard({ events, check, onEvent, onPlace, onCity, onKind, onShowMap, onLegend, onWider, bottomInset }) {
  const st = useMemo(() => computeStats(events), [events]);
  const { width } = useWindowDimensions();
  const chartW = Math.min(width, 720) - 28 - 30; // screen padding + card padding

  if (!st) {
    return (
      <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 28, paddingBottom: bottomInset + 24, maxWidth: 720, width: "100%", alignSelf: "center" }}>
        <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 24, fontWeight: "800", lineHeight: 30 }}>
          {check.no_overlap ? "Your timelines don't cover any of the same dates" : "Your paths didn't cross"}
        </Text>
        <Text style={{ color: colors.muted, fontSize: 15, marginTop: 10, lineHeight: 22 }}>
          {check.no_overlap
            ? "So there was nothing to compare. If either of you has a timeline from other dates, add it and check again."
            : `You were never within ${check.radius_m} m of each other in the same ${check.window_min} minutes. Times with nothing recorded, and your home and work areas, are left out.`}
        </Text>
        {onWider ? <Button title={check.no_overlap ? "Check again" : "Try a wider search"} onPress={onWider} style={{ marginTop: 22 }} /> : null}
      </ScrollView>
    );
  }

  const kinds = Object.keys(KIND_LABEL).filter((k) => st.kinds[k]);
  const tl = st.timeline;
  const tickEvery = Math.max(1, Math.ceil(tl.length / (st.monthly ? 6 : 8)));
  const peakTl = tl.reduce((b, s) => (s.value > b.value ? s : b), tl[0]);
  const tip = (s) => `${s.value} crossing${s.value === 1 ? "" : "s"} · ${s.label}`;

  return (
    <ScrollView contentContainerStyle={{ padding: 14, paddingBottom: bottomInset + 24, maxWidth: 720, width: "100%", alignSelf: "center" }}>
      <View style={{ paddingHorizontal: 4, paddingTop: 6, paddingBottom: 14 }}>
        <Text style={{ color: colors.text, fontSize: 64, fontWeight: "800", lineHeight: 70 }}>{st.count.toLocaleString(UI_LOCALE)}</Text>
        <Text style={{ color: colors.text, fontSize: 16, marginTop: 2 }}>
          time{st.count === 1 ? "" : "s"} your paths crossed with @{check.other}
        </Text>
        <Text style={{ color: colors.muted, fontSize: 12.5, marginTop: 4 }}>
          {dateStr(st.first.t0)} – {dateStr(st.last.t0)}
            {unusualSettings(check)}
        </Text>
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, marginBottom: 10 }}>
        <Tile
          label="Days you crossed"
          value={st.days.toLocaleString(UI_LOCALE)}
          sub={st.busiest.n > 1 && st.days > 1 ? `busiest: ${st.busiest.n} on ${dateStr(st.busiest.day.t0)}` : ""}
          onPress={st.busiest.n > 1 && st.days > 1 ? () => onEvent(st.busiest.day.i) : null}
        />
        <Tile
          label="Time together"
          value={fmtHours(st.minutes)}
          sub={st.minutes >= 2880 ? `about ${Math.round(st.minutes / 1440)} days, all added up` : "all crossings added up"}
        />
        <Tile
          label="Places"
          value={st.nPlaces.toLocaleString(UI_LOCALE)}
          sub={st.nCities > 1 ? `in ${st.nCities} cities` : st.cities.length ? `in ${st.cities[0][0]}` : ""}
        />
        <Tile label="Longest" value={fmtHours(st.longest.duration_min)} sub={dateStr(st.longest.t0)} onPress={() => onEvent(st.longest.i)} />
      </View>

      <Card title="By type">
        <View style={{ flexDirection: "row", gap: 2, height: 14, borderRadius: 7, overflow: "hidden", marginVertical: 6 }}>
          {kinds.map((k) => (
            <View key={k} style={{ flex: st.kinds[k], minWidth: 4, backgroundColor: KIND_COLOR[k] }} />
          ))}
        </View>
        {kinds.map((k) => (
          <Pressable
            key={k}
            onPress={() => onKind(k)}
            accessibilityRole="button"
            accessibilityLabel={`${KIND_LABEL[k][1]}, ${st.kinds[k]}. Show on the map`}
            style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 }}
          >
            <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: KIND_COLOR[k] }} />
            <KindIcon kind={k} size={16} color={colors.muted} />
            <Text style={{ color: colors.text, flex: 1 }}>{KIND_LABEL[k][1]}</Text>
            <Text style={{ color: colors.text, fontWeight: "700" }}>{st.kinds[k]}</Text>
            <Text style={{ color: colors.muted, width: 40, textAlign: "right" }}>{Math.round((st.kinds[k] / st.count) * 100)}%</Text>
          </Pressable>
        ))}
        <TextButton title="What do the types mean?" onPress={onLegend} align="left" style={{ alignSelf: "flex-start", marginLeft: -8, marginBottom: -10 }} />
      </Card>

      {st.places.length ? (
        <Card title="Where you cross most">
          {st.places.map(([p, n]) => (
            <HBar key={p} label={p} n={n} max={st.places[0][1]} onPress={() => onPlace(p)} />
          ))}
          {st.nPlaces > st.places.length ? (
            <Text style={{ color: colors.muted, fontSize: 12.5, marginTop: 4 }}>
              and {st.nPlaces - st.places.length} more place{st.nPlaces - st.places.length === 1 ? "" : "s"}
            </Text>
          ) : null}
        </Card>
      ) : null}

      {st.nCities > 1 ? (
        <Card title="Cities">
          {st.cities.map(([c, n]) => (
            <HBar key={c} label={c} n={n} max={st.cities[0][1]} onPress={() => onCity(c)} />
          ))}
        </Card>
      ) : null}

      <Card
        title={st.monthly ? "Crossings per month" : "Crossings per year"}
        sub={peakTl.value ? `Most in ${peakTl.label}: ${peakTl.value}` : ""}
        table={{ rows: tl.map((s) => [s.label, s.value]) }}
      >
        <Columns
          series={tl}
          width={chartW}
          height={130}
          tickEvery={tickEvery}
          tickLabel={(s, i) => (st.monthly && (i === 0 || s.m === 0) ? `${s.short} ${String(s.y).slice(2)}` : s.short)}
          tip={tip}
        />
      </Card>

      <Card title="Time of day" sub={`Most often around ${hourLabel(st.peakHour)}`} table={{ rows: st.hours.map((v, h) => [hourLabel(h), v]) }}>
        <Columns series={st.hours.map((v, h) => ({ value: v, short: hourLabel(h), label: hourLabel(h) }))} width={chartW} tickEvery={6} tip={tip} />
      </Card>

      <Card title="Day of week" sub={`Most often on ${WEEKDAYS_LONG[st.peakDay]}`} table={{ rows: st.wdays.map((v, d) => [WEEKDAYS_LONG[d], v]) }}>
        <Columns series={st.wdays.map((v, d) => ({ value: v, short: WEEKDAYS[d], label: WEEKDAYS_LONG[d] }))} width={chartW} tip={tip} />
      </Card>

      <Card title="Highlights">
        {[
          ["Longest", st.longest, `~${fmtHours(st.longest.duration_min)}`],
          ["First", st.first, ""],
          ["Most recent", st.last, ""],
        ].map(([label, e, extra]) => (
          <Pressable
            key={label}
            onPress={() => onEvent(e.i)}
            accessibilityRole="button"
            style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.line }}
          >
            <Text style={{ color: colors.muted, fontSize: 12.5, width: 84 }}>{label}</Text>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.text, fontWeight: "700", fontSize: 13 }} numberOfLines={2}>
                {whereText(e)}
              </Text>
              <Text style={{ color: colors.muted, fontSize: 12.5, marginTop: 2 }}>
                {fmtDay(new Date(e.t0 * 1000))} · {fmtTime(new Date(e.t0 * 1000))}
                {extra ? ` · ${extra}` : ""}
              </Text>
            </View>
            <Icon name="right" size={18} color={colors.muted} />
          </Pressable>
        ))}
      </Card>

      <Button title={`See all ${st.count} on the map`} onPress={onShowMap} style={{ marginTop: 6 }} />
    </ScrollView>
  );
}
