import DateTimePicker, { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import React, { useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { colors, UI_LOCALE } from "../theme";
import { IconButton, TextButton } from "./ui";

function fmt(d) {
  return d ? d.toLocaleDateString(UI_LOCALE, { day: "numeric", month: "short", year: "numeric" }) : "Any";
}

// The picker returns the chosen day at the current clock time; a range means whole days.
function wholeDay(date, field) {
  const d = new Date(date);
  if (field === "from") d.setHours(0, 0, 0, 0);
  else d.setHours(23, 59, 59, 999);
  return d;
}

// Two "From" / "To" fields; tapping opens the platform's native date picker.
// Android: opened imperatively, so the app's background refresh (which re-renders this
// screen every few seconds) can't reset the open dialog back to today.
// iOS: an inline calendar whose starting value is frozen when it opens, for the same reason.
export default function DateRangePicker({ from, to, onChangeFrom, onChangeTo }) {
  const [iosField, setIosField] = useState(null); // "from" | "to" | null
  const [iosValue, setIosValue] = useState(new Date());

  function commit(field, date) {
    (field === "from" ? onChangeFrom : onChangeTo)(wholeDay(date, field));
  }

  function open(field) {
    const current = (field === "from" ? from : to) || new Date();
    if (Platform.OS === "android") {
      DateTimePickerAndroid.open({
        value: current,
        mode: "date",
        onChange: (event, date) => {
          if (event.type === "set" && date) commit(field, date);
        },
      });
    } else {
      setIosValue(current);
      setIosField(field);
    }
  }

  return (
    <View>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <Field label="From" value={fmt(from)} onPress={() => open("from")} onClear={from ? () => onChangeFrom(null) : null} />
        <Field label="To" value={fmt(to)} onPress={() => open("to")} onClear={to ? () => onChangeTo(null) : null} />
      </View>
      {Platform.OS === "ios" && iosField ? (
        <View>
          <DateTimePicker
            value={iosValue}
            mode="date"
            display="inline"
            themeVariant={colors.isDark ? "dark" : "light"}
            onChange={(event, date) => {
              if (!date) return;
              setIosValue(date);
              commit(iosField, date);
            }}
          />
          <TextButton title="Done" onPress={() => setIosField(null)} style={{ alignSelf: "flex-end" }} />
        </View>
      ) : null}
    </View>
  );
}

function Field({ label, value, onPress, onClear }) {
  return (
    <View style={{ flex: 1, flexDirection: "row", alignItems: "center", backgroundColor: colors.panel2, borderWidth: 1, borderColor: colors.line, borderRadius: 12 }}>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} style={{ flex: 1, minHeight: 52, justifyContent: "center", paddingHorizontal: 12 }}>
        <Text style={{ color: colors.muted, fontSize: 12 }}>{label}</Text>
        <Text style={{ color: colors.text, marginTop: 1 }} numberOfLines={1}>
          {value}
        </Text>
      </Pressable>
      {onClear ? <IconButton icon="close" size={17} color={colors.muted} label={`Clear the ${label.toLowerCase()} date`} onPress={onClear} style={{ width: 40 }} /> : null}
    </View>
  );
}
