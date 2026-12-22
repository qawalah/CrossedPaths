import React from "react";
import { Pressable, Text, View } from "react-native";
import { colors, dateSpan, sourceName } from "../theme";
import Button from "./Button";
import { Loading } from "./ui";

/** Which of my timelines to use. With one there's nothing to choose, so it's only named;
 *  with none this is the way to add one instead of a dead end. */
export default function TimelineChoice({ uploads, loaded, value, onChange, navigation }) {
  if (!uploads.length) {
    if (loaded === false) return <Loading style={{ marginTop: 24 }} />;
    return (
      <View style={{ marginTop: 20 }}>
        <Text style={{ color: colors.text, fontSize: 15, lineHeight: 21, marginBottom: 12 }}>
          First add your timeline: the location history your phone or fitness app already keeps.
        </Text>
        <Button title="Add my timeline" onPress={() => navigation.navigate("Import")} />
      </View>
    );
  }
  if (uploads.length === 1) {
    return <Text style={{ color: colors.muted, fontSize: 13.5, marginTop: 16 }}>Using your timeline, {dateSpan(uploads[0])}</Text>;
  }
  return (
    <View style={{ marginTop: 18 }}>
      <Text style={{ color: colors.muted, fontSize: 13, marginBottom: 6 }}>Which of your timelines?</Text>
      <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
        {uploads.map((u) => {
          const on = u.id === value;
          return (
            <Pressable
              key={u.id}
              onPress={() => onChange(u.id)}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={`${dateSpan(u)}, ${sourceName(u)}`}
              style={{
                minHeight: 48,
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
                paddingVertical: 9,
                paddingHorizontal: 14,
                borderRadius: 12,
                borderWidth: 1.5,
                borderColor: on ? colors.accent : colors.line,
                backgroundColor: colors.panel2,
              }}
            >
              <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: on ? colors.accent : colors.muted, alignItems: "center", justifyContent: "center" }}>
                {on ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent }} /> : null}
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.text, fontWeight: "700", fontSize: 14 }}>{dateSpan(u)}</Text>
                <Text style={{ color: colors.muted, fontSize: 12.5, marginTop: 1 }}>{sourceName(u)}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
