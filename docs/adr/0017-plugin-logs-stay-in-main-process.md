# Plugin logs stay in the main process

Plugin diagnostics used to exist only in `logs/main.log`: `context.log()` lines, host lifecycle failures, command-router drops and the plugin process's inherited stdout/stderr. The renderer kept only the last error string per plugin, so there was no history, level/source filtering, or output from a crash stack trace. Reading `main.log` was out-of-app work and did not cover stdout/stderr at all.

`PluginService` is now the one log sink for each plugin. `PluginHost` emits `log` events (level, source, message) instead of writing electron-log directly; it decodes child stdout/stderr with a per-stream UTF-8 `StringDecoder` and forwards raw text chunks plus `stream-end` to the sink. `CommandRouter` receives a `logLine` port wired to `PluginService.recordLog(...)` in `main.ts`, keeping its electron-log fallback only for unit tests. The sink masks current non-empty `secret` config values before anything else, splits message text into lines, truncates each masked line at 2000 characters with `… (truncated)`, appends the line to a per-plugin ring buffer of 500 entries, writes `[plugin:<handle>]` to electron-log and emits the existing `plugin:event` log payload with `seq` and `timestamp`. For stdout/stderr stream chunks the sink owns the line buffer: it emits complete lines at secret-safe boundaries, caps an overlong line at a secret-safe point at most the line limit plus the longest secret plus one character, discards the rest of that physical line and flushes a trailing partial line on `stream-end`.

`PluginLogBuffer` is pure and owns the bounded ring, monotonic per-handle `seq`, `dropped` counter, line splitting, truncation and exact-substring secret masking. It has an injectable clock and no Electron or file-log imports. `PluginService.logs(handle)` returns a copy of the snapshot for the current session; it validates/discover-installs the handle like `getConfig` and does not require the plugin to be running. Removal clears the buffer and counters; replacing a handle or stopping/failing a plugin keeps the history. A new `plugins:logs` channel-map entry and one `register.ts` mapping expose the snapshot. Live updates reuse the existing `plugin:event` channel, extended in place with `seq`, `timestamp` and `source`; `preload.ts`, `window.lucyd` and the event bridging are unchanged.

The renderer store merges live entries and loaded snapshots by `seq`, deduplicated and capped at 500, and the Logs dialog in the Plugins view offers search, minimum level, Follow and Copy. Load failures stay inline in the dialog, not in the global error banner.

## Considered options

- Parse `logs/main.log` from disk for the viewer. Rejected: rotation, truncation, privacy/redaction, removal and cross-platform path handling would all become viewer concerns, and stdout/stderr and host lines were not in the file.
- Per-plugin log files. Rejected: removal would have to delete them, rotation and cleanup would be duplicated, and the app already has one persistent `logs/main.log` with 1 MiB rotation to `main.old.log`. Session-only memory matches the viewer's purpose: diagnose the running app; the persistent record stays in `main.log`.
- A new event channel for log lines. Rejected: `plugin:event` already carries log lines to the renderer; extending its log variant in place keeps the preload and typed event map unchanged.
- Masking in each producer (host, router, runtime). Rejected: policy split across producers misses stdout/stderr and would need each producer to read config secrets. One sink in `PluginService` masks every line with that plugin's current secret values.

## Consequences

- Viewer history is current-session only; restarting the app starts empty. Settings still opens the logs folder for older history.
- `logs/main.log` keeps its `[plugin:<handle>]` prefix and 1 MiB rotation, and receives the same masked and truncated lines as the viewer.
- Secret masking is exact-match only. A plugin that transforms or reconstructs a secret can still leak it through logs; the docs tell authors never to log secrets. Config values and the `init` message are never logged; host lines contain no config values.
- Removal clears the in-memory buffer but leaves past lines in `main.log` until rotation (existing app-log behaviour).
- stdout/stderr capture pipes each utility process; `PluginService` owns line buffering, emits only at secret-safe boundaries, caps an endlessly unterminated line at a secret-safe point no larger than the line limit plus the longest secret plus one character, discards the rest of that physical line and still receives the truncation suffix, keeping the buffer bounded without cutting a secret.
