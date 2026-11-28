# Version 3.0.0 live browser test

Tested November 28, 2026, 03:56-04:02 UTC, on the actual DGG standalone chat page.

## Scope

The complete production userscript ran against real chat DOM, real browser timers, and the real public live-state feed. This was not the detector-only check or the jsdom fixture.

The test browser had no installed userscript copy. Its Tampermonkey GM APIs were therefore supplied by a temporary, in-memory adapter. This does **not** verify extension installation, automatic injection, persistent GM storage, or cross-tab GM notifications. The production source was unchanged. A scoped native WebSocket subclass captured only the script's own connection; the site's global WebSocket and native chat connection were not patched.

No chat messages were sent, no native ignore control was clicked, and no application messages were sent on the script's observer socket. The chat-input value stayed unchanged. The tab was closed after testing, discarding the temporary list and instrumentation.

## Observed results

- The public feed contained one `angelthump/ozma_chan` embed while Destiny was offline. The actual panel progressed from Checking at `03:56:22.199Z` to Filtering · inferred at `03:56:43.011Z`.
- Right-clicking a real chatter opened DGG's native user card. Clicking the script's movie-list button added that chatter and hid all 63 matching messages present at that point.
- During a later observation window, seven new messages from that chatter arrived through native chat. All seven were hidden automatically. Other chatters remained visible.
- Native browser clicks and typing in the real editor updated the temporary saved list automatically. The native chat input did not receive the typed text.
- The Auto checkbox restored all 87 matching messages present at that point when paused, and hid them again when re-enabled during the already detected session.
- The selected message's original inline style was not overwritten. No native ignore-list storage source was available in this browser, so preservation of an existing account ignore list was not independently tested here.
- Replaying the previously captured multi-embed event into the observer socket restored all 94 matching messages then present and changed the panel to Standby. **This was a controlled local replay, not a real admin switch-off.** The server state was not changed. A later genuine single-embed update restarted the stability check automatically.
- Closing the observer's real socket triggered automatic reconnection. The new socket received fresh snapshots, retained the saved test list, and progressed from Checking at `04:02:09.196Z` to Filtering · inferred at `04:02:30.014Z`. All 96 matching messages then present were hidden.
- No runtime errors were recorded during the test.

## Remaining evidence gaps

1. A natural admin start/end cycle, especially automatic restoration when the real movie-only period ends. A controlled replay proves the handler and DOM restoration, not the server's end-of-period behavior.
2. An ordinary non-movie single-embed session. The current inputs do not distinguish that case from movie enforcement; the implementation would qualify it. Further positive tests cannot remove that ambiguity without a discriminating site signal or a revised detection rule.
3. A real Tampermonkey installation using its actual storage and frame-injection behavior. This browser run used an in-memory GM adapter, not the extension itself.

These results validate runtime operation on the live site. They do not prove the single-embed pattern uniquely means admin-enforced movie time.
