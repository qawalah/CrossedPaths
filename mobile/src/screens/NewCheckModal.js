import React, { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Api } from "../api";
import Button from "../components/Button";
import CheckOptions, { apiDates } from "../components/CheckOptions";
import TimelineChoice from "../components/TimelineChoice";
import { useToast } from "../components/Toast";
import { Field, ModalHeader, Notice } from "../components/ui";
import { colors, DEFAULT_RADIUS, DEFAULT_WINDOW } from "../theme";

export const PRIVACY = "They only see when and roughly where your paths crossed, never your route or timeline. Your home and work are left out.";

// Ask someone to check paths. With `connectionId` it's someone I'm already connected with; without,
// I type a username and the request carries the check with it. Asking is my own agreement.
export default function NewCheckModal({ route, navigation, data }) {
  const { connectionId, other, radius, window } = route.params || {};
  const { uploads, connections, loaded, refresh } = data;
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const [handle, setHandle] = useState("");
  const [uploadId, setUploadId] = useState(uploads[0] && uploads[0].id);
  // The list may arrive after this screen opens, or change while it's open.
  useEffect(() => {
    if (uploads[0] && !uploads.some((u) => u.id === uploadId)) setUploadId(uploads[0].id);
  }, [uploads, uploadId]);
  const [opt, setOpt] = useState({ radius: radius || DEFAULT_RADIUS, window: window || DEFAULT_WINDOW, from: null, to: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function send() {
    const name = handle.trim().replace(/^@/, "").toLowerCase();
    if (!connectionId && !name) return setError("Enter their username.");
    const known = connectionId ? null : connections.find((c) => c.other.toLowerCase() === name);
    if (known && known.status === "pending") {
      // They already asked me: answering that is the same thing.
      if (known.direction === "incoming") return navigation.replace("ReviewCheck", { connectionId: known.id });
      return setError(`You've already asked @${known.other}. They haven't answered yet.`);
    }
    setBusy(true);
    setError(null);
    try {
      const check = { upload_id: uploadId, radius_m: opt.radius, window_min: opt.window, ...apiDates(opt) };
      const conn = connectionId || (known && known.id);
      if (conn) await Api.createCheck({ connection_id: conn, ...check });
      const r = conn ? null : await Api.requestConnection(name, check);
      // They had just asked me too: that's both of us agreeing, so it's already under way.
      if (r && r.status === "accepted") toast(r.check && r.check.status !== "awaiting_consent" ? "Checking now" : r.note || `You're connected with @${name}.`);
      else toast(`Sent. @${other || name} has to agree first.`);
      await refresh();
      navigation.navigate("Main", { screen: "People" });
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.panel }}>
      <ModalHeader title={other ? `Check paths with @${other}` : "Check paths with someone"} onClose={() => navigation.goBack()} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, paddingTop: 4, paddingBottom: insets.bottom + 30 }}>
        {uploads.length ? (
          <>
            {connectionId ? null : (
              <Field
                label="Their username"
                style={{ marginBottom: 14 }}
                value={handle}
                onChangeText={(t) => {
                  setHandle(t);
                  setError(null);
                }}
                placeholder="@username"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                returnKeyType="send"
                onSubmitEditing={send}
              />
            )}
            <Text style={{ color: colors.muted, fontSize: 14, lineHeight: 20 }}>{PRIVACY}</Text>
          </>
        ) : null}
        <TimelineChoice uploads={uploads} loaded={loaded} value={uploadId} onChange={setUploadId} navigation={navigation} />
        {uploads.length ? (
          <>
            <CheckOptions value={opt} onChange={setOpt} />
            {error ? <Notice kind="bad" style={{ marginTop: 16 }}>{error}</Notice> : null}
            <Button title="Ask to check paths" onPress={send} loading={busy} style={{ marginTop: 20 }} />
          </>
        ) : null}
        {connectionId ? null : (
          <View style={{ marginTop: 32, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 20 }}>
            <Text style={{ color: colors.text, fontWeight: "700", fontSize: 16 }}>Together right now?</Text>
            <Text style={{ color: colors.muted, fontSize: 14, marginTop: 4, marginBottom: 12, lineHeight: 20 }}>Scan each other's code or shake your phones together to check on the spot.</Text>
            <Button title="Meet in person" variant="ghost" onPress={() => navigation.replace("AddNearby")} />
          </View>
        )}
      </ScrollView>
    </View>
  );
}
