import * as DocumentPicker from "expo-document-picker";
import React, { useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Api } from "../api";
import Button from "../components/Button";
import { useToast } from "../components/Toast";
import { Chip, ModalHeader, Notice, TextButton } from "../components/ui";
import { useStopGuard } from "../components/useStopGuard";
import { SOURCES } from "../importSources";
import { colors, trustLabel } from "../theme";

// "**bold**" -> nested bold Text
function Rich({ text }) {
  return text.split("**").map((part, i) =>
    i % 2 ? (
      <Text key={i} style={{ fontWeight: "700", color: colors.text }}>
        {part}
      </Text>
    ) : (
      part
    )
  );
}

// Add a location history from Google Maps, Strava, Apple Health, Samsung Health, Garmin, Swarm or
// any GPX / KML / GeoJSON / FIT / CSV file. The server works out each file's format; zips are fine.
export default function ImportModal({ navigation, cfg, onDone }) {
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const [src, setSrc] = useState("google");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [count, setCount] = useState(0);
  const ctrl = useRef(null);
  const source = SOURCES.find((s) => s.id === src) || SOURCES[0];
  const leaving = useStopGuard(navigation, busy, () => ctrl.current && ctrl.current.abort(), "Stop uploading?");

  async function pickAndUpload() {
    setError(null);
    let files;
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: "*/*", multiple: true, copyToCacheDirectory: true });
      if (res.canceled || !res.assets || !res.assets.length) return;
      files = res.assets;
    } catch (e) {
      return setError("Couldn't open that file. Try saving it to this phone first.");
    }
    const size = files.reduce((s, f) => s + (f.size || 0), 0);
    if (cfg.max_upload_mb && size > cfg.max_upload_mb * 1048576) {
      return setError(`That's ${Math.round(size / 1048576)} MB and the limit is ${cfg.max_upload_mb} MB. Pick fewer files or a shorter period.`);
    }
    setBusy(true);
    setCount(files.length);
    ctrl.current = new AbortController();
    try {
      const u = await Api.uploadFiles(files.map((f) => ({ uri: f.uri, name: f.name, type: f.mimeType })), ctrl.current.signal);
      const n = u.import && u.import.skipped;
      const odd = u.trust.level === "high" ? "" : `. ${trustLabel(u.trust.level)}`;
      toast("Timeline added" + odd + (n ? `. ${n} file${n === 1 ? "" : "s"} had no locations` : ""));
      await onDone();
      leaving();
      navigation.goBack();
    } catch (e) {
      if (ctrl.current.signal.aborted) onDone(); // it may have just made it: show what the server has
      else setError(e.message);
      setBusy(false);
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.panel }}>
      <ModalHeader title="Add your timeline" onClose={() => navigation.goBack()} />
      <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 4, paddingBottom: insets.bottom + 30 }}>
        <Text style={{ color: colors.muted, fontSize: 14.5, lineHeight: 21 }}>Where is your location history?</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
          {SOURCES.map((s) => (
            <Chip key={s.id} on={s.id === src} label={s.name} onPress={() => setSrc(s.id)} />
          ))}
        </View>

        <Text style={{ color: colors.text, fontWeight: "700", fontSize: 15.5, marginTop: 22 }}>{source.id === "other" ? "Files that work" : `Get your file from ${source.name}`}</Text>
        {source.steps.map((step, i) => (
          <View key={i} style={{ flexDirection: "row", marginTop: 10 }}>
            <Text style={{ color: colors.muted, fontWeight: "700", width: 22, lineHeight: 21 }}>{i + 1}.</Text>
            <Text style={{ color: colors.muted, flex: 1, fontSize: 14.5, lineHeight: 21 }}>
              <Rich text={step} />
            </Text>
          </View>
        ))}

        {error ? <Notice kind="bad" style={{ marginTop: 18 }}>{error}</Notice> : null}
        <Button title={busy ? (count > 1 ? `Reading ${count} files…` : "Reading your timeline…") : "Choose files"} onPress={pickAndUpload} loading={busy} style={{ marginTop: 22 }} />
        <Text style={{ color: colors.muted, fontSize: 13, marginTop: 10, textAlign: "center", lineHeight: 18 }}>
          One file, several, or a .zip, up to {cfg.max_upload_mb || 80} MB
        </Text>
        {busy ? null : <TextButton title="No file? Use my photos instead" onPress={() => navigation.replace("PhotoScan")} style={{ marginTop: 6 }} />}
      </ScrollView>
    </View>
  );
}
