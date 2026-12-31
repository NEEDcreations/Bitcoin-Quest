# Owner checklist after Apple Developer enrollment

603BTC LLC is still enrolling. There is no Team ID, certificate, or App Store Connect access yet. Do these steps in order after Apple approves the organization and you pay the $99 fee.

Nothing in this list should be committed if it is a secret.

## 1. Confirm the account

1. Sign in at [developer.apple.com/account](https://developer.apple.com/account) as 603BTC LLC.
2. Copy the **Team ID** (Membership details). You will paste it into `.well-known/apple-app-site-association` in place of `TEAM_ID`.
3. Use a work email on the LLC domain if Apple still asks for it.

## 2. Register the App ID

1. Certificates, IDs & Profiles → Identifiers → App IDs → App.
2. Bundle ID: `quest.bitcoineducation.app` (explicit). Description: Bitcoin Quest.
3. Enable:
   - Push Notifications
   - Sign in with Apple
   - Associated Domains
4. Save.

## 3. Sign in with Apple

1. On the App ID, enable Sign in with Apple and set the primary App ID.
2. Create a Services ID if you later want web Apple sign-in, for example `quest.bitcoineducation.app.signin`. For the iOS app, the native sheet uses the App ID.
3. Create a Sign in with Apple key, download the `.p8` once, and note the Key ID.
4. In Firebase Console → Authentication → Sign-in method → Apple:
   - Enable Apple.
   - Paste the Services ID, Team ID, Key ID, and `.p8` contents.
5. Do not put the `.p8` in this repository.

Until this step is done, the iOS Sign in with Apple button is visible and fails with a configuration message. Google, Facebook, and GitHub stay as they are.

## 4. APNs key for push

1. Certificates, IDs & Profiles → Keys → Apple Push Notifications service (APNs).
2. Download the `.p8` once. Note the Key ID.
3. Firebase Console → Project settings → Cloud Messaging → Apple app configuration → upload the APNs Authentication Key.
4. Add an iOS app in Firebase with bundle ID `quest.bitcoineducation.app`. Download `GoogleService-Info.plist`.
5. Store the plist contents as the GitHub secret `GOOGLE_SERVICE_INFO_PLIST`. Do not commit the real file.

The existing backend already sends FCM tokens from `push_tokens/{uid}/devices`. The iOS shell asks for notification permission only when the user turns notifications on. After the Firebase iOS app exists, add `@capacitor-firebase/messaging` so the device stores an FCM token rather than a raw APNs token. Until that plugin and plist are in the build, push permission can be granted but the existing FCM sender cannot deliver to that device.

## 5. App Store Connect record

1. [appstoreconnect.apple.com](https://appstoreconnect.apple.com) → My Apps → New App.
2. Platform: iOS. Name: Bitcoin Quest. Primary language: English (U.S.). Bundle ID: `quest.bitcoineducation.app`. SKU: `bitcoin-quest-ios`.
3. User access: Full Access for the Account Holder.
4. Create an App Store Connect API key (Users and Access → Integrations → App Store Connect API) with App Manager role. Download the `.p8` once.

## 6. Certificates and profile

1. Create an Apple Distribution certificate. Export the `.p12` with a password.
2. Create an App Store provisioning profile for `quest.bitcoineducation.app` that includes Push, Sign in with Apple, and Associated Domains.
3. Base64-encode the `.p12` and the `.mobileprovision` for GitHub secrets.

## 7. GitHub secrets

Repository → Settings → Secrets and variables → Actions:

| Secret | Value |
| --- | --- |
| `APPLE_TEAM_ID` | 10-character Team ID |
| `APPLE_CERTIFICATE_P12` | Base64 of the distribution `.p12` |
| `APPLE_CERTIFICATE_PASSWORD` | Password for that `.p12` |
| `APPLE_PROVISIONING_PROFILE` | Base64 of the App Store `.mobileprovision` |
| `APP_STORE_CONNECT_KEY_ID` | API key ID |
| `APP_STORE_CONNECT_ISSUER_ID` | Issuer ID |
| `APP_STORE_CONNECT_API_KEY` | Contents of the App Store Connect `.p8` |
| `GOOGLE_SERVICE_INFO_PLIST` | Contents of the Firebase iOS `GoogleService-Info.plist` |
| `KEYCHAIN_PASSWORD` | Optional random string for the CI keychain |

## 8. Universal links file

After you have the Team ID, replace both `TEAM_ID` placeholders in `.well-known/apple-app-site-association` and deploy that file with the website. Apple fetches `https://bitcoineducation.quest/.well-known/apple-app-site-association`. The seo-router Worker change in this branch must be deployed too, or the HTML 404 shell can wrap a miss.

Do not deploy a file that still says `TEAM_ID`.

## 9. First TestFlight build

1. Merge and deploy the website changes first, so the live origin serves `ios-mode.js`, Sign in with Apple, and the AASA file.
2. Run the **iOS build** workflow with **Upload to TestFlight** checked.
3. In App Store Connect, wait for processing, add internal testers, and install from TestFlight on an iPhone.
4. Fill the listing from `store-listing.md`. Use a demo account with 2FA off. Put the password only in App Review Information, never in the public listing.

## 10. Submit

Target window: about 10–11 January 2027, after enrollment. Choose manual release. Allow for one rejection.

## CI cost

This repository is public, so GitHub Actions macOS minutes are free. If the repo becomes private, `macos-26` is $0.062 per minute. Codemagic's free tier is 250 Mac minutes a month if you prefer that later.
