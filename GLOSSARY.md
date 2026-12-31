# LucydDeck

The desktop app that configures a LucydDeck device and runs the host side of its buttons.

## Language

**Channel map**:
The one declaration in `shared/ipc.ts` of every request channel's wire name, request builder and response data type. Channel constants, request/response maps and renderer clients derive from it.
_Avoid_: Channel list, RPC table

**Use case**:
One operation behind a channel, owned by its service (page save in `StorageService`, icon import in `ImagePipelineService`, deck writes in `DeckService`). `register.ts` maps channels to use cases and adds only the result envelope.
_Avoid_: Handler, endpoint, command

**Deck**:
The physical 15-key device with its touchscreen.
_Avoid_: Board, pad, macro pad

**Profile**:
A named set of pages on the device. Exactly one profile is active at a time.
_Avoid_: Layout, preset

**Page**:
One screen of 15 keys inside a profile, identified by a number from 0 to 255.
_Avoid_: Screen, view, sheet

**Page label**:
The display label of a page in the app: its page name when one is set, otherwise the one-based label of its stable id, so the page with id 0 reads "Page 1".
_Avoid_: Page number, page id

**Page name**:
The optional top-level `name` on a page file, at most 40 Unicode codepoints, shown as the page label. It is a display name only: the numeric id stays the page identity, duplicate names are allowed, the firmware ignores the field, and unnamed pages fall back to `Page N`.
_Avoid_: Slug, filename, unique name

**Page duplicate**:
A library page copied byte for byte into the smallest free page id by `StorageService.duplicatePage`. The copy keeps keys, actions, icon references, the page name and unknown fields, is a normal page for sync and delete, and starts with an empty undo history.
_Avoid_: Clone, copy page

**Page artifact**:
A page's identity, canonical upload bytes and CRC-32, built once by `createPageArtifact` in `shared/artifact.ts`. The bytes are what the deck receives and include the optional page name when set; the CRC covers their zero-padded stream and is the hash the library lists.
_Avoid_: Page payload, serialized page, blob

**Page document**:
The open page's working copy, undo history, dirty/revision state, save state, external-change proposal and thumbnails, owned by `PageDocument` in `src/editor/pageDocument.ts`. One write loop saves it; one dirty rule (`revision` vs the saved baseline) drives autosave, flush, delete settle and the save indicator.
_Avoid_: Editor state, page buffer, store page

**Editor session**:
The active profile and page, library listings, selection, clipboard, loading/error state and toast policy, owned by the session store (`useProfileStore`). It exposes readonly projections and intents, never raw page buttons. Its active profile is the library selection, distinct from the deck active state.
_Avoid_: Profile store state, UI state

**Deck active state**:
The profile and page the deck is currently displaying, reported over the wire (`CMD_GET_ACTIVE_STATE` / `RESP_ACTIVE_STATE` / `EVT_ACTIVE_STATE`) and shown in Device → Info as "Showing on deck". Runtime-only: the firmware does not persist it across reboot or firmware update, and the host clears it while disconnected. A blank deck has no page (`page: null`, shown as "Blank").
_Avoid_: Active page, current profile (when the deck is meant), deck session

**Entity name**:
A name that creates a profile directory or an icon file: 1 to 64 bytes of ASCII letters, digits, space, `-` and `_`, with no leading or trailing space. A new name is sanitized to this grammar before it is stored or sent; a name already on the card is only checked for path safety.
_Avoid_: Filename, slug, safe name

**Key**:
One of the 15 cells on a page, holding an icon, a label, a background colour and one sequence.
_Avoid_: Button, slot, tile

**Sequence**:
The ordered list of action steps that runs when a key is pressed.
_Avoid_: Macro, click list

**Action step**:
One entry in a sequence, written as a firmware action string such as `HID_KEY:CTRL+C`.
_Avoid_: Action, command (when the meaning is the step)

