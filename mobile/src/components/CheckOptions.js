import Slider from "@react-native-community/slider";
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { colors, dateStr } from "../theme";
import DateRangePicker from "./DateRangePicker";
import Icon from "./Icon";

const day = (d) => dateStr(d.getTime() / 1000);

export function optionsSummary({ radius, window, from, to }) {
  const dates = from && to ? `${day(from)} – ${day(to)}` : from ? `from ${day(from)}` : to ? `until ${day(to)}` : "all dates";
  return `Within ${radius} m and ${window} min, ${dates}`;
}

/** How close, how far apart in time, and which dates: folded away, since the defaults suit most
 *  checks. `fixed` = the other person already set the distance and time, so only my dates change. */
export default function CheckOptions({ value, onChange, fixed, startOpen }) {
  const [open, setOpen] = useState(!!startOpen);
  const set = (patch) => onChange({ ...value, ...patch });
  const slider = { minimumTrackTintColor: colors.accent, maximumTrackTintColor: colors.line, thumbTintColor: colors.accent, style: { height: 44 } };
  return (
    <View style={{ marginTop: 18, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.line }}>
      <Pressable
        onPress={() => setOpen(!open)}
        accessibilityRole="button"
        accessibilityLabel={`Options. ${optionsSummary(value)}`}
        accessibilityState={{ expanded: open }}
        style={{ minHeight: 60, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10 }}
      >
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.text, fontWeight: "700", fontSize: 14.5 }}>Options</Text>
          <Text style={{ color: colors.muted, fontSize: 13, marginTop: 2 }}>{optionsSummary(value)}</Text>
        </View>
        <Icon name={open ? "up" : "down"} color={colors.muted} />
      </Pressable>
      {open ? (
        <View style={{ paddingBottom: 16 }}>
          {fixed ? null : (
            <>
              <Label>How close: {value.radius} m</Label>
              <Slider {...slider} accessibilityLabel={`How close, ${value.radius} metres`} minimumValue={50} maximumValue={300} step={10} value={value.radius} onValueChange={(v) => set({ radius: Math.round(v) })} />
              <Label>How far apart in time: {value.window} min</Label>
              <Slider {...slider} accessibilityLabel={`How far apart in time, ${value.window} minutes`} minimumValue={5} maximumValue={60} step={5} value={value.window} onValueChange={(v) => set({ window: Math.round(v) })} />
            </>
          )}
          <Label>Only these dates (optional)</Label>
          <View style={{ height: 6 }} />
          <DateRangePicker from={value.from} to={value.to} onChangeFrom={(from) => set({ from })} onChangeTo={(to) => set({ to })} />
        </View>
      ) : null}
    </View>
  );
}

function Label({ children }) {
  return <Text style={{ color: colors.text, fontSize: 13.5, marginTop: 8 }}>{children}</Text>;
}

/** The dates as the API wants them: whole seconds, or null for "any". */
export const apiDates = (v) => ({ date_from: v.from ? v.from.getTime() / 1000 : null, date_to: v.to ? v.to.getTime() / 1000 : null });
