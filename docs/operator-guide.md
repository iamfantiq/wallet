# Operator guide

Button names are given as they appear on screen, Latvian first.

## Five-minute walkthrough

Use a test environment. A black bar at the top says "Testa vide". On your own computer the emails appear at `/dev/mail`.
To add the card to a real iPhone you need HTTPS and Apple's certificate, see [setup](setup.md#apple-wallet). Without
them, use the QR code on the card page.

**Member card**

1. Sign in as a manager at `/lv/admin/login`.
2. Open **Izsniegt** (Issue) and choose **Jaunu abonementu** (A new membership). Select **Jauns klients** (New customer)
   and enter a test name and an email address you can open.
3. Choose Base M, type a test sale number, then **Pārbaudīt** (Review) and **Izsniegt** (Issue).
4. On the phone, open the link in the email and sign in with the code. The card shows **8 / 8**. Tap
   **Pievienot Apple Wallet**, or **Rādīt QR kodu** (Show QR code).
5. On another phone, open **Skenēt** (Scan), turn on the camera and scan the card. Nothing is deducted yet.
6. Choose **Apmeklējums bez rezervācijas** (Visit without a booking). Compare the name with the person, press
   **Vārds un persona pie letes sakrīt** (The name matches), then **Apstiprināt apmeklējumu · 8 → 7**.
7. The card page now shows **7 / 8**. A card in Wallet updates by itself when Apple push is on.

**€50 gift**

1. Open **Izsniegt** and choose **Dāvanu karti** (A gift card), €50, **Bez maksas** (Free of charge), reason "Test". Use
   an email address you can open.
2. Open the gift email on the phone, sign in and press **Pieņemt dāvanu** (Accept gift). The card shows **€50**.
3. Scan it. Choose **Pirkums pie letes** (Purchase at the desk), describe the purchase and enter 22.
4. On the phone, press **Saņemt kodu** (Get a code) on the card page. Type that code into the scanner.
5. Confirm **50 € → 28 €**. The card page shows **€28**.
6. Open **Kartes** (Cards) and the gift. The history shows the payment. Open **Atcelt darbību** (Reverse) under it, give a reason
   and confirm. The card returns to **€50** and the history keeps both entries.

## At the desk

- Scanning never deducts. Only the orange button does.
- **Membership:** compare the full name on the screen with the person.
- **Gift:** if the booking is not the owner's own, ask for the code from their card page, or email them one.
- **No camera or no phone:** find the card by number, name or email. A code from the owner is then always needed. Never
  accept a screenshot or a spoken card number alone.
- **"Nav zināms, vai darījums izdevās" (we do not know if it went through):** press **Pārbaudīt un pabeigt** (Check and
  finish). It cannot deduct twice. Do not start again from the beginning.
- **Offline:** nothing can be deducted. Write the visit down and enter it later.
- **Group training, XL court with a Pro card, partly paid booking:** nothing is deducted. Ask a manager.

## Managers

| Task                               | Where                                                                                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Lost card or phone                 | Card, **Aizstāt QR kodu** (Replace QR code). The old code stops at once everywhere. Then lift the owner's suspension                  |
| Gift email went to a wrong address | Card, **Nosūtīt e-pastu vēlreiz** (Send again) with the corrected address. The old link stops working                                 |
| Wrong deduction                    | Card, **Atcelt darbību** under the entry. Corrections always add a new entry                                                          |
| Renewal                            | Card, **Pagarināt** (Renew). Number and Wallet card stay the same                                                                     |
| Refund or dispute                  | Handled in Stripe. An unused gift is cancelled after a full refund. Any other case is suspended and listed in **Pārskats** (Overview) |

Correcting balances, bulk gifts, lifting refund holds and exports each need a separate permission.

## Emergency

| Situation                      | Action                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Something is deducting wrongly | Set `CARDS_REDEMPTION_PAUSED=true` and restart. All deductions stop. Customers still see their cards   |
| One suspicious card            | Card, **Apturēt** (Suspend)                                                                            |
| Stop selling gifts             | Set `FEATURE_GIFT_SALES=false` and restart. Gifts already sold keep working                            |
| A staff account may be misused | `npm run staff -- disable --email <email>`. It takes effect on the next click                          |
| Signing key leaked             | Revoke the certificate in Apple's portal, follow [certificate rotation](setup.md#certificate-rotation) |
