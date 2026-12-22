import React, { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Api } from "../api";
import { useAuth } from "../auth";
import Button from "../components/Button";
import Card from "../components/Card";
import Icon from "../components/Icon";
import Pill from "../components/Pill";
import { useToast } from "../components/Toast";
import { confirm } from "../components/confirm";
import { Loading, OfflineNotice, ScreenTitle, TextButton, usePull } from "../components/ui";
import { colors, dateSpan, deletedIn, keepPhrase, sourceName, trustLabel } from "../theme";

export default function TimelineScreen({ data, navigation }) {
  const { uploads, loaded, refresh, cfg } = data;
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const pull = usePull(refresh);
  const keep = user && user.upload_keep_hours != null ? user.upload_keep_hours : cfg.upload_ttl_hours;

  async function removeZone(upload, i) {
    if (!(await confirm("Stop hiding this area?", "New checks can then include times you were both here.", "Stop hiding"))) return;
    try {
      await Api.putZones(upload.id, upload.zones.filter((_, idx) => idx !== i));
      await refresh();
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function deleteUpload(id) {
    if (!(await confirm("Delete this timeline?", "It's removed from the server now. Finished checks keep their results."))) return;
    try {
      await Api.deleteUpload(id);
      toast("Timeline deleted");
      await refresh();
    } catch (e) {
      toast(e.message, true);
    }
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={{ padding: 16, paddingTop: insets.top + 16, paddingBottom: 40 }} refreshControl={pull}>
      <ScreenTitle sub={cfg.upload_ttl_hours == null && !user ? null : `Only you can see it. It's ${keepPhrase(keep)}.`}>My timeline</ScreenTitle>
      <OfflineNotice data={data} />
      {!loaded ? (
        data.error ? null : <Loading />
      ) : (
        <>
          {uploads.map((u) => (
            <UploadCard
              key={u.id}
              upload={u}
              onRemoveZone={removeZone}
              onDelete={() => deleteUpload(u.id)}
              onView={() => navigation.navigate("MyTimeline", { uploadId: u.id, uploadLabel: dateSpan(u) })}
            />
          ))}
          <Text accessibilityRole="header" style={{ color: colors.text, fontWeight: "700", fontSize: 16, marginTop: uploads.length ? 22 : 4, marginBottom: 4 }}>
            {uploads.length ? "Add another" : "Add your timeline"}
          </Text>
          <AddOption icon="folder" title="Use a file" text="From Google Maps, Strava, Apple Health, Samsung Health, Garmin, Swarm and others" onPress={() => navigation.navigate("Import")} />
          <AddOption icon="camera" title="Use my photos" text="From the place and time saved in your photos" onPress={() => navigation.navigate("PhotoScan")} />
        </>
      )}
    </ScrollView>
  );
}

function AddOption({ icon, title, text, onPress }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${text}`}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        backgroundColor: pressed ? colors.panel2 : colors.panel,
        borderWidth: 1,
        borderColor: colors.line,
        borderRadius: 16,
        padding: 14,
        marginVertical: 5,
      })}
    >
      <Icon name={icon} size={26} color={colors.accent} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.text, fontWeight: "700", fontSize: 15.5 }}>{title}</Text>
        <Text style={{ color: colors.muted, fontSize: 13, marginTop: 2, lineHeight: 18 }}>{text}</Text>
      </View>
      <Icon name="right" size={18} color={colors.muted} />
    </Pressable>
  );
}

function UploadCard({ upload, onRemoveZone, onDelete, onView }) {
  const t = upload.trust;
  const [showZones, setShowZones] = useState(false);
  const n = upload.zones.length;
  return (
    <Card>
      <Text style={{ color: colors.text, fontWeight: "700", fontSize: 16 }}>{dateSpan(upload)}</Text>
      <Text style={{ color: colors.muted, fontSize: 13.5, marginTop: 3 }}>
        {sourceName(upload)} · {deletedIn(upload.expires_at)}
      </Text>
      {t.level !== "high" ? (
        <View style={{ marginTop: 10, gap: 4 }}>
          <Pill label={trustLabel(t.level)} level={t.level} />
          {t.reasons.map((r, i) => (
            <Text key={i} style={{ color: colors.muted, fontSize: 13, lineHeight: 18 }}>
              {r}
            </Text>
          ))}
        </View>
      ) : null}
      <Button title="View on map" variant="ghost" onPress={onView} style={{ marginTop: 12 }} />
      {n ? (
        <Pressable
          onPress={() => setShowZones(!showZones)}
          accessibilityRole="button"
          accessibilityState={{ expanded: showZones }}
          style={{ minHeight: 48, flexDirection: "row", alignItems: "center", gap: 8, marginTop: 6 }}
        >
          <Text style={{ color: colors.text, fontSize: 14, flex: 1 }}>
            {n} hidden area{n === 1 ? "" : "s"} <Text style={{ color: colors.muted }}>(home and work)</Text>
          </Text>
          <Icon name={showZones ? "up" : "down"} size={18} color={colors.muted} />
        </Pressable>
      ) : null}
      {showZones ? (
        <View>
          <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 18 }}>Crossings in these areas are never shown to anyone.</Text>
          {upload.zones.map((z, i) => {
            const name = z.place || `Area ${i + 1}`;
            return (
              <View key={i} style={{ flexDirection: "row", alignItems: "center" }}>
                <Text style={{ color: colors.text, fontSize: 14, flex: 1 }}>{name}</Text>
                <TextButton title="Stop hiding" accessibilityLabel={`Stop hiding ${name}`} onPress={() => onRemoveZone(upload, i)} />
              </View>
            );
          })}
        </View>
      ) : null}
      <TextButton title="Delete" accessibilityLabel={`Delete the timeline ${dateSpan(upload)}`} color={colors.bad} align="left" onPress={onDelete} style={{ alignSelf: "flex-start", marginLeft: -8, marginBottom: -10 }} />
    </Card>
  );
}
