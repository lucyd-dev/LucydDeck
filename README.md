# LucydDeck

[![CI](https://github.com/lucyd-dev/LucydDeck/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/lucyd-dev/LucydDeck/actions/workflows/ci.yml)

A low-cost DIY alternative to commercial stream decks powered by the ESP32-S3.

> [!IMPORTANT]
> **Work in Progress:** This project is currently in early development and is intended as a hobby project. Features, APIs, and documentation are subject to change as the v1.0.0 release approaches.

![Image of the LucydDeck Device](docs/images/image.jpg)

**Why, u may ask?**

Years ago, I wanted a macro pad like Elgato Stream Deck or Loupedeck but couldn't afford it. However, since I had discovered my fascination for microcontrollers such as the esp32 at the time, I came up with the idea of simply building one myself. This isn't the first prototype, but thanks to the Waveshare board, I can finally get around to realizing my idea and share it here for people who might also be interested in something like this.

## 🚀 Getting Started

To get your LucydDeck up and running, you need the supported hardware and a local development environment to flash the firmware and run the desktop application. After the first flash of a firmware release with in-app updates, the app updates stable firmware itself; building from source remains the development path.

### Supported Hardware

- [Waveshare ESP32-S3-Touch-LCD-4.3](https://www.waveshare.com/wiki/ESP32-S3-Touch-LCD-4.3)

### Installation & Build

#### 1. Desktop App (Vue + Electron)

The app allows you to configure your deck and manage plugins.

1. **Clone the repository to your local machine:**

    ```bash
    git clone https://github.com/lucyd-dev/LucydDeck.git
    cd LucydDeck
    ```

2. **Install Dependencies:**

    ```bash
    npm install
    ```

3. **Run in Development:**

    ```bash
    npm run dev
    ```

4. **Build Executable:**

    ```bash
    # Build for all platforms
    npm run dist

    # Build for specific platform
    npm run dist:win
    npm run dist:linux
    ```

#### 2. Firmware (ESP32-S3)

See the [Firmware Repository](https://github.com/lucyd-dev/LucydDeck-firmware) for more information on how to build, upload and monitor the firmware/device.

### Updating the deck firmware

The app checks the latest stable firmware release when it starts and whenever you choose **Check for updates** in **Device → Firmware**. When a newer release exists for your deck, the Device item shows a dot. The section shows the deck's firmware version, the latest release, the release date and a link to the release notes.

**Update** downloads the image, checks its size and SHA-256 against the published manifest, writes only the app slot over USB, and waits for the deck to return on the new version. Profiles, pages, icons and the active page stay on the deck.

A failed write keeps the deck's bootloader port and offers **Retry**, which writes again without a second handoff. Every failure names a next step, and the underlying tool output stays in the app log. On Linux, a USB permission failure names the udev rule to install.

Only stable releases newer than the deck's firmware version are offered. The launch check is quiet if the release server or the network is unavailable; a manual check reports the failure. A deck whose firmware version cannot be read, a release with no entry for the deck's board, and every older release are refused rather than flashed.

The first release with in-app updates has to be flashed once with PlatformIO; the firmware wiki covers the [release process](https://github.com/lucyd-dev/LucydDeck-firmware/wiki/Releasing) and the [manifest reference](https://github.com/lucyd-dev/LucydDeck-firmware/wiki/Firmware-Manifest). From that release onward the app owns updates. Developers can still flash a local `.bin` from **Settings → Advanced**, and can test the update path against a fake release; see [docs/wsl-usb.md](docs/wsl-usb.md).

## ✨ Features

### Desktop App (Vue + Electron)

- **Key editor:** Edit each key's label, background colour and icon, and reorder its action steps by dragging. Undo and redo cover page edits.
- **Page Management:** Organize keys across multiple pages in each profile.
- **Plugins:** Install, configure and test host-side plugins in the Plugins view. Start with [Build your first plugin](docs/plugin-development.md); the full reference is [docs/plugin-api.md](docs/plugin-api.md).
- **Device Management:** Compare profiles, pages and icons with the deck, review and sync pending changes, and delete local and deck copies together. Firmware versions and in-app updates from the latest stable release live in Device → Firmware; a local firmware image for development lives in Settings → Advanced.

### Firmware & Hardware

- **Core:** Built on the ESP32-S3 with PSRAM for smooth UI performance.
- **Storage:** SD card support for storing icons, layouts, and configurations.
- **Connectivity:** USB HID communication. WiFi is not implemented yet; see [Future Ideas](#future-ideas).
- **Input:** Supports standard keyboard macros, media keys, mouse functions, and complex command sequences. Custom commands available with plugins.

## 📦Dependencies

LucydDeck is built upon these incredible open-source libraries and frameworks:

### Desktop App

- [Electron](https://www.electronjs.org/) - Cross-platform desktop framework.
- [Vue.js](https://vuejs.org/) - Progressive JavaScript framework for the UI.
- [Vite](https://vitejs.dev/) - Next-generation frontend tooling for fast builds.
- [node-hid](https://github.com/node-hid/node-hid) - USB HID communication with the deck.
- [serialport](https://serialport.io/) - Serial access to the ESP32 bootloader during firmware updates.
- [sharp](https://sharp.pixelplumbing.com/) - Icon image processing.
- [esptool-js](https://github.com/espressif/esptool-js) - ESP32 firmware flashing.

### Firmware

- [ESP32_Display_Panel](https://github.com/esp-arduino-libs/ESP32_Display_Panel) - Display driver implementation.
- [LVGL](https://github.com/lvgl/lvgl) - Light and Versatile Graphics Library.
- [ArduinoJson](https://github.com/bblanchon/ArduinoJson) - JSON serialization/deserialization.
- [CRC32](https://github.com/bakercp/CRC32) - Hardware-side Cyclic Redundancy Check.

## 🚀Future Ideas

These are ideas, not implemented features:

- write plugins for basic apps like spotify, discord, obs etc.
- communication over WiFi
- custom PCB with tactical switches and rotary encoders
- rewrite for better performance, maybe in espressif/esp-idf

## 🔗 Quick Links

[Desktop App Repository](https://github.com/lucyd-dev/LucydDeck)

[Firmware Repository](https://github.com/lucyd-dev/LucydDeck-firmware)

## 🤝 Contributing

Contributions are highly welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md)
for commit conventions and development setup, then open a Pull Request.

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

**`Made with 💜 by Lucyd | 2026`**
