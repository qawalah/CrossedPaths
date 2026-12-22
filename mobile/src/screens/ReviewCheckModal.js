import React, { useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Api } from "../api";
import Button from "../components/Button";
import CheckOptions, { apiDates } from "../components/CheckOptions";
import TimelineChoice from "../components/TimelineChoice";
import { useToast } from "../components/Toast";
import { confirm } from "../components/confirm";
import { Loading, ModalHeader, Notice, TextButton } from "../components/ui";
import { colors, DEFAULT_RADIUS, DEFAULT_WINDOW } from "../theme";
import { PRIVACY } from "./NewCheckModal";

// Someone wants to check paths with me: a new person's request (`connectionId`) or a check from
// someone I'm connected with (`checkId`). To me they're the same question. The distance and time
// are theirs; I choose my timeline and, if I like, my dates.
export default function ReviewCheckModal({ route, navigation, data }) {
  const { checkId, connectionId } = route.params;
  const { uploads, checks, connections, loaded, refresh } = data;
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [dates, setDates] = useState({ from: null, to: null });
  const [uploadId, setUploadId] = useState(uploads[0] && uploads[0].id);
  useEffect(() => {
    if (uploads[0] && !uploads.some((u) => u.id === uploadId)) setUploadId(uploads[0].id);
  }, [uploads, uploadId]);

  const found = connectionId
    ? connections.find((c) => c.id === connectionId && c.status === "pending" && c.direction === "incoming")
    : checks.find((c) => c.id === checkId && c.status === "awaiting_consent" && !c.my_consent);
  const last = useRef(null);
  if (found) last.current = found;
  const item = found || (busy ? last.current : null); // it stops being "waiting" while I'm answering it
  const home = () => navigation.navigate("Main", { screen: "People" });

  if (!item) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.panel }}>
        <ModalHeader title="Check paths" onClose={() => navigation.goBack()} />
        {loaded ? (
          <View style={{ padding: 20 }}>
            <Text style={{ color: colors.text, fontSize: 15, lineHeight: 21, marginBottom: 16 }}>This request isn't waiting any more. It was answered, cancelled or ran out of time.</Text>
            <Button title="Back to People" variant="ghost" onPress={home} />
          </View>
        ) : (
          <Loading />
        )}
      </View>
    );
  }

  const radius = item.radius_m || DEFAULT_RADIUS, window = item.window_min || DEFAULT_WINDOW;

  async function agree() {
    setBusy(true);
    setError(null);
    let connected = false;
    try {
      const mine = { upload_id: uploadId, ...apiDates(dates) };
      let check;
      if (connectionId) {
        const r = await Api.respondConnection(connectionId, "accept", mine);
        connected = true;
        // Their request came without a check (or the server is an older one): ask for it now.
        check = r.check || (await Api.createCheck({ connection_id: connectionId, radius_m: radius, window_min: window, ...mine }));
      } else {
        check = await Api.consentCheck(checkId, mine);
      }
      toast(check && check.status === "awaiting_consent" ? `You're connected. @${item.other} has to agree to the check too.` : "Checking now");
      await refresh();
      home();
    } catch (e) {
      if (connected) {
        toast(`You're connected, but the check couldn't start. ${e.message}`, true);
        await refresh();
        home();
      } else {
        setError(e.message);
        setBusy(false);
      }
    }
  }

  async function decline() {
    if (!(await confirm(`Decline @${item.other}?`, connectionId ? "Nothing is compared. They can ask again in 7 days." : "Nothing is compared this time. You stay connected.", "Decline"))) return;
    setBusy(true);
    setError(null);
    try {
      if (connectionId) await Api.respondConnection(connectionId, "decline");
      else await Api.declineCheck(checkId);
      toast("Declined");
      await refresh();
      home();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.panel }}>
      <ModalHeader title={`@${item.other} wants to check paths with you`} onClose={() => navigation.goBack()} />
      <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 4, paddingBottom: insets.bottom + 30 }}>
        <Text style={{ color: colors.muted, fontSize: 14, lineHeight: 20 }}>{PRIVACY} Nothing is compared until you agree.</Text>
        <TimelineChoice uploads={uploads} loaded={loaded} value={uploadId} onChange={setUploadId} navigation={navigation} />
        {uploads.length ? (
          <>
            <CheckOptions fixed value={{ radius, window, ...dates }} onChange={({ from, to }) => setDates({ from, to })} />
            {error ? <Notice kind="bad" style={{ marginTop: 16 }}>{error}</Notice> : null}
            <Button title="Agree and check" onPress={agree} loading={busy} disabled={!uploadId} style={{ marginTop: 20 }} />
          </>
        ) : error ? (
          <Notice kind="bad" style={{ marginTop: 16 }}>{error}</Notice>
        ) : null}
        <View style={{ flexDirection: "row", justifyContent: "center", gap: 20, marginTop: 8 }}>
          <TextButton title="Not now" onPress={() => navigation.goBack()} disabled={busy} />
          <TextButton title="Decline" color={colors.bad} onPress={decline} disabled={busy} />
        </View>
      </ScrollView>
    </View>
  );
}
