import Constants from "expo-constants";
import React, { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Api, hostOf } from "../api";
import { useAuth } from "../auth";
import Button from "../components/Button";
import Card from "../components/Card";
import { useToast } from "../components/Toast";
import { confirm } from "../components/confirm";
import { Chip, ScreenTitle, Segmented, TextButton } from "../components/ui";
import { ACCENTS, colors, keepLabel, THEME_MODES } from "../theme";
import { useTheme } from "../themeContext";
import { useServerState } from "../useServer";

export default function SettingsScreen({ navigation }) {
  const insets = useSafeAreaInsets();
  const { user, setUser, cfg, logout } = useAuth();
  const { pref, setTheme } = useTheme();
  const server = useServerState();
  const toast = useToast();
  const [saving, setSaving] = useState(null); // the choice being saved
  const keepOptions = cfg.upload_keep_options || [cfg.upload_ttl_hours || 24];
  const saved = user && user.upload_keep_hours != null ? user.upload_keep_hours : cfg.upload_ttl_hours;
  const keep = saving != null ? saving : saved;

  async function chooseKeep(h) {
    if (h === saved || saving != null || !user || user.offline) return;
    if (h && (!saved || h < saved) && !(await confirm(`Delete after ${keepLabel(h)}?`, `Timelines you added more than ${keepLabel(h)} ago are deleted now.`, "Change"))) return;
    setSaving(h);
    try {
      setUser(await Api.updateSettings({ upload_keep_hours: h }));
      toast(h ? `Your timelines are now deleted after ${keepLabel(h)}` : "Your timelines are now kept until you delete them");
    } catch (e) {
      toast(e.message, true);
    } finally {
      setSaving(null);
    }
  }

  async function signOut() {
    if (await confirm("Sign out?", "Your timelines and results stay on the server.", "Sign out")) logout();
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={{ padding: 16, paddingTop: insets.top + 16, paddingBottom: 40 }}>
      <ScreenTitle>Settings</ScreenTitle>

      <Card>
        <Title>Keep my timelines for</Title>
        <View accessibilityLabel="Keep my timelines for" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
          {keepOptions.map((h) => (
            <Chip key={String(h)} on={h === keep} label={keepLabel(h)} onPress={() => chooseKeep(h)} />
          ))}
        </View>
        <Text style={{ color: colors.muted, fontSize: 13, marginTop: 12, lineHeight: 19 }}>
          {keep
            ? "After that they're deleted from the server. Keep them longer to run new checks without adding them again."
            : "They stay on the server, encrypted, until you delete them in My timeline."}
          {cfg.results_ttl_days ? ` Results are deleted after ${cfg.results_ttl_days} days.` : ""}
        </Text>
      </Card>

      <Card>
        <Title>Appearance</Title>
        <Segmented label="Theme" options={THEME_MODES} value={pref.mode} onChange={(mode) => setTheme({ mode })} style={{ marginTop: 12 }} />
        <View accessibilityLabel="Colour" style={{ flexDirection: "row", gap: 6, marginTop: 12, marginLeft: -4 }}>
          {Object.entries(ACCENTS).map(([k, a]) => {
            const on = pref.accent === k;
            return (
              <Pressable
                key={k}
                onPress={() => setTheme({ accent: k })}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                accessibilityLabel={a.name}
                style={{ width: 48, height: 48, borderRadius: 24, borderWidth: 2, borderColor: on ? colors.text : "transparent", alignItems: "center", justifyContent: "center" }}
              >
                <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: a[colors.isDark ? "dark" : "light"][0] }} />
              </Pressable>
            );
          })}
        </View>
      </Card>

      <Card>
        <Title>Server</Title>
        <Text style={{ color: colors.text, fontSize: 14.5, marginTop: 6 }} selectable>
          {hostOf(server.active) || "Not set"}
        </Text>
        {server.via === "backup" ? <Text style={{ color: colors.warn, fontSize: 13, marginTop: 3 }}>Using the backup address</Text> : null}
        <TextButton title="Change addresses" onPress={() => navigation.navigate("Server")} align="left" style={{ alignSelf: "flex-start", marginLeft: -8 }} />
        <Text style={{ color: colors.muted, fontSize: 13 }}>
          App {(Constants.expoConfig && Constants.expoConfig.version) || "?"} · Server {cfg.version || "unknown"}
        </Text>
      </Card>

      <Card>
        <Title>Account</Title>
        <Text style={{ color: colors.text, fontSize: 14.5, marginTop: 6 }}>{user && user.handle ? `Signed in as @${user.handle}` : "Can't reach the server right now."}</Text>
        <Button title="Sign out" variant="ghost" onPress={signOut} style={{ marginTop: 14 }} />
      </Card>
    </ScrollView>
  );
}

function Title({ children }) {
  return (
    <Text accessibilityRole="header" style={{ color: colors.text, fontWeight: "700", fontSize: 16 }}>
      {children}
    </Text>
  );
}
