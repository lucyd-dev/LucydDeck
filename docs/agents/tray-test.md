# Tray and background test loop

Use this for the tray, close-to-background, autostart and single-instance behaviour (ADR-0019). Default runs with an isolated data dir never touch the user's real library, autostart entry or login item. Real OS autostart/login-item changes need the explicit `LUCYD_AUTOSTART_ALLOW_DEV=1` opt-in plus an isolated config dir on Linux and cleanup on Windows. The deck is not required; the background services can be checked without it.

The regular deck/UI loop is in [hardware-test.md](hardware-test.md); the Windows hardware notes are in [windows-test.md](windows-test.md).

## 1. Isolated data and isolated autostart

Never point the test run at the real data folder or the real XDG autostart folder. Create a throwaway data copy and a throwaway config home:

```bash
MAIN="/path/to/LucydDeck"
APP="${APP:-$MAIN}"
ELECTRON="$MAIN/node_modules/electron/dist/electron"
[ -x "$ELECTRON" ] || ELECTRON="$APP/node_modules/electron/dist/electron"

D=/tmp/opencode/deck-test
X=/tmp/opencode/deck-test-xdg
rm -rf "$D" "$X"
mkdir -p "$D" "$X"
cp -a "$HOME/.config/LucydDeck/profiles" "$D/profiles"
cp -a "$HOME/.config/LucydDeck/icons" "$D/icons"
[ -f "$HOME/.config/LucydDeck/settings.json" ] && cp "$HOME/.config/LucydDeck/settings.json" "$D/settings.json"
```

The test config home is `$X`; keep `XDG_CONFIG_HOME="$X"` on every launch below. The app's own data goes to `$D` through `LUCYD_DECK_DATA_DIR`. Check `settings.json` at `$D/settings.json` for `launchAtLogin` and `trayHintSeen`; when an opt-in autostart run writes the file, it is `$X/autostart/lucyddeck.desktop`, never `$HOME/.config/autostart`.

Autostart guard (ADR-0019): unpackaged runs and any run with `LUCYD_DECK_DATA_DIR` set skip Linux `.desktop` and Windows login-item writes unless `LUCYD_AUTOSTART_ALLOW_DEV=1` is set. Keep the opt-in out of normal launches and use it only for the explicit autostart checks below, always with `XDG_CONFIG_HOME="$X"` on Linux and with cleanup on Windows.

The single-instance lock belongs to Electron's userData folder, not `LUCYD_DECK_DATA_DIR`. Before a second-instance check, stop any other running Electron app, or launch with a dedicated user-data folder (below). Do not leave a real app instance running from another checkout.

## 2. Start and check Settings → General

```bash
cd "$APP"
XDG_CONFIG_HOME="$X" LUCYD_DECK_DATA_DIR="$D" \
  "$ELECTRON" --no-sandbox --user-data-dir="$D/user-data" \
  --remote-debugging-port=9224 .
```

Default state: **Start when I sign in** is on. With the guard active this default launch writes no OS autostart file; verify `$X/autostart/lucyddeck.desktop` and `$HOME/.config/autostart/lucyddeck.desktop` are both absent. Open Settings → General over CDP:

```bash
export CDP_ENDPOINT=http://127.0.0.1:9224
node "$MAIN/scripts/cdp.mjs" '
location.hash = "#/settings?section=general";
await new Promise(r => setTimeout(r, 300));
return document.body.innerText;
'
```

Expected: General is a section before Appearance, with **Start when I sign in** (on, hint "Opens in the tray.") and a line saying closing the window keeps LucydDeck running in the tray. There is no close-to-tray toggle. Toggling **Start when I sign in** off and on persists `launchAtLogin` in `$D/settings.json`; without the opt-in it still leaves the OS autostart entries untouched. The running window and taskbar entry show the app icon (`public/icon.png` on Linux, `public/icon.ico` on Windows in development), not Electron's default icon.

To verify actual Linux autostart registration, stop the app and relaunch with the explicit opt-in and the isolated config home:

```bash
cd "$APP"
LUCYD_AUTOSTART_ALLOW_DEV=1 XDG_CONFIG_HOME="$X" LUCYD_DECK_DATA_DIR="$D" \
  "$ELECTRON" --no-sandbox --user-data-dir="$D/user-data" \
  --remote-debugging-port=9224 .
```

With the opt-in, **Start when I sign in** on has written `$X/autostart/lucyddeck.desktop` with `Exec=... --hidden` and `Type=Application`/`Name=LucydDeck`/`Terminal=false`/`X-GNOME-Autostart-enabled=true`. Toggle it off and on over the UI (or with `settings:set`) and check that the `.desktop` file disappears/appears only under `$X/autostart`. A failed toggle must show a toast and leave the switch and stored value in their previous state.

On a desktop with no tray (WSLg may be one), General instead says the tray is not available and closing quits, and Start when I sign in still exists.

## 3. Close, background and reopen

With the app running and (optionally) a plugin installed, close the real window with the X button, Alt+F4, `wmctrl -c LucydDeck`, or a WM_DELETE_WINDOW client message. That triggers the BrowserWindow close event and the hide to tray.

