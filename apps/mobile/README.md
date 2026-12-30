# Ledgerly mobile

Shared Expo / React Native client with React Native Paper Material 3, wallpaper-derived Android colors, and a common Material Community Icons renderer. The original SwiftUI client is in `apps/ios`.

## Layout

The tab order follows the iOS app: **Insights → Accounts → Add → Activity → Settings**. The old Overview route redirects to Insights. Material navigation, typography, dialogs and colors remain native to the Paper theme.

Insights has grouped Summary, Spending by category (with a month menu), and Investments sections. Each currency is totaled separately, including synced holdings at their stored prices. Money in is green and money out is red, independent of the wallpaper accent. The eye action masks amounts across Insights, Accounts and Activity and remembers the setting locally.

The middle Add tab records transactions, opens New account, or opens New recurring payment. Recording a transaction updates the selected account's balance and queues both changes in one SQLite transaction; it does not initiate a payment. Account and recurring forms include a currency field. Local sync remains optional.

## Checks and builds

From this directory:

```sh
bun run typecheck
bun test src
bun run export
```

Native Android release builds use `android/gradlew assembleRelease` with the Android SDK and Java 17 configured. Create a private signing key once, back it up, and never commit it:

```sh
keytool -genkeypair -v -keystore ~/ledgerly-release.jks -alias ledgerly -keyalg RSA -keysize 4096 -validity 10000
```

Then add `LEDGERLY_STORE_FILE` (absolute path), `LEDGERLY_STORE_PASSWORD`, `LEDGERLY_KEY_ALIAS`, and `LEDGERLY_KEY_PASSWORD` to `~/.gradle/gradle.properties`. Without them the release APK is left unsigned and cannot be installed.

Releases up to v0.2.1 were signed with the public debug key. Android will not update them to a build signed with the new key: sync first, uninstall, then install the new one.

This layout update does not complete the full SwiftUI feature migration. The native iOS app still has additional stock-history, screenshot-import, subscription-detail, backup and privacy features. The shared app's Investments section currently summarizes synced holdings; it does not offer the native iOS stock detail or screenshot-import flow.
