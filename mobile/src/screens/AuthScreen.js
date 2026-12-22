import React, { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Button from "../components/Button";
import { Field, Notice, Segmented, TextButton } from "../components/ui";
import { getServerState, hostOf, probeServer, serverFrom, setServerAddresses, withScheme } from "../api";
import { useAuth } from "../auth";
import { registerForPushNotifications } from "../notifications";
import { colors, keepLabel } from "../theme";
import { useServerState } from "../useServer";

// Signed out. The app needs a server before it can do anything, so that comes first; then
// create an account or sign in.
export default function AuthScreen({ navigation, invite, onInvite }) {
  const insets = useSafeAreaInsets();
  const server = useServerState();
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, paddingTop: insets.top + 36, paddingBottom: insets.bottom + 40 }}>
        <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 28, fontWeight: "800", lineHeight: 34 }}>
          Did our paths ever cross?
        </Text>
        <Text style={{ color: colors.muted, fontSize: 15, marginTop: 8, marginBottom: 24, lineHeight: 22 }}>
          See when and where you and a friend were in the same place. You both have to agree.
        </Text>
        {server.home ? <SignIn navigation={navigation} server={server} invite={invite} /> : <PickServer invite={invite} onInvite={onInvite} />}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function PickServer({ invite, onInvite }) {
  const { refreshConfig } = useAuth();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [typing, setTyping] = useState(false); // turned down the invite's server
  const invited = invite && invite.server && !typing ? invite.server : null;

  async function join(address) {
    const base = withScheme(address);
    if (!base) return setError("Enter the address of your CrossPaths server.");
    setBusy(true);
    setError(null);
    const r = await probeServer(base, 6000);
    if (!r.cfg) {
      setBusy(false);
      return setError(`Can't reach ${hostOf(base)}. Check the address and your connection. (${r.error})`);
    }
    await setServerAddresses({ home: base, alt: getServerState().alt, auto: getServerState().auto });
    refreshConfig().catch(() => {});
  }

  function submit() {
    // A pasted invite link names the server too.
    const fromLink = serverFrom(text);
    if (fromLink) onInvite(text);
    join(fromLink || text);
  }

  if (invited) {
    return (
      <View>
        <Text style={{ color: colors.text, fontSize: 20, fontWeight: "800" }}>Join {hostOf(invited)}?</Text>
        <Text style={{ color: colors.muted, fontSize: 14.5, marginTop: 6, marginBottom: 18, lineHeight: 21 }}>
          Your invite is from this CrossPaths server. Your account and timeline will be kept there, so only join if you trust the person who sent it.
        </Text>
        {error ? <Notice kind="bad" style={{ marginBottom: 14 }}>{error}</Notice> : null}
        <Button title="Join" onPress={() => join(invited)} loading={busy} />
        <TextButton title="Use a different server" onPress={() => setTyping(true)} disabled={busy} style={{ marginTop: 6 }} />
      </View>
    );
  }
  return (
    <View>
      <Field
        label="Your CrossPaths server"
        hint="The address from whoever runs it, or paste an invite link."
        error={error}
        value={text}
        onChangeText={(t) => {
          setText(t);
          setError(null);
        }}
        placeholder="crosspaths.example.com"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="go"
        onSubmitEditing={submit}
      />
      <Button title="Continue" onPress={submit} loading={busy} style={{ marginTop: 18 }} />
    </View>
  );
}

function SignIn({ navigation, server, invite }) {
  const { login, register, cfg, seen } = useAuth();
  const [mode, setMode] = useState(seen ? "login" : "register");
  const [handle, setHandle] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const passwordRef = useRef(null);
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);
  const closed = cfg.registration_open === false;
  const isReg = mode === "register" && !closed;
  // Only asked for when needed: the server says so, or says so after trying.
  const askCode = isReg && (cfg.invite_required || /invite/i.test(error || "") || !!code);

  async function submit() {
    if (!handle.trim() || !password) return setError("Enter a username and a password.");
    if (isReg && password.length < 10) return setError("Use at least 10 characters for your password.");
    setBusy(true);
    setError(null);
    try {
      if (isReg) await register(handle.trim(), password, code.trim());
      else await login(handle.trim(), password);
      registerForPushNotifications().catch(() => {});
    } catch (e) {
      if (mounted.current) setError(e.message);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <View>
      {invite ? <Notice style={{ marginBottom: 16 }}>{isReg ? "Create an account" : "Sign in"} to open your invite.</Notice> : null}
      {closed ? (
        <Text style={{ color: colors.muted, marginBottom: 6 }}>This server isn't taking new accounts.</Text>
      ) : (
        <Segmented
          label="Create an account or sign in"
          options={[
            ["register", "Create account"],
            ["login", "Sign in"],
          ]}
          value={mode}
          onChange={(m) => {
            setMode(m);
            setError(null);
          }}
        />
      )}
      <Field
        label="Username"
        style={{ marginTop: 18 }}
        value={handle}
        onChangeText={setHandle}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete={isReg ? "username-new" : "username"}
        textContentType="username"
        placeholder="e.g. sara.k"
        returnKeyType="next"
        blurOnSubmit={false}
        onSubmitEditing={() => passwordRef.current && passwordRef.current.focus()}
      />
      <Field
        ref={passwordRef}
        label={isReg ? "Password (at least 10 characters)" : "Password"}
        style={{ marginTop: 14 }}
        secret
        value={password}
        onChangeText={setPassword}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete={isReg ? "password-new" : "password"}
        textContentType={isReg ? "newPassword" : "password"}
        returnKeyType={askCode ? "next" : "go"}
        onSubmitEditing={askCode ? undefined : submit}
      />
      {askCode ? (
        <Field label="Invite code" hint="Ask whoever runs the server for it." style={{ marginTop: 14 }} value={code} onChangeText={setCode} autoCapitalize="none" autoCorrect={false} returnKeyType="go" onSubmitEditing={submit} />
      ) : null}
      {error ? <Notice kind="bad" style={{ marginTop: 16 }}>{error}</Notice> : null}
      <Button title={isReg ? "Create account" : "Sign in"} onPress={submit} loading={busy} style={{ marginTop: 20 }} />
      {isReg ? (
        <Text style={{ color: colors.muted, fontSize: 13, marginTop: 16, lineHeight: 19 }}>
          Your timeline is stored encrypted, used only for checks you agree to, and deleted {keepLabel(cfg.upload_ttl_hours || 24)} after you add it unless you choose to keep it longer.
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", marginTop: 14 }}>
        <Text style={{ color: colors.muted, fontSize: 13.5, flexShrink: 1 }} numberOfLines={1}>
          Server: {hostOf(server.active || server.home)}
        </Text>
        <TextButton title="Change" accessibilityLabel="Change server" onPress={() => navigation.navigate("Server")} />
      </View>
    </View>
  );
}
