import * as FileSystem from "expo-file-system";
import * as MediaLibrary from "expo-media-library";
import React, { useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Api } from "../api";
import Button from "../components/Button";
import DateRangePicker from "../components/DateRangePicker";
import { useToast } from "../components/Toast";
import { ModalHeader, Notice, TextButton } from "../components/ui";
import { useStopGuard } from "../components/useStopGuard";
import { colors, trustLabel } from "../theme";

const BATCH_SIZE = 200; // assets fetched per getAssetsAsync page
const CONCURRENCY = 16; // getAssetInfoAsync calls in flight at once
const MIN_POINTS = 20; // server's minimum per upload

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(new Array(Math.min(limit, items.length)).fill(0).map(worker));
  return out;
}

// Builds a {"photoPoints": [...]} timeline straight from the phone's photo library -
// an alternative to exporting a Google Timeline JSON. Nothing leaves the device except
// the timestamp + coordinates of photos that already carry GPS EXIF data.
export default function PhotoScanModal({ navigation, cfg, onDone }) {
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const [dateFrom, setDateFrom] = useState(null);
  const [dateTo, setDateTo] = useState(null);
  const [phase, setPhase] = useState(null); // null | scan | upload
  const [progress, setProgress] = useState(null); // { scanned, total, found }
  const [error, setError] = useState(null);
  const run = useRef(null); // the AbortController of the scan in progress

  const stop = () => run.current && run.current.abort();
  useEffect(() => stop, []);
  const leaving = useStopGuard(navigation, !!phase, stop, "Stop adding your photos?");

  async function scanAndUpload() {
    const ctrl = new AbortController();
    run.current = ctrl;
    const stopped = () => ctrl.signal.aborted;
    setError(null);
    setPhase("scan");
    setProgress({ scanned: 0, total: 0, found: 0 });
    let fileUri = null;
    try {
      const perm = await MediaLibrary.requestPermissionsAsync();
      if (perm.status !== "granted") return setError("Allow access to your photos in your phone's settings, then try again.");

      const baseOpts = {
        mediaType: [MediaLibrary.MediaType.photo],
        sortBy: [MediaLibrary.SortBy.creationTime],
        createdAfter: dateFrom ? dateFrom.getTime() : undefined,
        createdBefore: dateTo ? dateTo.getTime() : undefined,
      };
      const points = [];
      let scanned = 0;
      let after;
      let hasNextPage = true;
      while (hasNextPage) {
        const page = await MediaLibrary.getAssetsAsync({ ...baseOpts, first: BATCH_SIZE, after });
        const infos = await mapLimit(page.assets, CONCURRENCY, async (asset) => {
          if (stopped()) return null;
          try {
            return await MediaLibrary.getAssetInfoAsync(asset);
          } catch (e) {
            return null;
          }
        });
        if (stopped()) return;
        for (const info of infos) {
          scanned++;
          const loc = info && info.location;
          if (loc && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude) && (loc.latitude !== 0 || loc.longitude !== 0)) {
            const t = Math.round((info.creationTime || Date.now()) / 1000);
            points.push({ t, lat: loc.latitude, lon: loc.longitude });
          }
        }
        setProgress({ scanned, total: page.totalCount, found: points.length });
        after = page.endCursor;
        hasNextPage = page.hasNextPage;
      }

      if (points.length < MIN_POINTS) {
        return setError(
          points.length === 0
            ? "None of those photos have a location saved. Photos sent through other apps often lose it, so look for ones taken with this phone's camera."
            : `Only ${points.length} photos have a location, and it takes at least ${MIN_POINTS}. Try more dates.`
        );
      }

      setPhase("upload");
      points.sort((a, b) => a.t - b.t);
      fileUri = FileSystem.cacheDirectory + `photo-timeline-${Date.now()}.json`;
      await FileSystem.writeAsStringAsync(fileUri, JSON.stringify({ photoPoints: points }));
      if (cfg && cfg.max_upload_mb) {
        const info = await FileSystem.getInfoAsync(fileUri);
        if (info.size && info.size > cfg.max_upload_mb * 1048576) return setError(`That's more than the ${cfg.max_upload_mb} MB limit. Choose fewer dates.`);
      }
      if (stopped()) return;
      const u = await Api.upload(fileUri, "photo-timeline.json", ctrl.signal);
      toast(`Timeline added from ${points.length} photos${u.trust.level === "high" ? "" : `. ${trustLabel(u.trust.level)}`}`);
      await onDone();
      leaving();
      navigation.goBack();
    } catch (e) {
      if (stopped()) onDone(); // it may have just made it: show what the server has
      else setError(e.message || "Couldn't read your photos. Please try again.");
    } finally {
      // The list of places doesn't need to stay in the app's cache.
      if (fileUri) FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
      setPhase(null);
      setProgress(null);
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.panel }}>
      <ModalHeader title="Use my photos" onClose={() => navigation.goBack()} />
      <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 4, paddingBottom: insets.bottom + 30 }}>
        <Text style={{ color: colors.muted, fontSize: 14.5, lineHeight: 21 }}>
          Your timeline is made from the place and time saved in your photos. The photos themselves stay on your phone.
        </Text>
        <Text style={{ color: colors.text, fontWeight: "700", fontSize: 14.5, marginTop: 20, marginBottom: 8 }}>Only these dates (optional)</Text>
        <DateRangePicker from={dateFrom} to={dateTo} onChangeFrom={setDateFrom} onChangeTo={setDateTo} />

        {progress ? (
          <View accessibilityLiveRegion="polite" style={{ marginTop: 22 }}>
            <Text style={{ color: colors.text, fontSize: 14.5 }}>
              {phase === "upload" ? "Uploading your timeline…" : progress.total ? `${progress.scanned} of ${progress.total} photos, ${progress.found} with a place` : "Looking for photos…"}
            </Text>
            <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.line, marginTop: 10, overflow: "hidden" }}>
              <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.accent, width: `${progress.total ? Math.round((progress.scanned / progress.total) * 100) : 0}%` }} />
            </View>
          </View>
        ) : null}

        {error ? <Notice kind="bad" style={{ marginTop: 18 }}>{error}</Notice> : null}
        <Button title={phase === "scan" ? "Reading your photos…" : phase === "upload" ? "Uploading…" : "Scan my photos"} onPress={scanAndUpload} loading={!!phase} style={{ marginTop: 22 }} />
        {phase === "scan" ? <TextButton title="Stop" onPress={stop} style={{ marginTop: 6 }} /> : null}
      </ScrollView>
    </View>
  );
}
