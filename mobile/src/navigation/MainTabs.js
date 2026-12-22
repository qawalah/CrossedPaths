import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import React from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Icon from "../components/Icon";
import { needsAnswer } from "../people";
import PeopleScreen from "../screens/PeopleScreen";
import SettingsScreen from "../screens/SettingsScreen";
import TimelineScreen from "../screens/TimelineScreen";
import { colors } from "../theme";

const Tab = createBottomTabNavigator();

const TABS = { People: ["people", "People"], Timeline: ["route", "My timeline"], Settings: ["settings", "Settings"] };

export default function MainTabs({ data }) {
  const insets = useSafeAreaInsets();
  const waiting = needsAnswer(data.connections, data.checks).length;
  return (
    <Tab.Navigator
      screenOptions={({ route }) => {
        const [icon, title] = TABS[route.name];
        const badge = route.name === "People" && waiting ? waiting : undefined;
        return {
          headerShown: false,
          title,
          tabBarActiveTintColor: colors.accent,
          tabBarInactiveTintColor: colors.muted,
          tabBarStyle: { backgroundColor: colors.panel, borderTopColor: colors.line, height: 58 + insets.bottom, paddingTop: 4, paddingBottom: insets.bottom + 6 },
          tabBarLabelStyle: { fontSize: 12, fontWeight: "600" },
          tabBarIcon: ({ color }) => <Icon name={icon} size={23} color={color} />,
          tabBarBadge: badge,
          tabBarBadgeStyle: { backgroundColor: colors.accent, color: colors.onAccent },
          tabBarAccessibilityLabel: badge ? `${title}, ${badge} waiting for your answer` : title,
        };
      }}
    >
      <Tab.Screen name="People">{(props) => <PeopleScreen {...props} data={data} />}</Tab.Screen>
      <Tab.Screen name="Timeline">{(props) => <TimelineScreen {...props} data={data} />}</Tab.Screen>
      <Tab.Screen name="Settings" component={SettingsScreen} />
    </Tab.Navigator>
  );
}
