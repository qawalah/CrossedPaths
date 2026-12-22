import React from "react";
import { ActivityIndicator, Pressable, Text } from "react-native";
import { colors } from "../theme";
import Icon from "./Icon";

/** The main button. While `loading` it keeps its title next to the spinner. */
export default function Button({ title, onPress, variant = "primary", disabled, loading, icon, style, accessibilityLabel }) {
  const off = !!(disabled || loading);
  const box = {
    primary: { backgroundColor: colors.accent, borderColor: colors.accent },
    ghost: { backgroundColor: colors.panel2, borderColor: colors.line },
    bad: { backgroundColor: colors.badBg, borderColor: colors.badBorder },
  }[variant];
  const fg = { primary: colors.onAccent, ghost: colors.text, bad: colors.bad }[variant];
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || title}
      accessibilityState={{ disabled: off, busy: !!loading }}
      style={({ pressed }) => [
        {
          minHeight: 48,
          borderRadius: 12,
          borderWidth: 1,
          paddingVertical: 11,
          paddingHorizontal: 16,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 8,
          opacity: disabled && !loading ? 0.5 : pressed ? 0.85 : 1,
        },
        box,
        style,
      ]}
    >
      {loading ? <ActivityIndicator size="small" color={fg} /> : icon ? <Icon name={icon} size={19} color={fg} /> : null}
      <Text style={{ color: fg, fontWeight: "700", fontSize: 15, flexShrink: 1, textAlign: "center" }}>{title}</Text>
    </Pressable>
  );
}
