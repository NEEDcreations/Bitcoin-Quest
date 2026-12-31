# Bitcoin Quest iOS App Store prep

Prep only. Do not merge to `gh-pages` or deploy until Phil says so. The native project lives in `ios-app/`. The website stays the source of truth: the iOS shell loads `https://bitcoineducation.quest/?client=ios-app`.

Android TWA mode (`twa-mode.js`) and Play drafts (`docs/play-1126/`) are unchanged in behavior. iOS mode is `ios-mode.js`.

## What is in this folder

| File | Purpose |
| --- | --- |
| `owner-checklist.md` | Steps only Phil can do after Apple Developer enrollment for 603BTC LLC. |
| `store-listing.md` | App Store Connect listing, privacy label, age rating, review notes. |
| `screenshots.md` | Screenshot and icon specs. |
| `icon-1024.png` | 1024×1024 App Store icon draft, scaled from the live PWA icon. |
| `screenshots/` | Simulator captures when a local build can run. |

## Build locally

This cloud Mac has Xcode 27. The owner's Intel Mac should not be the upload machine. Use the GitHub Actions workflow `.github/workflows/ios-build.yml` on `macos-26` (Xcode 26.6, iOS 26 SDK).

```bash
cd ios-app
npm ci
npx cap sync ios
pod install --project-directory=ios/App
xcodebuild -workspace ios/App/App.xcworkspace -scheme App -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

The shell loads the live site. Until this branch is deployed, the live site will not hide Premium or show Sign in with Apple. For a local preview, temporarily set `server.url` in `ios-app/capacitor.config.json` to a machine serving this repo, then `npx cap sync ios`.

## Guideline choices in v1

- Premium checkout, Citadel-style Get Premium buttons, the Donate modal, and Kids / Classroom are hidden in the iOS client only.
- Existing web-paid Premium perks still work for a signed-in account. In-app purchase is not in v1.
- Sats stay 18+ promotional rewards. The monthly raffle card links Official Rules and says Apple is not a sponsor.
- Sign in with Apple is wired through Firebase Auth and needs the Apple service ID and key after enrollment.
- Push permission is requested from Settings / the existing opt-in, not at launch. APNs is wired in the native shell. FCM delivery still needs the Firebase iOS app, `GoogleService-Info.plist`, and `@capacitor-firebase/messaging` after enrollment, because the current sender uses FCM tokens.
