# Changelog

## [0.5.0](https://github.com/lucyd-dev/LucydDeck/compare/lucyddeck-v0.4.0...lucyddeck-v0.5.0) (2027-01-01)


### Features

* **desktop:** add tray, background operation and autostart ([#72](https://github.com/lucyd-dev/LucydDeck/issues/72)) ([cc5a24e](https://github.com/lucyd-dev/LucydDeck/commit/cc5a24ee173a0c34a4ae43504d3753f7e23c09f0))
* **scripts:** add reliable deck flash helper ([#76](https://github.com/lucyd-dev/LucydDeck/issues/76)) ([6dd5f94](https://github.com/lucyd-dev/LucydDeck/commit/6dd5f940bf7e369da65d37f353d6b07e6e6ae70c))


### Bug Fixes

* **flash:** stop blocking on serial writes and retry connect ([#75](https://github.com/lucyd-dev/LucydDeck/issues/75)) ([bae0d0c](https://github.com/lucyd-dev/LucydDeck/commit/bae0d0ce4bd927b886fa9de7a21e8a9ca31a29f7))
* **sidebar:** keep page names readable in page cards ([#74](https://github.com/lucyd-dev/LucydDeck/issues/74)) ([19f6d4d](https://github.com/lucyd-dev/LucydDeck/commit/19f6d4d0e8d1f664204427d6b61383f3fa75c482))

## [0.4.0](https://github.com/lucyd-dev/LucydDeck/compare/lucyddeck-v0.3.0...lucyddeck-v0.4.0) (2026-12-31)


### Features

* **device:** show the deck's active profile and page ([#71](https://github.com/lucyd-dev/LucydDeck/issues/71)) ([4b6206d](https://github.com/lucyd-dev/LucydDeck/commit/4b6206d25fc2c7146f0cb0381547b13272026e2b))
* **editor:** add page names, duplication and shortcut polish ([#68](https://github.com/lucyd-dev/LucydDeck/issues/68)) ([b8086bb](https://github.com/lucyd-dev/LucydDeck/commit/b8086bbc007c2a49f94e33f714a510a4dca5c656))
* **plugins:** show per-plugin session logs in the app ([#70](https://github.com/lucyd-dev/LucydDeck/issues/70)) ([f5f9c82](https://github.com/lucyd-dev/LucydDeck/commit/f5f9c82c571d0aa5aafc38fee70143cd52c993d4))

## [0.3.0](https://github.com/lucyd-dev/LucydDeck/compare/lucyddeck-v0.2.0...lucyddeck-v0.3.0) (2026-12-30)


### Features

* **deck:** one deck snapshot owns what the app knows about the deck ([#32](https://github.com/lucyd-dev/LucydDeck/issues/32)) ([#54](https://github.com/lucyd-dev/LucydDeck/issues/54)) ([4b9d5a4](https://github.com/lucyd-dev/LucydDeck/commit/4b9d5a4a9d4db0837e6f0876f79820fa4fa00575))
* **ui:** complete UX foundation across navigation, device and editor ([#57](https://github.com/lucyd-dev/LucydDeck/issues/57)) ([b0618b8](https://github.com/lucyd-dev/LucydDeck/commit/b0618b8e25606cff31c1195876b001013f5b162c))


### Bug Fixes

* **ci:** upload release assets per platform ([#53](https://github.com/lucyd-dev/LucydDeck/issues/53)) ([96e577f](https://github.com/lucyd-dev/LucydDeck/commit/96e577fe3f23685ad3d8176843db4b9cb59deb4a))
* **firmware:** harden local flash port, return wait and quit with deck ([#65](https://github.com/lucyd-dev/LucydDeck/issues/65)) ([1bf0f50](https://github.com/lucyd-dev/LucydDeck/commit/1bf0f503484ead383e0c189e96edeefc97951317))

## [0.2.0](https://github.com/lucyd-dev/LucydDeck/compare/lucyddeck-v0.1.0...lucyddeck-v0.2.0) (2026-12-29)


### Features

* **artifact:** make the page artifact the only page upload path ([#46](https://github.com/lucyd-dev/LucydDeck/issues/46)) ([#51](https://github.com/lucyd-dev/LucydDeck/issues/51)) ([d53ea41](https://github.com/lucyd-dev/LucydDeck/commit/d53ea41ccbbd5325bfa13c018aa89c4b0ce749ef))
* **delete:** one owner for two-sided deletes and the deck write lock ([#43](https://github.com/lucyd-dev/LucydDeck/issues/43)) ([b491057](https://github.com/lucyd-dev/LucydDeck/commit/b491057af1c04b6bdd38a0db12692b588ea01871))
* **device:** show LucydDeck for the generic Windows HID product ([#27](https://github.com/lucyd-dev/LucydDeck/issues/27)) ([da7f5b8](https://github.com/lucyd-dev/LucydDeck/commit/da7f5b8cbd4275bf5952aa1eb09478d70dc3571d)), closes [#26](https://github.com/lucyd-dev/LucydDeck/issues/26)
* **firmware:** update the deck from the app ([#25](https://github.com/lucyd-dev/LucydDeck/issues/25)) ([d9bfb3e](https://github.com/lucyd-dev/LucydDeck/commit/d9bfb3efe0af8546d152497245d4ded75dc7e02a))
* foundation storage shell and modern toolchain ([#2](https://github.com/lucyd-dev/LucydDeck/issues/2)) ([22fd192](https://github.com/lucyd-dev/LucydDeck/commit/22fd192466e192f8cb5dc2d963cc7335f8ee1c25))
* **plugins:** add the plugin runtime and finish the Plugins view ([7906dc3](https://github.com/lucyd-dev/LucydDeck/commit/7906dc3a273ccf603104fc52477de46dc8ae9c75)), closes [#18](https://github.com/lucyd-dev/LucydDeck/issues/18)
* **storage:** adopt the firmware entity-name grammar for profiles and icons ([32dac53](https://github.com/lucyd-dev/LucydDeck/commit/32dac53fe8da0ab754ac167603926d00ca5603ad)), closes [#16](https://github.com/lucyd-dev/LucydDeck/issues/16)
* **sync:** remove device files, pages and profiles that have no local counterpart ([17ccb2e](https://github.com/lucyd-dev/LucydDeck/commit/17ccb2e97f49acb24f3fb07f8079159012545afd)), closes [#7](https://github.com/lucyd-dev/LucydDeck/issues/7)
* **ui:** finish the Device view, board and inspector ([b33abca](https://github.com/lucyd-dev/LucydDeck/commit/b33abcad987c5893cc1b7e154b0f475fbc265679))
* usb hid protocol engine, file transfer, and image pipeline ([#3](https://github.com/lucyd-dev/LucydDeck/issues/3)) ([46a5d66](https://github.com/lucyd-dev/LucydDeck/commit/46a5d66d324dd24937597e1410932b56acf28c0f))


### Bug Fixes

* **profiles:** keep page state and the profile menu in step with the active profile ([d3db24c](https://github.com/lucyd-dev/LucydDeck/commit/d3db24c78e77d1ee02f0c264d07fe2e7418673a2)), closes [#17](https://github.com/lucyd-dev/LucydDeck/issues/17)
* **release:** fix release changelog path and align docs with current app ([#52](https://github.com/lucyd-dev/LucydDeck/issues/52)) ([e8598dd](https://github.com/lucyd-dev/LucydDeck/commit/e8598ddcfafd127ca868d2c9770f05c8643b2508))

## v0.1.0

Uploaded current working prototype.
