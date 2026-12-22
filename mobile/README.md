# CrossPaths Android app

Expo SDK 51 / React Native 0.74 client for the CrossPaths server: same account, API and privacy
rules as the web app. The `android/` project is prebuilt and committed. `ios/` exists but has
never been built. How releases work is in the repository's `CLAUDE.md`.

## What's here

```
App.js                  entry point: providers (theme, toast, auth, safe area, gestures)
app.json                Expo config; version + versionCode (keep in step with android/app/build.gradle)
src/
  api.js                API client; main + backup server address, token in SecureStore
  auth.js               AuthContext: register / sign in / sign out, server config
  useAppData.js         polls GET /api/sync (or the three older endpoints on servers before 0.13)
  people.js             connections + checks -> "waiting for your answer" and one status per person
  theme.js              colours (one mutable object) + formatting helpers
  importSources.js      how to export from each app; keep in step with SOURCES in the web client
  navigation/
    RootNavigator.js    signed-out / signed-in stacks, invite links
    MainTabs.js         bottom tabs: People, My timeline, Settings
  screens/
    AuthScreen          server address first, then create account / sign in
    PeopleScreen        home: get started, questions for you, one card per person
    NewCheckModal       ask someone (by username, or a person you're connected with)
    ReviewCheckModal    answer someone who asked you
    AddNearbyScreen     meet in person: show a code, scan, or shake
    ResultsScreen       summary, then map + list with a replay of your own path
    TimelineScreen      your timelines and how to add one (ImportModal, PhotoScanModal)
    MyTimelineScreen    one timeline on the map, day by day
    SettingsScreen      how long to keep timelines, appearance, server, sign out
    ServerScreen        main and backup server address
  components/
    ui.js               shared pieces: TextButton, IconButton, Segmented, Chip, Field, ModalHeader, Notice
    Icon.js             the line-icon set (no emoji or text glyphs as icons)
```

## Run it

The maps (MapLibre) are native code, so Expo Go isn't enough: use a development build.

```bash
npm ci
npx expo run:android         # needs JDK 17-21 and Android SDK 34
npx expo export --platform android --output-dir /tmp/cp-export   # checks the JS bundle only
```

## Good to know

- **Server address.** `expo.extra.apiUrl` in `app.json` is a placeholder. While it's an
  `example.com` address the app counts it as not set and asks for one on first launch. An invite
  link that names its server (`https://host/pair/CODE`, or `crosspaths://pair/CODE?server=...`)
  fills it in after asking. Once a server is set, links never change it.
- **Colours.** `colors` changes in place when the theme changes, so read it while rendering and
  never inside `StyleSheet.create`.
- There are no automated tests for the app; the server has its own.
