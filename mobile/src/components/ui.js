// Small shared building blocks. Styles are made while rendering, never captured in
// StyleSheet.create: `colors` is rewritten in place when the theme changes.
import React, { useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors } from "../theme";
import Icon from "./Icon";

/** A text-only action with a full-size touch target. */
export function TextButton({ title, onPress, color, disabled, style, align = "center", accessibilityLabel }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || title}
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [{ minHeight: 48, paddingHorizontal: 8, justifyContent: "center", opacity: disabled ? 0.5 : pressed ? 0.6 : 1 }, style]}
    >
      <Text style={{ color: color || colors.accent2, fontWeight: "600", fontSize: 14.5, textAlign: align }}>{title}</Text>
    </Pressable>
  );
}

/** An icon-only button. `label` is what a screen reader says, so it's required. */
export function IconButton({ icon, label, onPress, disabled, filled, color, size = 22, style }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [
        {
          width: 48,
          height: 48,
          borderRadius: 12,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: filled ? colors.chrome : pressed ? colors.pressed : "transparent",
          borderWidth: filled ? 1 : 0,
          borderColor: colors.line,
          opacity: disabled ? 0.35 : 1,
        },
        style,
      ]}
    >
      <Icon name={icon} size={size} color={color} />
    </Pressable>
  );
}

/** Two to four choices, one selected. options: [[key, label], …] */
export function Segmented({ options, value, onChange, label, style }) {
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label} style={[{ flexDirection: "row", backgroundColor: colors.panel2, borderRadius: 12, padding: 3 }, style]}>
      {options.map(([k, text]) => {
        const on = k === value;
        return (
          <Pressable
            key={k}
            onPress={() => onChange(k)}
            accessibilityRole="tab"
            accessibilityLabel={text}
            accessibilityState={{ selected: on }}
            style={{
              flex: 1,
              minHeight: 44,
              paddingHorizontal: 6,
              paddingVertical: 6,
              borderRadius: 10,
              borderWidth: 1.5,
              borderColor: on ? colors.accent : "transparent",
              backgroundColor: on ? colors.panel : "transparent",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text style={{ color: on ? colors.text : colors.muted, fontWeight: "700", fontSize: 14, textAlign: "center" }}>{text}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A selectable pill. `icon` is a function of the text colour. */
export function Chip({ label, on, onPress, icon, count, accessibilityLabel }) {
  const fg = on ? colors.onAccent : colors.text;
  return (
    <Pressable
      onPress={onPress}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || (count != null ? `${label}, ${count}` : label)}
      accessibilityState={{ selected: !!on }}
      style={{
        minHeight: 42,
        minWidth: 44,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        paddingHorizontal: 13,
        paddingVertical: 7,
        borderRadius: 99,
        borderWidth: 1.5,
        borderColor: on ? colors.accent : colors.line,
        backgroundColor: on ? colors.accent : colors.panel2,
      }}
    >
      {icon ? icon(fg) : null}
      <Text style={{ color: fg, fontWeight: "700", fontSize: 13.5 }} numberOfLines={1}>
        {label}
      </Text>
      {count != null ? <Text style={{ color: on ? fg : colors.muted, fontSize: 12.5 }}>{count}</Text> : null}
    </Pressable>
  );
}

/** A labelled text input, with an error under it and Show/Hide for passwords. */
export const Field = React.forwardRef(function Field({ label, hint, error, secret, style, inputStyle, ...input }, ref) {
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(false);
  return (
    <View style={style}>
      {label ? <Text style={{ color: colors.muted, fontSize: 13, marginBottom: 6 }}>{label}</Text> : null}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          minHeight: 48,
          borderRadius: 12,
          borderWidth: 1.5,
          backgroundColor: colors.panel2,
          borderColor: error ? colors.bad : focused ? colors.accent : colors.line,
        }}
      >
        <TextInput
          ref={ref}
          accessibilityLabel={input.accessibilityLabel || label || input.placeholder}
          placeholderTextColor={colors.muted}
          secureTextEntry={!!secret && !shown}
          {...input}
          onFocus={(e) => {
            setFocused(true);
            input.onFocus && input.onFocus(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            input.onBlur && input.onBlur(e);
          }}
          style={[{ flex: 1, minWidth: 0, paddingHorizontal: 12, paddingVertical: 10, color: colors.text, fontSize: 15 }, inputStyle]}
        />
        {secret ? <TextButton title={shown ? "Hide" : "Show"} accessibilityLabel={shown ? "Hide password" : "Show password"} onPress={() => setShown(!shown)} /> : null}
      </View>
      {error ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.bad, fontSize: 13, marginTop: 5 }}>
          {error}
        </Text>
      ) : hint ? (
        <Text style={{ color: colors.muted, fontSize: 12.5, marginTop: 5, lineHeight: 18 }}>{hint}</Text>
      ) : null}
    </View>
  );
});

/** The top of every pushed or modal screen: a title and an obvious way out. */
export function ModalHeader({ title, sub, onClose, back, right, style }) {
  const insets = useSafeAreaInsets();
  const exit = <IconButton icon={back ? "back" : "close"} label={back ? "Back" : "Close"} onPress={onClose} />;
  return (
    <View style={[{ paddingTop: insets.top + 6, paddingBottom: 6, paddingLeft: back ? 6 : 20, paddingRight: 6, flexDirection: "row", alignItems: "center", gap: 6 }, style]}>
      {back ? exit : null}
      <View style={{ flex: 1 }}>
        <Text accessibilityRole="header" style={{ color: colors.text, fontSize: back ? 17 : 20, fontWeight: "800" }} numberOfLines={2}>
          {title}
        </Text>
        {sub ? <Text style={{ color: colors.muted, fontSize: 12.5, marginTop: 1 }}>{sub}</Text> : null}
      </View>
      {right || null}
      {back ? null : exit}
    </View>
  );
}

/** The big title at the top of a tab. */
export function ScreenTitle({ children, sub }) {
  return (
    <View style={{ marginBottom: 14 }}>
      <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 25, fontWeight: "800" }}>
        {children}
      </Text>
      {sub ? <Text style={{ color: colors.muted, fontSize: 14.5, marginTop: 5, lineHeight: 20 }}>{sub}</Text> : null}
    </View>
  );
}

