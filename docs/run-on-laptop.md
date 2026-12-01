# Run EZ Pool on a laptop with the real controller

The web version of the app can talk to the controller (Arduino Uno + HM-10) over your laptop's Bluetooth, using
Chrome or Edge. Your laptop has to be within about 10 m of the controller, just like a phone.

## What you need

- A laptop with Bluetooth (any laptop from the last ten years).
- **Chrome or Edge.** Safari and Firefox can't use Bluetooth from a web page.
- **Node.js 22 or 24** (LTS) from https://nodejs.org. Check with `node -v`.
- **Git**, and access to https://github.com/itayelloul/EZPool.

## First time

1. Get the code:
   ```sh
   git clone https://github.com/itayelloul/EZPool.git
   cd EZPool
   npm install
   ```
2. Start the app in Bluetooth mode (works on macOS, Windows and Linux):
   ```sh
   npm run web:ble
   ```
   Wait until the terminal shows the web address (usually http://localhost:8081).
3. Open **http://localhost:8081** in Chrome or Edge. Use `localhost`, not the computer's IP address: browsers only allow
   Bluetooth on `localhost` or `https://` pages.
4. Make sure no phone is connected to the controller. The HM-10 accepts only one connection at a time, so close the
   EZ Pool app on any phone nearby.
5. On the Home screen, click **Connect**. Chrome opens a list of nearby devices. Pick the controller (usually named
   **HMSoft**, BT05 or DSD TECH) and click **Pair**.
   - **Mac:** the first time, macOS asks whether Chrome may use Bluetooth. Click Allow. If you missed it, turn Chrome
     on in System Settings → Privacy & Security → Bluetooth, then quit and reopen Chrome.
6. Home should show **Connected**, with a new reading about every 15 seconds.

## Every time after that

```sh
cd EZPool
git pull            # get the latest changes
npm install         # only needed if package.json changed
npm run web:ble
```

Open http://localhost:8081 and click **Connect**. Reloading the page also needs another click on Connect, because the
browser only opens the device list after a click. If the controller drops out of range, the page reconnects on its own.

## Good to know

- Everything the controller sends while your laptop is connected is saved in this browser. The phone app keeps its own
  separate history.
- Manual doses and calibration work the same as on the phone, and the controller checks every one.
- To see the demo with made-up data instead, run `npm run web`.
- To stop the app, press Ctrl+C in the terminal.

## If something goes wrong

| Problem | Fix |
|---|---|
| "This browser cannot use Bluetooth" | Use Chrome or Edge, at `http://localhost:8081`. |
| The device list is empty | Check that the controller is powered (the HM-10 light blinks), within about 10 m, and that no phone is connected to it. Turn your laptop's Bluetooth on. |
| "Bluetooth is off or this computer has none" | Turn Bluetooth on in your system settings. |
| Linux: Connect does nothing | Open `chrome://flags/#enable-experimental-web-platform-features`, enable it, and restart Chrome. |
| "Port 8081 is in use" | Run `npm run web:ble -- --port 8082` and open http://localhost:8082. |
| `npm install` fails | Check `node -v` shows 22 or 24, then delete the `node_modules` folder and try again. |
