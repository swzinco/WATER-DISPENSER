# Water Dispenser — Android App

Expo (React Native, TypeScript) app for v1. It is set up the same way as the Ri-Gas phone app. A customer picks 250, 500 or 1000 ml, pays with UPI in Razorpay checkout, and follows the order until the machine has dispensed it. There is no login: the phone keeps its recent order ids.

```
app/
  _layout.tsx        stack navigation, theme
  index.tsx          Home: machine status + 3 volumes + Buy
  order/[id].tsx     Order status: polls every 2 s until done / refunded
  orders.tsx         Recent orders on this phone
src/
  api.ts             cloud server client (/api/machine, /api/orders)
  pay.ts             create order -> Razorpay checkout -> confirm with the server
  orderText.ts       what the customer is told for each status
  history.ts         recent order ids (expo-secure-store)
  usePolling.ts, theme.tsx, components/ui.tsx
plugins/withNetworkSecurity.js   release builds: HTTPS only (except localhost)
```

## How paying works

While real payments are on hold, the server runs with `PAYMENT_MODE=mock`. Buy then opens the app's own **test payment screen** ("Test mode: payments are simulated") instead of Razorpay checkout. It lists UPI apps (Google Pay, PhonePe, Paytm, Other UPI app). Choosing one opens a **simulated UPI app** (`app/upi/[id].tsx`, labelled e.g. "PhonePe (simulated)", no real logos): confirm "Pay ₹5 to Water Dispenser" → **Enter UPI PIN** (test PIN: any 4 or 6 digits; `0000` = wrong PIN) → Processing → Payment successful with a test UPI ref → the order screen (Paid → Dispensing → Done). The PIN never leaves the screen: it is not sent or stored. "Simulate failed payment" shows a failure and stays on the screen; Cancel goes back with the order unpaid. To test the machine's QR flow instead, see the cloud README (`/sim/machine`).

With real payments (`PAYMENT_MODE=razorpay`):

1. **Buy** calls `POST /api/orders`. The server creates a Razorpay order and returns its id and key.
2. The app opens Razorpay checkout, where the customer picks GPay, PhonePe, Paytm or another UPI app.
3. Razorpay tells the **server** about the payment (webhook). The app never marks an order as paid itself.
4. The app opens the order screen and polls `GET /api/orders/:id` every 2 s, showing Paid → Dispensing → Done (or Refunded).

If checkout returns an error, the app asks the server for the order's status before saying the payment failed. A payment can succeed even when the phone lost its connection during checkout.

## Run it

Razorpay checkout is native code, so the app does **not** run in Expo Go. Use a development build.

**Windows path length:** keep the project at a short path. The native C++ build step fails when paths get long. The project lives at `D:\WaterDispenser`; avoid deep folders like `Documents\...\...`. A `subst` drive letter does not help, because Node resolves it back to the long path.

1. Start the cloud server on this PC (see [../../cloud/README.md](../../cloud/README.md)).
2. Connect a phone with USB debugging on, then forward the server port to it:
   ```
   adb reverse tcp:3000 tcp:3000
   ```
3. Build, install and start:
   ```
   npm install
   npm run android
   ```

Server: `extra.apiBaseUrl` in `app.json` (default: the demo server on the dev droplet, `http://168.144.178.223:3000`). For a server on this PC start Metro with `EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:3000 npx expo start` and run `adb reverse tcp:3000 tcp:3000`. Release builds only allow HTTPS, except hosts in `WATER_EXTRA_CLEARTEXT_HOSTS` (test builds only).

The machine id is `extra.deviceId` in `app.json` (`WD001`).

Test payments: with Razorpay **test** keys on the server, checkout shows test mode. Use Razorpay's test UPI ID `success@razorpay` to simulate a successful payment, or `failure@razorpay` for a failed one.

## Checks

```
npm run typecheck
npx expo install --check     # versions match Expo SDK 54
```

**Standalone demo APK** (works without the PC; a development build shows "Unable to load script" without Metro):

```
WATER_EXTRA_CLEARTEXT_HOSTS=168.144.178.223 npx expo prebuild --platform android --no-install
cd android && WATER_EXTRA_CLEARTEXT_HOSTS=168.144.178.223 ./gradlew.bat assembleRelease
```

The APK is `android/app/build/outputs/apk/release/app-release.apk` (copy kept in `dist/`, git-ignored). It is signed with the debug key and allows plain HTTP only to the demo server's IP: a test build, not for the Play Store. Install with `adb install -r <apk>` or copy it to the phone.

**App still shows old code after an edit?** Metro can miss file changes and keep serving a cached bundle. Stop it and start again with `npx expo start --clear`, then reload the app. Do not start Metro with `CI=1`: that turns file watching off. If the USB cable drops, `adb reverse` is lost and the app shows "No connection": run `adb reverse tcp:3000 tcp:3000` and `adb reverse tcp:8081 tcp:8081` again.