export function SectionTitle({ children }) {
  return (
    <Text accessibilityRole="header" style={{ color: colors.text, fontWeight: "700", fontSize: 16, marginTop: 22, marginBottom: 4 }}>
      {children}
    </Text>
  );
}

/** A message that stays on screen until it's dealt with. kind: info | warn | bad */
export function Notice({ kind = "info", children, action, onAction, style }) {
  const bg = { info: colors.panel2, warn: colors.warnBg, bad: colors.badBg }[kind];
  const line = { info: colors.line, warn: colors.warnBorder, bad: colors.badBorder }[kind];
  const fg = { info: colors.text, warn: colors.warnText, bad: colors.badText }[kind];
  return (
    <View
      accessibilityRole={kind === "bad" ? "alert" : undefined}
      accessibilityLiveRegion={kind === "bad" ? "assertive" : "none"}
      style={[{ backgroundColor: bg, borderWidth: 1, borderColor: line, borderRadius: 12, paddingHorizontal: 14, paddingTop: 12, paddingBottom: action ? 0 : 12 }, style]}
    >
      <Text style={{ color: fg, fontSize: 14, lineHeight: 20 }}>{children}</Text>
      {action ? <TextButton title={action} onPress={onAction} color={fg === colors.text ? colors.accent2 : fg} align="left" style={{ alignSelf: "flex-start", marginLeft: -8 }} /> : null}
    </View>
  );
}

/** Shown on the tabs while the server can't be reached. */
export function OfflineNotice({ data }) {
  if (!data.error) return null;
  return (
    <Notice kind="warn" action="Try again" onAction={data.refresh} style={{ marginBottom: 12 }}>
      {data.error}
    </Notice>
  );
}

export function Loading({ style }) {
  return <ActivityIndicator accessibilityLabel="Loading" color={colors.accent} style={[{ marginTop: 40 }, style]} />;
}

/** Pull down to refresh, for the tab lists. */
export function usePull(refresh) {
  const [pulling, setPulling] = useState(false);
  const onRefresh = async () => {
    setPulling(true);
    await refresh();
    setPulling(false);
  };
  return <RefreshControl refreshing={pulling} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} progressBackgroundColor={colors.panel} />;
}
