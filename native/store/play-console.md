# Play Console: what to paste where (28 Nov 2026)

App: **NovaX: COD Courier Pakistan** · package `com.novaxlogistics.app` · version 1.0.0 (the code is the commit count, set by Gradle) · targets Android 16 / API 36.
Upload: `native/android/app/build/outputs/bundle/release/app-release.aab` (signed with the upload key in `~/.novax/novax-upload.jks`; keep that file and its password backed up. Lose it and you need Google support to reset the upload key).
Choose **Play App Signing** (Google holds the app signing key). After the first upload, copy the **App signing key SHA-1 and SHA-256** from Play Console → Setup → App signing into Firebase → Project settings → NovaX Android → Add fingerprint.
Listing text, data safety, age rating: `listing.md`. Screenshots: `screenshots/`. Feature graphic: `feature-graphic.png`. Icon: `icon-512.png`.

## Testing
Publishing from the DASTI TECH **organisation** account, so the personal-account 12-tester / 14-day gate does not apply. Run the internal track first and read one Pre-launch report.

## App access (reviewers need this)
Choose **All or some functionality is restricted** and paste:

> NovaX is a cash-on-delivery courier for online stores in Pakistan. The app opens on its front page.
> 1. **Track** (no account): enter tracking number **N7570007** and tap Track parcel. It shows the parcel's live status.
> 2. **Look around without an account**: tap **Ship**, then **See the portal first**. This is a demo merchant with sample parcels, wallet and reports. Saving is switched off in the demo.
> 3. **Merchant sign-in**: tap **Log in** with the review login below. It is a real test merchant kept apart from real customers. You can book a parcel (it is cancelled by our team, no rider is sent), print or share its label, see the wallet and reports, open a support ticket and request account deletion.
> 4. **Rider side without an account**: tap **Ride**, then **See the rider app first**. A demo rider in Lahore with sample pickups, deliveries and cash. Nothing is sent or saved. Real riders are NovaX staff and sign in with logins NovaX gives them.
> 5. **One parcel through all three sides** (sample data, labelled "Preview with sample data"): in the merchant demo open **N9000002** (Bilal Ahmed, Karachi → Lahore, out for delivery) and tap **Open tracking** for the customer's page. In the rider demo the same N9000002 is under **My parcels**. The customer page also opens directly: https://novaxlogistics.com/tracking.html?demo=1&awb=N9000002
>
> Merchant review login: appreview@novaxlogistics.com / (password from ~/.novax/review-login.env)

Login to paste (Aisha): the reviewer merchant "NovaX App Review" already exists (appreview@novaxlogistics.com, sample parcels N7570001-7, pickup city "App Review" so no rider is sent). Set its password with `zsh ~/.novax/set-review-password.sh`. Do not give it a bank account or CNIC.

## AI-generated content
NovaX AI answers questions on the site, the tracking page and in the merchant portal. Every answer has a **Report this answer** button; reports reach the NovaX office.

## Ads
No.

## Content rating
See `listing.md` → Age rating. Answer **Yes** to users interacting or exchanging content.

## Target audience
18 and over only.

## News / COVID / Government / Health
No / No / No / No.

## Financial features
Choose **Other** (the listing and screenshots say "Wallet" and "Withdraw", so "none" would look wrong). Explanation to paste:
> Courier COD settlement ledger. NovaX transfers cash it collected for the merchant to that merchant's own bank account. No consumer wallet, person-to-person transfers, loans, investment, crypto or stored-value payments.

## Data safety
Copy the table in `listing.md`. Account deletion URL: **https://novaxlogistics.com/delete-account**. Privacy policy: **https://novaxlogistics.com/privacy**.

## Sensitive permissions (App content)
- Location (`ACCESS_FINE_LOCATION` and `ACCESS_COARSE_LOCATION`, foreground only): **NovaX riders only**. Before anything reads it, the rider app shows its own explanation with **Continue / Not now**; the system permission box follows only after Continue. When a rider records a parcel action (picked up, delivered, refused) the app saves where it happened, so merchants can trust the record. No background location.
- Camera: scan tracking numbers; photograph the CNIC (required when a merchant opens an account).
- Microphone (`RECORD_AUDIO`): riders record a short voice note when a customer refuses a parcel or cannot be reached.
- Notifications (`POST_NOTIFICATIONS`): asked once after a merchant signs in, never at first launch.

## Crashes and freezes
Play Console → Quality → **Android vitals** shows crashes and ANRs for free once the app is live. The release gate is crash-free sessions ≥ 99.5%.

## Before you upload: decide these first (from the 28 Nov review)
- 64 Fingerprint / Face ID re-entry (needs a new native plugin, so it only ships in a store build)
- 59 Delivery alerts for customers (needs a new backend)
- 90 New wallet screen design
- 77 Map pin for the address
- 81, 89 Ship launcher / direct Wallet (mostly moot now)
- Rider push notifications (no backend yet)
- 45 Paste reads the clipboard only on tap (phones ask permission otherwise)

## Organization account: verify before publishing
Paying the USD 25 fee is not enough. Finish every verification Play Console asks for: D-U-N-S, legal name and address, website ownership, contact phone, contact and public email, and the authorised representative's ID. An organisation account does not need the 12 testers / 14 days closed test that new personal accounts need.
