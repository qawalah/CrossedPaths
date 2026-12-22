import { CameraView, useCameraPermissions } from "expo-camera";
import * as Location from "expo-location";
import { Accelerometer } from "expo-sensors";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, Share, Text, Vibration, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Button from "../components/Button";
import Card from "../components/Card";
import Icon from "../components/Icon";
import TimelineChoice from "../components/TimelineChoice";
import { useToast } from "../components/Toast";
import { Field, ModalHeader, Notice, Segmented, TextButton } from "../components/ui";
import { Api, getServerState, hostOf } from "../api";
import { failureText } from "../people";
import { colors, unusualSettings } from "../theme";
import { PRIVACY } from "./NewCheckModal";

const MODES = [
  ["show", "My code"],
  ["scan", "Scan"],
  ["shake", "Shake"],
];

/** Pull the code out of whatever was scanned or typed: an invite URL (…/pair/CODE),
 * a crosspaths://pair/CODE link, or the bare code. */
export function codeFrom(text) {
  const s = String(text || "").trim();
  const m = s.match(/pair\/([A-Za-z0-9]{6,16})/);
  if (m) return m[1].toUpperCase();
  const bare = s.replace(/[\s-]/g, "");
  return /^[A-Za-z0-9]{6,16}$/.test(bare) ? bare.toUpperCase() : null;
}