```bash
# example if wmctrl is installed
DISPLAY=:0 wmctrl -c LucydDeck
```

In Electron 44, a renderer `window.close()` over CDP can tear down the renderer without firing the BrowserWindow close event; the process stays alive (the tray-active `window-all-closed` rule) and a second launch recreates the window. Use `window.close()` only as that extra renderer-loss/Open check, not as the close-to-tray check.

Check the Electron process is still alive and `$D/logs/main.log` has no quit sequence. In a tray-capable desktop the tray icon appears, the first hide posts one OS notification ("LucydDeck is still running" / "Open it from the tray.") and writes `"trayHintSeen": true` to `$D/settings.json`; a second close shows no notification. The tray menu has **Open LucydDeck**, the deck status line (connected/not connected), a separator and **Quit LucydDeck**; the tooltip is `LucydDeck — Deck connected` or `LucydDeck — Deck not connected` and updates when `usb:connect`/`usb:disconnect` changes the status. Clicking the icon (where the desktop delivers click events) or **Open LucydDeck** restores/focuses the same window.

Second instance while hidden:

```bash
cd "$APP"
XDG_CONFIG_HOME="$X" LUCYD_DECK_DATA_DIR="$D" \
  "$ELECTRON" --no-sandbox --user-data-dir="$D/user-data" .
```

The second process exits and the first window appears/focuses; no duplicate plugin processes or HID handles appear. The command may print a GPU/DBus warning; `main.log` must show only one `[usb]`/plugin start.

`--hidden` start:

```bash
cd "$APP"
XDG_CONFIG_HOME="$X" LUCYD_DECK_DATA_DIR="$D" \
  "$ELECTRON" --no-sandbox --user-data-dir="$D/user-data" . --hidden
```

With a tray available the window stays hidden (process alive, no visible window, no 5-second fallback show). Without a tray the window opens normally.

## 4. Quit paths and QuitGuard

Use tray **Quit LucydDeck** (or the app menu Quit). The process ends, the editor flushes, plugins stop and the HID handle closes; `will-quit` removes the tray icon so no ghost icon remains. There is no double flush or double cleanup in `$D/logs/main.log`.

For the flash guard, use the local fake-flash setup in [docs/wsl-usb.md](../wsl-usb.md) if a deck is available: hide the window during a flash (no dialog, flash continues), then choose Quit; the dialog appears and brings the hidden window forward. **Keep flashing** leaves the app and flash running; **Quit anyway** ends the process as before.

## 5. No-tray fallback

On WSLg or a headless X session where Electron cannot create a tray (or where no StatusNotifier/AppIndicator host exists), `trayAvailable` is false: window close quits through the normal flush/cleanup path, Settings → General shows the no-tray hint, and `--hidden` shows the window. There is no supported way to force this in a packaged app; if the desktop creates a tray object without showing it, record that as a desktop limitation and rely on the second-instance `Open` path. Unit/fake tests cover the controller fallback and close decision (`TrayController.test.ts`, `QuitCoordinator.test.ts`, `trayPresentation.test.ts`).

Partial Linux/WSLg pass (already verified in this wave, commit `e223e1e`, with isolated `$D` and `$X`): Settings → General showed the tray-available copy with **Start when I sign in** on; toggling wrote/removed only `$X/autostart/lucyddeck.desktop`; a blocked config dir left the switch and stored value unchanged and showed the error toast; closing via the WM kept the process alive, persisted `trayHintSeen` once, a second launch restored/focused the existing window, and quit logged `[app] quit`. WSLg did not prove a visible tray icon, tray menu/click or notification rendering; those and the full Windows pass remain pending manual checks.

## 6. Cleanup

Stop Electron before removing the test files (never leave the app running with the test user-data folder):

```bash
rm -rf "$D" "$X"
```

`$X/autostart/lucyddeck.desktop` disappears with `$X`; verify `~/.config/autostart/lucyddeck.desktop` was never created by the pass, and on Windows check that no LucydDeck login item remains from a test. Remove any test plugin/profile additions only from `$D`.

## Windows notes

Use a throwaway `%TEMP%\lucyddeck-test` data folder and `--user-data-dir`, and run the same close/Open/status/Quit/notification/second-instance/`--hidden` checks. Because `LUCYD_DECK_DATA_DIR` is set, the autostart guard skips Windows login-item writes by default, so the normal pass does not touch the real Startup/Task Manager entry. For a controlled login-item check only, set `set "LUCYD_AUTOSTART_ALLOW_DEV=1"` for that run: Windows login items are the `app.setLoginItemSettings` entry (Startup/Task Manager); enabling/disabling **Start when I sign in** must add/remove it with `--hidden`, and the setting must persist in `settings.json`. Remove the test entry and unset the opt-in afterwards. A packaged build (`npm run dist:win`) must include `resources/tray.png`, `resources/icon.ico` and `resources/icon.png` from `extraResources`, and the packaged window/taskbar must show the app icon.
