# NovaX app: store listing (28 Nov 2026)

App name: **NovaX: COD Courier Pakistan** (30 characters; Play limit 30, Apple 30)
Package / bundle id: `com.novaxlogistics.app` · version 1.0.0 (build 1)
Category: Play **Business** · App Store **Business** (secondary: Productivity)
Countries: **Pakistan only** at launch (Play: Production → Countries/regions → Pakistan; App Store: Pricing and Availability → Pakistan)
Price: free · No ads · No in-app purchases
Support: https://novaxlogistics.com/support · support@novaxlogistics.com · WhatsApp +92 312 3922558
Privacy policy: https://novaxlogistics.com/privacy · Terms: https://novaxlogistics.com/terms
Account deletion: https://novaxlogistics.com/delete-account (and in the app: Profile → Delete your NovaX account → Ask to delete my account)
Marketing URL: https://novaxlogistics.com

## Subtitle (Apple, 30 max)
COD delivery for online stores

## Short description (Play, 80 max)
Book COD parcels, print labels, track live and get paid. Built for Pakistani stores.

## Promotional text (Apple, 170 max)
Book a parcel in seconds, print the label from your phone and follow it to the door. COD lands in your NovaX wallet and pays out to your bank.

## Full description (Play 4000 max / Apple description)
NovaX is the courier for online stores in Pakistan. Book cash-on-delivery parcels, print labels, follow every delivery live and get your COD paid out, all from your phone.

FOR MERCHANTS
• Book a parcel in seconds: customer, city, COD amount and weight. The price shows before you book.
• Print or share the label (A4 or thermal), one parcel or a whole batch.
• Free pickup in Karachi, Lahore, Islamabad and Rawalpindi: ask for a pickup and a NovaX rider comes to your door.
• Follow every parcel live: picked up, in transit, out for delivery, delivered, refused or returned.
• Notifications when a parcel is picked up, delivered or refused, and when a payout is sent.
• COD wallet: the cash your customers pay comes into your NovaX wallet. Withdraw to your bank with flat fees, never a percentage.
• Connect your Shopify or WooCommerce store and book orders without typing them again.
• Reports, invoices and a full history of every rupee.
• Help in the app: open a ticket on any parcel, or message us on WhatsApp.

FOR CUSTOMERS
• Track any NovaX parcel with its tracking number. No account needed.

FOR NOVAX RIDERS
• Riders sign in with the login NovaX gives them to collect, deliver and record each parcel.

Rates are on novaxlogistics.com. A merchant account is free to open. Payouts go only to the bank account you add, and the account owner's CNIC is checked to keep your money safe.

## Keywords (Apple, 100 max, comma-separated, no spaces)
courier,cod,delivery,parcel,shipping,tracking,pakistan,karachi,lahore,ecommerce,shopify,label

## What's new (1.0.0)
First release of the NovaX app.

## Graphics
- App icon: `native/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png` (1024×1024, white background, no transparency). Play needs 512×512: `icon-512.png` in this folder.
- Feature graphic (Play, 1024×500): `feature-graphic.png`.
- Screenshots: `screenshots/` (Play phone, 1080×2340) and `screenshots-ios/` (6.9" iPhone, 1290×2796; Apple scales it for the smaller sizes).

## Age rating
- Play (IARC questionnaire): category **Utility, productivity, communication or other**. Violence, sex, language, drugs, gambling: none. Users interact with each other: **No** (support chat is with NovaX staff only). Shares location: **No** for users (riders' location is recorded with parcel actions for NovaX, not shown to other users). Digital purchases: **No**. Expected result: Everyone / 3+.
- Apple: every content item **None**; Unrestricted web access **No**; Gambling **No**; Made for kids **No** → **4+**.
- Target audience (Play): **18 and over** only. NovaX is a business service; the privacy policy says it does not knowingly collect data from anyone under 18.

## Data safety (Play) — paste these answers
Does the app collect or share user data? **Yes, collects.** Shared with third parties: **No** (Supabase, Google Firebase (Cloud Messaging, Crashlytics) and Cloudflare act as our service providers, which Play does not count as sharing).
Encrypted in transit: **Yes**. Users can ask for deletion: **Yes** (in the app, and https://novaxlogistics.com/delete-account).

| Data type (Play category) | Collected | Required or optional | Why |
|---|---|---|---|
| Name (Personal info) | Yes | Required | App functionality, account management |
| Email address (Personal info) | Yes | Required | Account management, app functionality (sign-in, notices) |
| User IDs (Personal info) | Yes | Required | Account management, app functionality (account id, merchant id, rider login) |
| Phone number (Personal info) | Yes | Required | App functionality (pickups, payouts) |
| Address (Personal info) | Yes | Required | App functionality (pickup address, customer delivery addresses) |
| Other info: CNIC number (Personal info) | Yes | Optional (needed only to take a payout) | Fraud prevention, security; account management |
| User payment info / Other financial info: bank account or IBAN, COD amounts (Financial info) | Yes | Optional (needed only to take a payout) | App functionality |
| Purchase history: bookings, invoices (Financial info) | Yes | Required | App functionality |
| Approximate location | Yes | Optional (riders only) | App functionality (where a parcel action happened) |
| Precise location | Yes | Optional (riders only) | App functionality (where a parcel action happened) |
| Photos | Yes | Optional | App functionality (CNIC, store logo, scanning a label) |
| Voice or sound recordings (Audio) | Yes | Optional | App functionality (rider's voice note on a refused parcel) |
| Other user-generated content (App activity): support tickets, NovaX AI chats and reported AI answers | Yes | Optional | Customer support, app functionality |
| App interactions (App activity) | Yes | Required | Analytics (screens opened, bookings finished), app health |
| Crash logs (App info and performance) | Yes | Required | App health (Firebase Crashlytics) |
| Diagnostics (App info and performance) | Yes | Required | App health (start-up timing, time until data is ready, script errors) |
| Device or other IDs: Firebase installation / Crashlytics installation IDs, notification token | Yes | Required | App health, app functionality (notifications) |

This covers what the web view and the SDKs inside the app send (Firebase Cloud Messaging, Crashlytics), not only our own forms.

Not collected: location of any kind from merchants or customers, contacts, calendar, health, files and docs, web browsing, messages (SMS/email), music, videos, installed apps.

## Apple App Privacy (nutrition label)
Data used to track you: **None**.
Data linked to you (all for **App Functionality**, plus the notes):
- Contact Info: Name, Email Address, Phone Number, Physical Address
- Financial Info: Other Financial Info (bank account for payouts, COD amounts)
- Location: Precise Location and Coarse Location (riders only)
- Sensitive Info: none (the CNIC is listed under Other Data)
- User Content: Photos or Videos, Audio Data (riders' voice notes), Customer Support, Other User Content (NovaX AI chats and reported answers)
- Purchases: Purchase History
- Identifiers: User ID, Device ID (notification token)
- Usage Data: Product Interaction (also **Analytics**)
- Diagnostics: Crash Data (Firebase Crashlytics), Other Diagnostic Data (start-up timing, script errors; also **Analytics**)
- Other Data: CNIC photos and number (also **Fraud Prevention / Security**)
This matches `native/ios/App/App/PrivacyInfo.xcprivacy`.