**Reference**:
A key's use of an icon, or an action step that names another page or profile.
_Avoid_: Dependency, link, usage

**Tray**:
The desktop's status-area icon for the running app (the notification area on Windows, the status area/AppIndicator on Linux). It keeps LucydDeck reachable while its window is hidden.
_Avoid_: Dock, menu bar (macOS)

**Tray menu**:
The menu on the tray icon: Open LucydDeck, the deck connection line and Quit LucydDeck. It has no profiles or pages.
_Avoid_: Tray popup, status menu

**Background operation**:
Keeping the app, deck connection, plugins and any running sync or flash alive while the main window is hidden in the tray. Closing the window enters background operation; minimizing still goes to the taskbar; Quit ends it.
_Avoid_: Minimize to tray (for the close button), daemon, headless

**View**:
A screen of the desktop app: Deck, Device, Plugins or Settings.
_Avoid_: Page, tab, section

**Sync**:
Copying changed profiles, pages and icons from the app to the device, and, in a sync the user starts, removing deck files and profiles with no library copy.
_Avoid_: Upload, push, deploy

**In sync**:
A local page or icon whose CRC32 matches the copy on the device.
_Avoid_: Clean, up to date

**Missing icon**:
An icon a key references that is neither in the library nor on the deck.
_Avoid_: Broken icon, lost image

**Pending change**:
One upload-side operation the next sync performs: create or rename a profile, upload a page or icon, or switch the active profile. Removals are counted separately ("remove 2").
_Avoid_: Operation, task, diff entry

**Review**:
The Device section that lists the pending changes of the next sync and explains what it will do.
_Avoid_: Sync page, plan view

**Device-only file**:
A page or icon that exists on the device with no local copy.
_Avoid_: Orphan, stale file

**Device-only profile**:
A profile that exists on the deck with no library copy. A sync removes it, and everything in it, after the pages and icons it could hold are settled.
_Avoid_: Orphan profile, stale profile

**Profile rename**:
Sending a library profile's new name to the deck with `CMD_PROFILE_RENAME`, which keeps the profile and its pages. A sync detects it only when one deck profile and one library profile correspond page for page; otherwise it falls back to create plus remove.
_Avoid_: Move, recreate

**Delete**:
Removing a page, icon or profile, with its pages, from the library and from the deck in the same action. While the deck is disconnected, the library copy goes and the deck copy stays.
_Avoid_: Remove, discard

**Partial delete**:
A delete where one side changed and the other did not; the result says which copy remains.
_Avoid_: Half delete, failed delete

**Library**:
The local collection of profiles, pages and icons that the app edits.
_Avoid_: Local store, file store

**Deck copy**:
The firmware's file for a page or icon, or its profile directory, as opposed to the library copy.
_Avoid_: Device copy, remote copy

**Remove**:
Taking a device-only file, or a deck profile with no library copy, off the deck during a sync. The library is untouched.
_Avoid_: Delete, cleanup

**Device identity**:
The string a command or transfer carries to name its entity: `gaming/3` for a page, `github` for an icon, `Gaming` for a profile, and `old:new` for a rename. The firmware builds the path from it, and `shared/identity.ts` is the only place that builds a wire identity.
_Avoid_: Path, filename, target

**Target type**:
The one-byte kind at the start of a file transfer: `0x01` for a page, `0x02` for an icon.
_Avoid_: Path type, file type

**Plugin**:
A host-side command handler that runs on the PC when a key runs a `CMD:` step.
_Avoid_: Extension, add-on, integration

**Plugin manifest**:
The `plugin.json` at the root of a plugin folder. It gives the host API version, handle, name, version, entry file and config fields, and the host validates it at install.
_Avoid_: Descriptor, plugin file, metadata

**Plugin handle**:
The plugin id that appears as the first part of a plugin command, as in `CMD:obs:scene`.
_Avoid_: Namespace, prefix

**Installed plugin**:
A plugin the host has registered, whether or not it offers any commands.
_Avoid_: Loaded plugin, active plugin

