import { NavigationContainer, createNavigationContainerRef } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, View } from "react-native";
import { useAuth } from "../auth";
import { serverFrom } from "../api";
import { useAppData } from "../useAppData";
import { registerForPushNotifications } from "../notifications";
import AuthScreen from "../screens/AuthScreen";
import ServerScreen from "../screens/ServerScreen";
import NewCheckModal from "../screens/NewCheckModal";
import ReviewCheckModal from "../screens/ReviewCheckModal";
import ResultsScreen from "../screens/ResultsScreen";
import MyTimelineScreen from "../screens/MyTimelineScreen";
import ImportModal from "../screens/ImportModal";
import PhotoScanModal from "../screens/PhotoScanModal";
import AddNearbyScreen, { codeFrom } from "../screens/AddNearbyScreen";
import MainTabs from "./MainTabs";
import { colors } from "../theme";
import { useTheme } from "../themeContext";

const Stack = createNativeStackNavigator();

// Invite links: crosspaths://pair/CODE opens "Meet in person" with that code ready to confirm.
// initialRouteName keeps the main tabs underneath, so Close/back work when a link starts the app.
const linking = {
  prefixes: ["crosspaths://"],
  config: { initialRouteName: "Main", screens: { AddNearby: "pair/:code" } },
};
const navRef = createNavigationContainerRef();

export default function RootNavigator() {
  const { user, ready, cfg } = useAuth();
  const appData = useAppData(!!user);
  const data = { ...appData, cfg };
  // A theme change remounts the navigator (every screen reads the new colours) but keeps where you are.
  const { themeKey } = useTheme();
  const navState = useRef(undefined);
  const navTheme = {
    dark: colors.isDark,
    colors: { primary: colors.accent, background: colors.bg, card: colors.panel, text: colors.text, border: colors.line, notification: colors.bad },
  };

  useEffect(() => {
    if (user) registerForPushNotifications().catch(() => {});
  }, [user]);

  // An invite opened while signed out: {code, server}. The sign-in screen uses the server when none is
  // set yet, and the code opens once signed in (the navigator only reads the launch link while it's
  // set up for a signed-in user). It's kept until you connect or have a timeline to check with.
  const [invite, setInvite] = useState(null);
  const takeInvite = useCallback((url) => {
    const code = url && /pair\//.test(url) ? codeFrom(url) : null;
    if (code) setInvite({ code, server: serverFrom(url) });
    return !!code;
  }, []);
  useEffect(() => {
    if (!ready || user) return;
    Linking.getInitialURL().then(takeInvite).catch(() => {});
    const sub = Linking.addEventListener("url", ({ url }) => takeInvite(url));
    return () => sub.remove();
  }, [ready, user, takeInvite]);
  const signedIn = !!user;
  const hasTimeline = appData.uploads.length > 0;
  useEffect(() => {
    if (!signedIn || !invite || !appData.loaded) return;
    const t = setTimeout(() => {
      if (!navRef.isReady()) return;
      const here = navRef.getRootState().routes.some((r) => r.name === "AddNearby");
      if (!here) navRef.navigate("AddNearby", { code: invite.code, server: invite.server });
      if (hasTimeline) setInvite(null);
    }, 400);
    return () => clearTimeout(t);
  }, [signedIn, invite, appData.loaded, hasTimeline]);

  if (!ready) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }

  return (
    <NavigationContainer
      key={themeKey}
      ref={navRef}
      theme={navTheme}
      linking={user ? linking : undefined}
      initialState={navState.current}
      onStateChange={(s) => {
        navState.current = s;
      }}
    >
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {!user ? (
          <>
            <Stack.Screen name="Auth">{(props) => <AuthScreen {...props} invite={invite} onInvite={takeInvite} />}</Stack.Screen>
            <Stack.Screen name="Server" component={ServerScreen} options={{ presentation: "modal" }} />
          </>
        ) : (
          <>
            <Stack.Screen name="Main">{() => <MainTabs data={data} />}</Stack.Screen>
            <Stack.Screen name="NewCheck" options={{ presentation: "modal" }}>
              {(props) => <NewCheckModal {...props} data={data} />}
            </Stack.Screen>
            <Stack.Screen name="ReviewCheck" options={{ presentation: "modal" }}>
              {(props) => <ReviewCheckModal {...props} data={data} />}
            </Stack.Screen>
            <Stack.Screen name="Results" options={{ animation: "fade" }}>
              {(props) => <ResultsScreen {...props} connections={data.connections} />}
            </Stack.Screen>
            <Stack.Screen name="MyTimeline" component={MyTimelineScreen} options={{ animation: "fade" }} />
            <Stack.Screen name="Server" component={ServerScreen} options={{ presentation: "modal" }} />
            <Stack.Screen name="AddNearby" options={{ presentation: "modal" }}>
              {(props) => <AddNearbyScreen {...props} uploads={data.uploads} loaded={data.loaded} onDone={data.refresh} onPaired={() => setInvite(null)} />}
            </Stack.Screen>
            <Stack.Screen name="Import" options={{ presentation: "modal" }}>
              {(props) => <ImportModal {...props} cfg={data.cfg} onDone={data.refresh} />}
            </Stack.Screen>
            <Stack.Screen name="PhotoScan" options={{ presentation: "modal" }}>
              {(props) => <PhotoScanModal {...props} cfg={data.cfg} onDone={data.refresh} />}
            </Stack.Screen>
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}
