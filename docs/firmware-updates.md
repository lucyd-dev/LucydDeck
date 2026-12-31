# Updating the deck firmware

The desktop app owns stable firmware updates over USB. This page collects the update flow, the release rules and the developer escape hatches.

## Check and update

The app checks the latest stable firmware release when it starts and whenever you choose **Check for updates** in **Device → Firmware**. When a newer release exists for your deck, the Device item shows a dot. The section shows the deck's firmware version, the latest release, the release date and a link to the release notes.

**Update** downloads the image, checks its size and SHA-256 against the published manifest, writes only the app slot over USB, and waits for the deck to return on the new version. Nothing writes the bootloader, partition table, NVS or SD card.

Profiles, pages and icons stay on the deck. The active profile and page are runtime-only and are not stored: after a flash or reboot the deck opens the `default` profile (or the first profile if there is none) and its lowest page. In the firmware this is `ConfigManager::begin()` calling `ensureProfileSelected()`, which picks `default` or the first profile, and `loadProfile()`, which starts at the first (lowest) page id.

## Failures and retry

A failed write keeps the deck's bootloader port and offers **Retry**, which writes again without a second handoff. Every failure names a next step, and the underlying tool output stays in the app log. A retry is not offered after the deck has been written and only the return is missing; that state asks for an unplug and replug instead.

On Linux, a USB permission failure names the udev rule to install (`contrib/udev/99-lucyddeck.rules`). Setup, usbipd binding and the local-flash acceptance pass are in [Building, flashing and testing from WSL](wsl-usb.md).

## Releases and refusals

Only stable releases newer than the deck's firmware version are offered. The launch check is quiet if the release server or the network is unavailable; a manual check reports the failure.

A deck whose firmware version cannot be read, a release with no entry for the deck's board, and every older release are refused rather than flashed.

## First install and developers

The first release with in-app updates has to be flashed once with PlatformIO; decks older than `CMD_ENTER_BOOTLOADER` (`0x05`) need that bootstrap flash, and the app says so. From that release onward the app owns updates. The firmware wiki covers the [release process](https://github.com/lucyd-dev/LucydDeck-firmware/wiki/Releasing) and the [manifest reference](https://github.com/lucyd-dev/LucydDeck-firmware/wiki/Firmware-Manifest).

Developers can still flash a local `.bin` from **Settings → Advanced**. The local path checks only the size bound (`8064 KiB`) and writes at `0x10000`; it does not check a manifest. The release updater owns the manifest's address, layout and checksum checks. The update path can be tested against a fake release without publishing one; both are described in [docs/wsl-usb.md](wsl-usb.md). The wire contract for the bootloader handoff and app-slot write is in [docs/protocol.md](protocol.md).
