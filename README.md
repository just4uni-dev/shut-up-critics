# No Critics

Ignore your least favorite chatters during dedicated movie time. Add people to your movie-only list once; filtering turns on and off automatically from DGG's embed state without touching your permanent `/ignore` list.

## Install

1. Install a userscript manager such as [Tampermonkey](https://www.tampermonkey.net/) (or [Violentmonkey](https://violentmonkey.github.io/)).
   - *Chrome / Edge / Brave:* make sure **Allow User Scripts** (or Developer Mode, depending on browser version) is enabled in your extension settings for Tampermonkey.
2. Click the direct install link:
   **[Install No Critics (`no-critics.user.js`)](https://raw.githubusercontent.com/AuspiciousAspirant/no_movie_critics/main/no-critics.user.js)**
3. Click **Install** when Tampermonkey prompts you, then reload DGG chat.

Once installed via the link above, Tampermonkey automatically checks for updates from GitHub whenever `@version` changes.

<details>
<summary>Manual install (copy-paste)</summary>

1. Create a new script in Tampermonkey and replace its template with [`no-critics.user.js`](no-critics.user.js).
2. Save, enable it, and reload DGG chat.

</details>

## Features & Usage

- **Quick toggle on user cards:** Click a chatter's username in chat, then click **🎬** in their user card to add or remove them from your movie-only list.
- **Toolbar panel:** Click **🎬** next to the chat settings button (or use Tampermonkey's `No Critics · Edit movie list` menu command) to view or edit your list. Edits autosave and clicking outside closes the panel.
- **Auto toggle:** Uncheck **Auto** inside the panel to pause movie filtering at any time. There are no manual start/stop buttons or timers.
- **Native ignores stay untouched:** Filtering is local CSS (`display: none`) rather than `/ignore`, so your permanent DGG ignore list is never modified.

## How Detection Works

During the observed movie session, DGG's server list collapsed to one embed while Destiny was offline. No Critics uses that pattern directly:

- Reads `dggApi:embeds` and `dggApi:streamInfo` from the public live-state feed.
- Filters immediately when a valid offline multi-embed list collapses to one surviving embed. This path runs on the server event, without waiting for a timer tick.
- On initial load, reconnect, or replacement with a different singleton, confirms the single-embed state for two seconds (normally 2-3 seconds including the periodic check). Connection and server-delivery time are additional.
- Restores messages when other embeds return, the list empties, or Destiny goes live.
- Works when chat is opened partway through a movie. No channel name is hardcoded into detection.

**This is inference, not an official admin flag.** Ordinary single-embed viewing can qualify; immediate handling can also react to brief organic collapses. A movie with several embeds can be missed. Movie titles, pins, player selection, watcher counts, Cinema Mode, and speculative override messages are not triggers.

## Reliability & Privacy

- A healthy, quiet connection stays filtered. Silence is not treated as a movie ending.
- Disconnects or an offline browser restore visibility immediately. Reconnection requires fresh stream and embed snapshots.
- A scheduler gap over 45 seconds or a backward clock change discards old session state. Initial connection/snapshot attempts time out after 15 seconds and retry with backoff, capped at 30 seconds.
- Runs only on DGG's `/embed/chat` frames and popouts, not across the rest of the website. It opens one read-only live-state connection per chat view, sends no application messages, never patches the site's WebSocket, and never writes to chat.

## Your List & Limitations

Names are case-insensitive: 3-20 letters, digits, or underscores. Lists and the **Auto** preference synchronize through Tampermonkey across this script's tabs/frames in the same browser profile. Active movie state is never persisted.

Because filtering is local CSS, it covers new messages and matching messages currently in chat without changing DGG's styles or permanent ignore list. It does not block notifications, unread counts, network delivery, or incoming whispers (though whisper elements with matching author markup can be hidden visually). Messages already purged from chat history cannot be recreated. Disable the script and reload to remove its effects.

## Issues & Feedback

Found a bug or edge case? Open an issue on [GitHub Issues](https://github.com/AuspiciousAspirant/no_movie_critics/issues).

## Development

Installation needs no build or dependencies. Tests use Node.js 18+ and development-only `jsdom`:

```sh
npm ci --ignore-scripts
npm run check
npm test
```

Tests replay the sanitized [live observations](test/fixtures/movie-session-observations.json) and cover cold starts, normal-list restoration, simulated two-hour quiet sessions, offline/reconnect events, sleep races, timer receivers, clock changes, saved-list migration, native ignores, and the compact UI. They also preserve an explicit ordinary-singleton false-positive test rather than claiming admin-only detection is proven.

[`test/fixture.html`](test/fixture.html) provides fake chat/storage/socket state for local development without connecting to DGG. [`research/movie-enforcement.md`](research/movie-enforcement.md) preserves the source investigation, live browser check, and remaining uncertainty.

The [earlier live browser test](research/live-script-test-2026-11-28.md) exercised a pre-rename build (then labeled 3.0.0) on real DGG chat: user-card actions, existing and incoming messages, autosaving, controlled restoration, and real socket reconnection. It used temporary GM storage rather than an installed Tampermonkey extension; the report separates observed results from remaining gaps. No Critics 1.0.0's faster paths are covered by deterministic unit and DOM tests; the historical live timings describe that earlier build.

## License

[MIT](LICENSE)
