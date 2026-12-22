import React, { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Api } from "../api";
import Button from "../components/Button";
import Card from "../components/Card";
import Icon from "../components/Icon";
import Sheet from "../components/Sheet";
import { useToast } from "../components/Toast";
import { confirm } from "../components/confirm";
import { IconButton, Loading, OfflineNotice, ScreenTitle, SectionTitle, TextButton, usePull } from "../components/ui";
import { buildPeople, needsAnswer } from "../people";
import { colors, dateStr, timeUntil, unusualSettings } from "../theme";

// Home. Who's waiting for my answer, then one card per person with where things stand and the next step.
export default function PeopleScreen({ navigation, data }) {
  const { uploads, connections, checks, loaded, refresh } = data;
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const pull = usePull(refresh);
  const [moreKey, setMoreKey] = useState(null);
  const answers = needsAnswer(connections, checks);
  const people = buildPeople(connections, checks);
  const more = people.find((p) => p.key === moreKey) || null;

  async function run(action, done) {
    try {
      await action();
      if (done) toast(done);
      await refresh();
    } catch (e) {
      toast(e.message, true);
      refresh();
    }
  }

  async function decline(a) {
    if (!(await confirm(`Decline @${a.other}?`, a.conn ? "Nothing is compared. They can ask again in 7 days." : "Nothing is compared this time. You stay connected.", "Decline"))) return;
    run(() => (a.conn ? Api.respondConnection(a.conn.id, "decline") : Api.declineCheck(a.check.id)), "Declined");
  }
  async function block(a) {
    if (!(await confirm(`Block @${a.other}?`, "They can't ask you again. They aren't told.", "Block"))) return;
    run(() => Api.respondConnection(a.conn.id, "block"), `@${a.other} is blocked`);
  }
  const openResult = (c) => navigation.navigate("Results", { checkId: c.id });
  const newCheck = (p) => navigation.navigate("NewCheck", { connectionId: p.conn.id, other: p.other });

  // Will my timeline be gone before they answer?
  const soonest = (until) => (uploads.length && uploads.every((u) => u.expires_at && (!until || u.expires_at < until)) ? Math.max(...uploads.map((u) => u.expires_at)) : null);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ padding: 16, paddingTop: insets.top + 16, paddingBottom: 40 }}
      keyboardShouldPersistTaps="handled"
      refreshControl={pull}
    >
      <ScreenTitle>People</ScreenTitle>
      <OfflineNotice data={data} />
      {!loaded ? (
        data.error ? null : <Loading />
      ) : (
        <>
          {uploads.length ? (
            <Button title="Check paths with someone" variant={answers.length ? "ghost" : "primary"} onPress={() => navigation.navigate("NewCheck")} style={{ marginBottom: 4 }} />
          ) : (
            <GetStarted onAdd={() => navigation.navigate("Import")} />
          )}

          {answers.length ? <SectionTitle>Waiting for your answer</SectionTitle> : null}
          {answers.map((a) => (
            <Card key={a.key}>
              <Text style={{ color: colors.text, fontWeight: "700", fontSize: 15.5, lineHeight: 21 }}>@{a.other} wants to check paths with you</Text>
              <Button
                title="Review"
                accessibilityLabel={`Review the request from ${a.other}`}
                onPress={() => navigation.navigate("ReviewCheck", a.conn ? { connectionId: a.conn.id } : { checkId: a.check.id })}
                style={{ marginTop: 12 }}
              />
              <View style={{ flexDirection: "row", justifyContent: "center", gap: 20, marginBottom: -8 }}>
                <TextButton title="Decline" accessibilityLabel={`Decline ${a.other}`} onPress={() => decline(a)} />
                {a.conn ? <TextButton title="Block" accessibilityLabel={`Block ${a.other}`} color={colors.muted} onPress={() => block(a)} /> : null}
              </View>
            </Card>
          ))}

          {people.length ? <SectionTitle>Your people</SectionTitle> : null}
          {people.map((p) => {
            const until = p.pending ? (p.conn.wants_check ? soonest() : null) : p.waiting ? soonest(p.waiting.expires_at) : null;
            return (
              <PersonCard
                key={p.key}
                p={p}
                timelineGone={until}
                onAction={() => (p.status.action === "results" ? openResult(p.result) : newCheck(p))}
                onKeep={() => navigation.navigate("Settings")}
                onMore={() => setMoreKey(p.key)}
              />
            );
          })}
          {!people.length && !answers.length && uploads.length ? (
            <Text style={{ color: colors.muted, textAlign: "center", marginTop: 28, lineHeight: 21, paddingHorizontal: 20 }}>
              Nobody here yet. Ask a friend by username, or meet them in person and check on the spot.
            </Text>
          ) : null}
        </>
      )}

      <Sheet visible={!!more} onClose={() => setMoreKey(null)} title={more ? `@${more.other}` : ""}>
        {more ? (
          <MoreActions
            p={more}
            close={() => setMoreKey(null)}
            onCheck={() => newCheck(more)}
            onOpen={openResult}
            onDelete={async (c) => {
              if (await confirm("Delete this result?", "It's deleted for both of you.")) run(() => Api.deleteCheck(c.id), "Result deleted");
            }}
            onCancel={() => run(() => (more.pending ? Api.removeConnection(more.conn.id) : Api.deleteCheck(more.waiting.id)), "Request cancelled")}
            onRemove={async () => {
              if (await confirm(`Remove @${more.other}?`, "All results with this person are deleted, for both of you.", "Remove")) run(() => Api.removeConnection(more.conn.id), `@${more.other} was removed`);
            }}
          />
        ) : null}
      </Sheet>
    </ScrollView>
  );
}