// Meet someone in person: one shows a code (or shares a link), the other scans it - or both
// shake their phones together. Either way you're connected immediately and, if you both have a
// timeline uploaded, the check runs straight away: doing this together IS both of you agreeing.
export default function AddNearbyScreen({ route, navigation, uploads, loaded, onDone, onPaired }) {
  const insets = useSafeAreaInsets();
  const linkCode = route.params && route.params.code ? codeFrom(route.params.code) : null;
  const [mode, setMode] = useState(linkCode ? "scan" : "show");
  const [uploadId, setUploadId] = useState(uploads[0] && uploads[0].id);
  const [result, setResult] = useState(null); // pairing result from the server

  useEffect(() => {
    if (uploads[0] && !uploads.some((u) => u.id === uploadId)) setUploadId(uploads[0].id);
  }, [uploads, uploadId]);
  // A link from another server can't work here, and the app never changes server by itself.
  const linkServer = route.params && route.params.server;
  const { home, alt } = getServerState();
  const foreign = linkServer && ![home, alt].some((a) => a && hostOf(a).toLowerCase() === hostOf(linkServer).toLowerCase()) ? hostOf(linkServer) : null;

  const finish = useCallback(
    (r) => {
      setResult(r);
      Vibration.vibrate(60);
      onPaired && onPaired();
      onDone && onDone();
    },
    [onDone, onPaired]
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.panel }}>
      <ModalHeader title="Meet in person" onClose={() => navigation.goBack()} />
      <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 4, paddingBottom: insets.bottom + 40 }} keyboardShouldPersistTaps="handled">
        {result ? (
          <PairResult result={result} navigation={navigation} onAgain={() => setResult(null)} />
        ) : !loaded ? (
          // Opened straight from an invite link: wait for your timelines, so connecting
          // knows which one to use instead of connecting with none.
          <ActivityIndicator accessibilityLabel="Loading" color={colors.accent} style={{ marginTop: 30 }} />
        ) : (
          <>
            <Text style={{ color: colors.muted, fontSize: 14, lineHeight: 20 }}>Connecting this way counts as both of you agreeing to a check. {PRIVACY}</Text>
            {foreign ? (
              <Notice kind="warn" style={{ marginTop: 14 }}>
                This invite is from another server ({foreign}), so it won't work with your account here. Ask them which server to use.
              </Notice>
            ) : null}
            {uploads.length ? (
              <TimelineChoice uploads={uploads} value={uploadId} onChange={setUploadId} navigation={navigation} />
            ) : (
              <Notice action="Add my timeline" onAction={() => navigation.navigate("Import")} style={{ marginTop: 14 }}>
                Add your timeline first to check right away. Without one you'll only be connected.
              </Notice>
            )}
            <Segmented label="How to connect" options={MODES} value={mode} onChange={setMode} style={{ marginTop: 18 }} />
            {mode === "show" ? <ShowCode uploadId={uploadId} onPaired={finish} /> : null}
            {mode === "scan" ? <ScanCode uploadId={uploadId} initialCode={foreign ? null : linkCode} onPaired={finish} /> : null}
            {mode === "shake" ? <ShakeToPair uploadId={uploadId} onPaired={finish} /> : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

// ---------------- show a QR + share the invite link ----------------
function ShowCode({ uploadId, onPaired }) {
  const toast = useToast();
  const [code, setCode] = useState(null);
  const [err, setErr] = useState(null);
  const [now, setNow] = useState(Date.now());

  const make = useCallback(async () => {
    setErr(null);
    setCode(null);
    try {
      setCode(await Api.pairCode(uploadId));
    } catch (e) {
      setErr(e.message);
    }
  }, [uploadId]);

  useEffect(() => {
    make();
  }, [make]);

  // Watch for the other person scanning it.
  useEffect(() => {
    if (!code) return;
    const id = setInterval(async () => {
      setNow(Date.now());
      if (Date.now() / 1000 > code.expires_at) return clearInterval(id);
      try {
        const st = await Api.pairPreview(code.code);
        if (st.used && st.other) {
          clearInterval(id);
          onPaired(st);
        }
      } catch (e) {
        /* transient; keep polling */
      }
    }, 2000);
    return () => clearInterval(id);
  }, [code, onPaired]);

  if (err) {
    return (
      <Notice kind="bad" action="Try again" onAction={make} style={{ marginTop: 16 }}>
        {err}
      </Notice>
    );
  }
  if (!code) return <ActivityIndicator color={colors.accent} style={{ marginTop: 30 }} />;

  const left = Math.max(0, Math.round(code.expires_at - now / 1000));
  const expired = left <= 0;
  const pretty = code.code.replace(/(.{5})(.{5})/, "$1 $2");
  return (
    <View style={{ alignItems: "center", marginTop: 18 }}>
      <View style={{ padding: 14, backgroundColor: "#fff", borderRadius: 16, opacity: expired ? 0.25 : 1 }}>
        <QRCode value={code.url} size={220} backgroundColor="#ffffff" color="#0b1220" />
      </View>
      <Text style={{ color: colors.text, fontSize: 22, fontWeight: "800", letterSpacing: 2, marginTop: 14 }} selectable>
        {pretty}
      </Text>
      <Text style={{ color: colors.muted, fontSize: 12.5, marginTop: 4 }}>
        {expired ? "This code has run out." : `Ask them to scan it in CrossPaths. Runs out in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`}
      </Text>
      {expired ? (
        <Button title="New code" onPress={make} style={{ marginTop: 14, alignSelf: "stretch" }} />
      ) : (
        <Button
          title="Share invite link"
          variant="ghost"
          style={{ marginTop: 14, alignSelf: "stretch" }}
          onPress={async () => {
            try {
              // The share sheet includes AirDrop on iPhone and Quick Share / Nearby Share on Android.
              await Share.share({ message: `Connect with me on CrossPaths and check if our paths crossed: ${code.url}` });
            } catch (e) {
              toast("Couldn't open sharing", true);
            }
          }}
        />
      )}
      <Text style={{ color: colors.muted, fontSize: 13, marginTop: 10, textAlign: "center", lineHeight: 18 }}>
        It works once, for someone on the same CrossPaths server as you.
      </Text>
    </View>
  );
}

// ---------------- scan a QR (or type the code) ----------------
function ScanCode({ uploadId, initialCode, onPaired }) {
  const [error, setError] = useState(null);
  const [perm, requestPerm] = useCameraPermissions();
  const [typed, setTyped] = useState("");
  const [preview, setPreview] = useState(null); // { code, from, they_have_timeline, ... }
  const [busy, setBusy] = useState(false);
  const scanning = useRef(true);
  const rejected = useRef({ data: null, at: 0 }); // last code we refused, so a QR left in view doesn't loop

  const look = useCallback(
    async (raw, fromCamera) => {
      if (fromCamera && rejected.current.data === raw && Date.now() - rejected.current.at < 4000) return;
      const reject = () => {
        rejected.current = { data: raw, at: Date.now() };
      };
      const code = codeFrom(raw);
      if (!code) {
        reject();
        setError("That isn't a CrossPaths code.");
        return;
      }
      scanning.current = false;
      setError(null);
      setBusy(true);
      try {
        const p = await Api.pairPreview(code);
        if (p.mine) throw new Error("That's your own code. The other person needs to scan it.");
        setPreview({ ...p, code });
      } catch (e) {
        reject();
        setError(e.message);
        scanning.current = true;
      } finally {
        setBusy(false);
      }
    },
    []
  );

  useEffect(() => {
    if (initialCode) look(initialCode);
  }, [initialCode]);

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      onPaired(await Api.pairRedeem(preview.code, uploadId));
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  if (preview) {
    return (
      <Card style={{ marginTop: 16 }}>
        <Text style={{ color: colors.text, fontSize: 17, fontWeight: "800" }}>Connect with @{preview.from}?</Text>
        <Text style={{ color: colors.muted, marginTop: 6, lineHeight: 20 }}>
          {preview.they_have_timeline
            ? uploadId
              ? `You'll be connected and your paths checked right away${unusualSettings(preview).replace(" ·", ",")}.`
              : "You'll be connected. To check your paths, add your timeline."
            : `You'll be connected. @${preview.from} hasn't added a timeline yet, so you can't check paths until then.`}
        </Text>
        {error ? <Notice kind="bad" style={{ marginTop: 12 }}>{error}</Notice> : null}
        <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
          <Button title="Cancel" variant="ghost" onPress={() => { setPreview(null); scanning.current = true; }} disabled={busy} />
          <Button title={preview.they_have_timeline && uploadId ? "Connect & check" : uploadId ? "Connect" : "Connect only"} onPress={connect} loading={busy} style={{ flex: 1 }} />
        </View>
      </Card>
    );
  }

  return (
    <View style={{ marginTop: 16 }}>
      {error ? <Notice kind="bad" style={{ marginBottom: 12 }}>{error}</Notice> : null}
      {!perm ? (
        <ActivityIndicator color={colors.accent} />
      ) : !perm.granted ? (
        <Card>
          <Text style={{ color: colors.text }}>CrossPaths needs the camera to scan the other person's code.</Text>
          <Button title="Allow camera" onPress={requestPerm} style={{ marginTop: 10 }} />
        </Card>
      ) : (
        <View style={{ height: 300, borderRadius: 16, overflow: "hidden", borderWidth: 1, borderColor: colors.line }}>
          <CameraView
            style={{ flex: 1 }}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={({ data }) => {
              if (scanning.current && !busy) look(data, true);
            }}
          />
          {busy ? (
            <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", backgroundColor: "#0008" }}>
              <ActivityIndicator color={colors.accent} />
            </View>
          ) : null}
        </View>
      )}
      <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-end", marginTop: 16 }}>
        <Field
          label="Or type their code"
          style={{ flex: 1 }}
          value={typed}
          onChangeText={setTyped}
          placeholder="ABCDE 12345"
          autoCapitalize="characters"
          autoCorrect={false}
          returnKeyType="go"
          onSubmitEditing={() => typed.trim() && !busy && look(typed)}
          inputStyle={{ letterSpacing: 1.5 }}
        />
        <Button title="Continue" onPress={() => look(typed)} disabled={!typed.trim() || busy} />
      </View>
    </View>
  );
}

// ---------------- shake phones together ----------------
const SHAKE_G = 1.9; // acceleration (in g; resting = 1) that counts as a jolt...
const SETTLE_G = 1.3; // ...the reading must drop back below this between jolts...
const SHAKE_PEAKS = 2; // ...and this many separate jolts...
const SHAKE_WITHIN_MS = 1000; // ...within this long make a shake (one knock isn't)

function ShakeToPair({ uploadId, onPaired }) {
  const [perm, setPerm] = useState(null); // null | granted | denied
  const [fix, setFix] = useState(null); // latest location
  const [state, setState] = useState("ready"); // ready | sending | waiting | ambiguous | timeout | error
  const [msg, setMsg] = useState("");
  const peaks = useRef([]);
  const armed = useRef(true); // false until the reading settles after a jolt
  const busy = useRef(false);
  const fixRef = useRef(null);

  // Location first: shakes are matched by time AND place, and a GPS fix can take a few seconds,
  // so start getting one as soon as this tab opens rather than at the moment of the shake.
  useEffect(() => {
    let sub = null;
    let cancelled = false;
    (async () => {
      const p = await Location.requestForegroundPermissionsAsync();
      if (cancelled) return;
      if (p.status !== "granted") return setPerm("denied");
      setPerm("granted");
      const last = await Location.getLastKnownPositionAsync().catch(() => null);
      if (cancelled) return;
      if (last) {
        fixRef.current = last;
        setFix(last);
      }
      const s = await Location.watchPositionAsync({ accuracy: Location.Accuracy.Balanced, timeInterval: 3000, distanceInterval: 5 }, (loc) => {
        fixRef.current = loc;
        setFix(loc);
      });
      if (cancelled) s.remove(); // the tab closed while we were starting: stop GPS right away
      else sub = s;
    })();
    return () => {
      cancelled = true;
      if (sub) sub.remove();
    };
  }, []);

  const send = useCallback(async () => {
    const loc = fixRef.current;
    if (!loc || busy.current) return;
    busy.current = true;
    setState("sending");
    Vibration.vibrate(40);
    try {
      let r = await Api.shake(loc.coords.latitude, loc.coords.longitude, loc.coords.accuracy || 50, uploadId);
      const started = Date.now();
      setState("waiting");
      while (r.status === "waiting" && Date.now() - started < 12000) {
        await new Promise((res) => setTimeout(res, 700));
        r = await Api.shakeStatus(r.id);
      }
      if (r.status === "paired") return onPaired(r);
      setState(r.status === "ambiguous" ? "ambiguous" : "timeout");
    } catch (e) {
      setState("error");
      setMsg(e.message);
    } finally {
      busy.current = false;
    }
  }, [uploadId, onPaired]);

  useEffect(() => {
    if (perm !== "granted") return;
    Accelerometer.setUpdateInterval(60);
    const sub = Accelerometer.addListener(({ x, y, z }) => {
      if (busy.current) return;
      const g = Math.sqrt(x * x + y * y + z * z);
      if (g < SETTLE_G) armed.current = true;
      if (g < SHAKE_G || !armed.current) return;
      armed.current = false;
      const now = Date.now();
      peaks.current = [...peaks.current.filter((t) => now - t < SHAKE_WITHIN_MS), now];
      if (peaks.current.length >= SHAKE_PEAKS) {
        peaks.current = [];
        send();
      }
    });
    return () => sub.remove();
  }, [perm, send]);

  if (perm === "denied") {
    return (
      <Card style={{ marginTop: 16 }}>
        <Text style={{ color: colors.text, lineHeight: 20 }}>
          Shaking needs your location, to tell that your two phones are together. Allow location for CrossPaths in your phone's
          settings, or use a code instead.
        </Text>
      </Card>
    );
  }

  const status = {
    ready: fix ? "Hold your phones side by side and shake them together." : "Finding your location…",
    sending: "Shaken! Looking for the other phone…",
    waiting: "Looking for the other phone… keep this screen open.",
    ambiguous: "Several people shook at the same moment nearby. Use a code instead, so you connect with the right person.",
    timeout: "Didn't find the other phone. Shake again at the same moment, or use a code.",
    error: msg,
  }[state];

  return (
    <View style={{ alignItems: "center", marginTop: 24 }}>
      <Icon name="phone" size={64} strokeWidth={1.3} color={colors.accent} />
      <Text accessibilityLiveRegion="polite" style={{ color: colors.text, fontSize: 16, fontWeight: "700", textAlign: "center", marginTop: 12, lineHeight: 22 }}>{status}</Text>
      {state === "waiting" || state === "sending" ? <ActivityIndicator color={colors.accent} style={{ marginTop: 12 }} /> : null}
      {(state === "timeout" || state === "ambiguous" || state === "error") && fix ? (
        <Button title="Look again" variant="ghost" onPress={() => { setState("ready"); send(); }} style={{ marginTop: 14, alignSelf: "stretch" }} />
      ) : null}
      <Text style={{ color: colors.muted, fontSize: 13, marginTop: 16, textAlign: "center", lineHeight: 18 }}>
        You both need this screen open. Your location is only used to match the two shakes and is deleted within minutes.
      </Text>
    </View>
  );
}

// ---------------- what happened ----------------
function PairResult({ result, navigation, onAgain }) {
  const [check, setCheck] = useState(result.check);

  useEffect(() => {
    if (!check || check.status !== "running") return;
    const id = setInterval(async () => {
      try {
        const c = await Api.getCheck(check.id);
        setCheck(c);
        if (c.status !== "running") clearInterval(id);
      } catch (e) {
        /* keep trying */
      }
    }, 1500);
    return () => clearInterval(id);
  }, [check && check.id, check && check.status]);

  // Crossed: that's what you came for, so go straight to it after a moment to read "Connected".
  const crossed = !!(check && check.status === "done" && check.events_count);
  useEffect(() => {
    if (!crossed) return;
    const t = setTimeout(() => navigation.replace("Results", { checkId: check.id }), 1200);
    return () => clearTimeout(t);
  }, [crossed]);

  return (
    <View style={{ marginTop: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Icon name="check" size={26} color={colors.good} strokeWidth={2.4} />
        <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 19, fontWeight: "800", flex: 1 }}>
          Connected with @{result.other}
        </Text>
      </View>
      {result.note ? <Text style={{ color: colors.muted, marginTop: 8, lineHeight: 20 }}>{result.note}</Text> : null}
      {check ? (
        <View accessibilityLiveRegion="polite" style={{ marginTop: 14 }}>
          {check.status === "running" ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <ActivityIndicator color={colors.accent} />
              <Text style={{ color: colors.muted, fontSize: 15 }}>Checking your paths…</Text>
            </View>
          ) : check.status === "done" ? (
            <Text style={{ color: colors.text, fontSize: 16, lineHeight: 22 }}>
              {crossed ? `You crossed ${check.events_count === 1 ? "once" : `${check.events_count} times`}. Opening the results…` : "Your paths didn't cross."}
            </Text>
          ) : (
            <Text style={{ color: colors.bad, lineHeight: 20 }}>{failureText(check)}</Text>
          )}
        </View>
      ) : null}
      {crossed ? null : (
        <>
          {check && check.status === "done" ? (
            <Button title="See why" variant="ghost" onPress={() => navigation.replace("Results", { checkId: check.id })} style={{ marginTop: 18 }} />
          ) : null}
          <Button title="Done" onPress={() => navigation.navigate("Main", { screen: "People" })} style={{ marginTop: 10 }} />
          <TextButton title="Connect with someone else" onPress={onAgain} style={{ marginTop: 6 }} />
        </>
      )}
    </View>
  );
}
