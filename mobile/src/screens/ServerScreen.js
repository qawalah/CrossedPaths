import React, { useState } from "react";
import { ScrollView, Switch, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getServerState, hostOf, probeServer, setServerAddresses, withScheme } from "../api";
import { useAuth } from "../auth";
import Button from "../components/Button";
import { useToast } from "../components/Toast";
import { Field, ModalHeader, Notice } from "../components/ui";
import { colors } from "../theme";
import { useServerState } from "../useServer";

const URL_RE = /^https?:\/\/[^\s/]+/i;
const MISMATCH = "These two addresses are different CrossPaths servers. Check the backup address.";

export default function ServerScreen({ navigation }) {
  const insets = useSafeAreaInsets();
  const { refreshConfig } = useAuth();
  const toast = useToast();
  const now = useServerState();
  const [home, setHome] = useState(() => getServerState().home);
  const [alt, setAlt] = useState(() => getServerState().alt);
  const [auto, setAuto] = useState(() => getServerState().auto);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState(null);
  const [test, setTest] = useState(null); // {home: result, alt: result}
  const hasAlt = !!alt.trim();

  const differ = (h, a) => !!(h && a && h.cfg && a.cfg && h.cfg.instance && a.cfg.instance && h.cfg.instance !== a.cfg.instance);

  async function probeBoth(h, a) {
    const [ph, pa] = await Promise.all([probeServer(h, 4000), a ? probeServer(a, 4000) : null]);
    setTest({ home: ph, alt: pa });
    // Both must be the same server, or switching would sign you in somewhere else.
    const bad = differ(ph, pa);
    setError(bad ? MISMATCH : null);
    return !bad;
  }

  function read() {
    const h = withScheme(home), a = withScheme(alt);
    if (!URL_RE.test(h)) return setError("Enter the server address, for example crosspaths.example.com");
    if (a && !URL_RE.test(a)) return setError("That backup address doesn't look right.");
    setHome(h);
    setAlt(a);
    setError(null);
    return { h, a };
  }

  async function runTest() {
    const v = read();
    if (!v) return;
    setTesting(true);
    await probeBoth(v.h, v.a);
    setTesting(false);
  }

  async function save() {
    const v = read();
    if (!v) return;
    setBusy(true);
    try {
      if (v.a && !(await probeBoth(v.h, v.a))) return;
      await setServerAddresses({ home: v.h, alt: v.a, auto });
      try {
        await refreshConfig();
        toast("Saved");
      } catch (e) {
        // Saved anyway (you may be setting it up away from home), but say so.
        toast("Saved, but the server can't be reached right now. Check the address and your connection.", true);
      }
      navigation.goBack();
    } finally {
      setBusy(false);
    }
  }

  const input = { autoCapitalize: "none", autoCorrect: false, keyboardType: "url" };
  return (
    <View style={{ flex: 1, backgroundColor: colors.panel }}>
      <ModalHeader title="Server" sub={now.active ? `Using ${hostOf(now.active)}${now.via === "backup" ? " (backup)" : ""}` : null} onClose={() => navigation.goBack()} />
      <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 10, paddingBottom: insets.bottom + 30 }} keyboardShouldPersistTaps="handled">
        <Field label="Server address" value={home} onChangeText={setHome} placeholder="https://crosspaths.example.com" {...input} />
        <TestLine r={test && test.home} />
        <Field
          label="Backup address (optional)"
          hint="Another address of the same server, for when the main one can't be reached."
          style={{ marginTop: 20 }}
          value={alt}
          onChangeText={setAlt}
          placeholder="https://backup.crosspaths.example.com"
          {...input}
        />
        <TestLine r={test && test.alt} />
        {hasAlt ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, marginTop: 20 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.text, fontWeight: "700", fontSize: 14.5 }}>Switch automatically</Text>
              <Text style={{ color: colors.muted, fontSize: 13, marginTop: 3, lineHeight: 18 }}>
                {auto ? "Uses the main address when it answers, the backup when it doesn't." : "Off: always uses the main address."}
              </Text>
            </View>
            <Switch accessibilityLabel="Switch automatically" value={auto} onValueChange={setAuto} trackColor={{ true: colors.accent, false: colors.line }} />
          </View>
        ) : null}
        {error ? <Notice kind="bad" style={{ marginTop: 18 }}>{error}</Notice> : null}
        <View style={{ flexDirection: "row", gap: 10, marginTop: 24 }}>
          <Button title="Test" variant="ghost" onPress={runTest} loading={testing} disabled={busy} />
          <Button title="Save" onPress={save} loading={busy} disabled={testing} style={{ flex: 1 }} />
        </View>
      </ScrollView>
    </View>
  );
}

function TestLine({ r }) {
  if (!r) return null;
  return (
    <Text accessibilityLiveRegion="polite" style={{ color: r.cfg ? colors.good : colors.bad, fontSize: 13, marginTop: 6 }}>
      {r.cfg ? `Works. CrossPaths ${r.cfg.version}, ${r.ms} ms` : `Can't be reached from here (${r.error})`}
    </Text>
  );
}