function GetStarted({ onAdd }) {
  return (
    <Card style={{ padding: 18 }}>
      <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 18, fontWeight: "800" }}>
        Get started
      </Text>
      <Step n="1" title="Add your timeline" text="The location history from Google Maps, Strava, Apple Health and others, or from your photos. It stays private." on />
      <Button title="Add my timeline" onPress={onAdd} style={{ marginTop: 14 }} />
      <Step n="2" title="Check paths with someone" text="Ask a friend. Once you both agree, you'll see when and where you were in the same place." />
    </Card>
  );
}

function Step({ n, title, text, on }) {
  return (
    <View style={{ flexDirection: "row", gap: 12, marginTop: 18 }}>
      <View style={{ width: 28, height: 28, borderRadius: 14, borderWidth: 1.5, borderColor: on ? colors.accent : colors.line, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ color: on ? colors.accent : colors.muted, fontWeight: "800", fontSize: 14 }}>{n}</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: on ? colors.text : colors.muted, fontWeight: "700", fontSize: 15.5, marginTop: 3 }}>{title}</Text>
        <Text style={{ color: colors.muted, fontSize: 13.5, marginTop: 4, lineHeight: 19 }}>{text}</Text>
      </View>
    </View>
  );
}

const ACTION = { results: "See results", check: "Check paths", retry: "Try again" };

function PersonCard({ p, timelineGone, onAction, onKeep, onMore }) {
  const s = p.status;
  return (
    <Card style={{ paddingRight: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.text, fontWeight: "700", fontSize: 16 }}>@{p.other}</Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 3 }}>
            {s.busy ? <ActivityIndicator size="small" color={colors.accent} /> : null}
            <Text style={{ color: s.bad ? colors.bad : s.good ? colors.text : colors.muted, fontSize: 14, lineHeight: 20, flexShrink: 1 }}>{s.text}</Text>
          </View>
          {s.extra ? <Text style={{ color: colors.muted, fontSize: 13, marginTop: 2 }}>{s.extra}</Text> : null}
        </View>
        <IconButton icon="more" label={`More for ${p.other}`} color={colors.muted} onPress={onMore} />
      </View>
      {timelineGone ? (
        <View style={{ paddingRight: 8 }}>
          <Text style={{ color: colors.muted, fontSize: 13, marginTop: 8, lineHeight: 18 }}>Your timeline is deleted in {timeUntil(timelineGone)}. If they agree after that, the check can't run.</Text>
          <TextButton title="Keep it longer" onPress={onKeep} align="left" style={{ alignSelf: "flex-start", marginLeft: -8, marginBottom: -8 }} />
        </View>
      ) : null}
      {s.action ? (
        <Button title={ACTION[s.action]} accessibilityLabel={`${ACTION[s.action]}, ${p.other}`} variant="ghost" onPress={onAction} style={{ marginTop: 12, marginRight: 8 }} />
      ) : null}
    </Card>
  );
}

function MoreActions({ p, close, onCheck, onOpen, onDelete, onCancel, onRemove }) {
  // Close first: a dialog or a new screen must not open underneath the sheet.
  const then = (fn) => () => {
    close();
    setTimeout(fn, 250);
  };
  const canCheck = !p.pending && !p.running && !p.waiting && !p.toAnswer;
  return (
    <View>
      {canCheck ? <Row title={p.latest ? "Check again" : "Check paths"} onPress={then(onCheck)} /> : null}
      {p.results.length ? <Text style={{ color: colors.muted, fontSize: 13, marginTop: 12, marginBottom: 2 }}>Results</Text> : null}
      {p.results.map((c) => (
        <View key={c.id} style={{ flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: colors.line }}>
          <Pressable onPress={then(() => onOpen(c))} accessibilityRole="button" style={{ flex: 1, minHeight: 56, justifyContent: "center" }}>
            <Text style={{ color: colors.text, fontSize: 15 }}>{dateStr(c.created_at)}</Text>
            <Text style={{ color: colors.muted, fontSize: 13, marginTop: 1 }}>
              {c.events_count ? `Crossed ${c.events_count === 1 ? "once" : `${c.events_count} times`}` : "Didn't cross"}
              {unusualSettings(c)}
            </Text>
          </Pressable>
          <TextButton title="Delete" accessibilityLabel={`Delete the result from ${dateStr(c.created_at)}`} color={colors.bad} onPress={then(() => onDelete(c))} />
        </View>
      ))}
      {p.pending || p.waiting ? <Row title="Cancel the request" onPress={then(onCancel)} /> : null}
      {p.pending ? null : <Row title={`Remove @${p.other}`} bad onPress={then(onRemove)} />}
    </View>
  );
}

function Row({ title, onPress, bad }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => ({ minHeight: 52, flexDirection: "row", alignItems: "center", opacity: pressed ? 0.6 : 1 })}>
      <Text style={{ color: bad ? colors.bad : colors.text, fontSize: 15.5, fontWeight: "600", flex: 1 }}>{title}</Text>
      {bad ? null : <Icon name="right" size={18} color={colors.muted} />}
    </Pressable>
  );
}
