# App Store screenshot and icon specs

The iOS target is iPhone only (`TARGETED_DEVICE_FAMILY = 1`), so iPad screenshots are not required.

## Required

| Asset | Spec | Status |
| --- | --- | --- |
| iPhone screenshot | One of 1179×2556 or 1206×2622, portrait. JPEG or PNG, no alpha. At least one, up to 10. | Capture on an 18+ path: Home, a lesson or quest, and optionally chat. Do not show Kids, Classroom, Premium checkout, or “earn Bitcoin” claims. |
| App icon | 1024×1024 PNG, no alpha, no rounded corners. | Draft: `docs/ios/icon-1024.png`, scaled from the live 512 PWA icon. Phil should approve or replace it. |

Apple’s current 6.9-inch / 6.5-inch requirement is satisfied by one of the two pixel sizes above. 1206×2622 is the Dynamic Island (medium) size on recent Pro phones. 1179×2556 is the 6.1-inch size.

## Capture notes

1. Use a signed-in 18+ demo account, or the guest Home if the listing is guest-first.
2. Hide the Safari URL bar; these must be in-app captures.
3. Do not include Kids, Classroom, Premium prices, or the Donate modal.
4. Timechain TV shots should not say “ad-free”.

Simulator capture from this prep: `docs/ios/screenshots/iphone-home.png` (1206×2622), taken from the iOS shell loading this branch on a local server. The Citadel Premium banner and Donate control are hidden in that capture. Replace it with a TestFlight capture before submit if Phil wants a signed-in lesson screen as well.