**Plugin label**:
The manifest `name` shown in the action picker and the Plugins view. It does not come from a registration call.
_Avoid_: Title, display name

**Plugin command**:
One command a plugin registers, writable as a `CMD:` action step.
_Avoid_: Action, endpoint

**Plugin config**:
The values a user sets for the config fields a plugin declares, stored in `plugins/<handle>/config.json` and read through `getConfig()`.
_Avoid_: Settings, preferences, options

**Plugin status**:
Where a plugin's process is: stopped, starting, running or failed. A failed plugin stays installed and enabled.
_Avoid_: State (when the meaning is status), health

**Plugin log**:
The current app session's messages for one plugin, collected in the main process and shown in the Logs dialog in the Plugins view. Not written to per-plugin files; the persistent record is the app's `main.log`.
_Avoid_: Log file, history (for session logs)

**Plugin log entry**:
One single-line message in a plugin log: sequence number, timestamp, level, source (plugin, host, stdout or stderr) and masked, truncated text. The main process keeps the last 500 per plugin.
_Avoid_: Log line, log record (when naming the model)

**Plugin data folder**:
The `data/` folder the host creates inside a plugin folder for files the plugin keeps. Removing the plugin removes it too.
_Avoid_: Storage, workspace, cache

**Plugin state**:
A value a plugin publishes to describe what it is doing, such as muted or live. The app shows it. The deck does not.
_Avoid_: Status, flag

**Firmware release**:
One published firmware build, named by a version and described by the manifest the updater reads.

**Firmware manifest**:
The published description of a release: its version, board, image size and checksum. The updater reads it before downloading anything.
_Avoid_: Descriptor, metadata, release file

**Deck firmware version**:
The version a deck reports for the firmware it is running.
_Avoid_: Firmware build, device version

**Flash**:
To write a firmware image to a deck over its USB cable. The updater does everything over USB.
_Avoid_: Upload, push, burn, install

**Firmware update**:
Checking for a newer release, downloading it, and flashing it. The check is automatic; the flash happens only when the user asks.
_Avoid_: Upgrade, OTA

**Bootloader mode**:
The deck's built-in USB mode that accepts a firmware image while the app firmware is not running. A bad app flash cannot remove it.
_Also_: ROM loader
_Avoid_: Download mode, DFU, recovery mode, serial mode

**Bootloader port**:
The serial port the deck exposes while it is in bootloader mode. On Linux the app identifies it by the USB serial number and physical path recorded before the handoff. On Windows the COM port's serial is a PnP instance id, not the HID's USB serial, so the app ignores the HID serial and accepts the recorded `303A:1001` only on a port that appeared after the handoff; a pre-existing port is never selected by PID. The app keeps the matching port after a failed write so Retry writes again without another handoff.
_Avoid_: ROM port, loader port, retained ROM port

**Firmware session**:
The main-process owner of one firmware operation: `state`, `check`, `start`, `cancel` and `retry`. It owns `FirmwareState`, the deck lock, the operation's cancel scope and the four stages behind it (release, image, flash session, return).
_Avoid_: FirmwareService, firmware god object

**Flash session**:
The firmware stage that owns one handoff-to-write attempt and the retained bootloader port that Retry writes again without a second handoff.
_Avoid_: Flash runner, flasher (that is the esptool adapter)

**Bootloader handoff**:
The acknowledged restart from the running firmware into bootloader mode. The app sends `CMD_ENTER_BOOTLOADER`, the deck answers, then the HID interface disappears.
_Short form_: handoff (in code and stage names)
_Avoid_: reset, reboot

**App slot**:
The part of the deck's flash that holds the application firmware. A flash writes only this part, so the bootloader, partition table, NVS and SD card stay.
_Avoid_: App partition, app image area

**App image**:
The application firmware binary written to the app slot.
_Avoid_: App binary, firmware.bin
