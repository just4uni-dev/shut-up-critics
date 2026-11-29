> **Current detection (1.2.0):** The user authorized using embed bans marked `primetime` as the signal. Only fresh `dggApi:bannedEmbeds` snapshots control filtering; the older embed-count heuristic described below has been removed.

# DGG admin-enforced movie time: investigation

> **Latency update in 3.1.0:** A validated offline multi-embed list collapsing to one surviving embed activates filtering immediately. Initial single-embed snapshots and singleton replacements use a two-second confirmation instead of twenty seconds. The historical timing records below describe older versions; this change does not establish an admin-only signal.

> **Current version 3:** Only the observed `dggApi:embeds` and `dggApi:streamInfo` messages drive filtering. Speculative override handling from version 2 has been removed. A healthy connection no longer expires just because its data is unchanged; actual disconnection, offline state, or a suspended scheduler requires fresh snapshots. The source investigation and older design decisions below are historical, not a specification of the current runtime.

> **Version 2 decision:** After this investigation, the user explicitly authorized a best-guess implementation. Version 2 now uses an offline main stream plus one stable server-reported embed, with tentative handling of a single-embed override event. This is deliberately heuristic, not a newly verified admin flag. The findings below remain valid, but the strict design/acceptance criteria are historical targets rather than a description of the current implementation. See the root README for current behavior and limitations.

Checked November 27, 2026, approximately 04:38–04:53 America/New_York.

## Correct requirement

The viewer edits a list of movie critics. The viewer does **not** choose when those people are filtered. Filtering activates only during the admins' enforced dedicated movie period, and deactivates when that period ends. Permanent DGG ignores must remain untouched.

The existing prototype implements the wrong activation model. Its schedule, manual-duration, and clock-boundary tests validate that different model; passing them does not establish that the requested feature works.

## Bottom line

The current production website JavaScript contains an `OverrideEmbeds` identifier with the value `dggApi:overrideEmbeds`. This is a genuine, relevant lead for the admin-controlled embed behavior described by the user.

However, that identifier occurs only in an event-name declaration in the fetched web bundle. I did not find a consumer, a documented payload, a movie-specific discriminator, or its activation/deactivation contract there. Its presence alone does not prove that it is currently emitted to ordinary clients, that it enforces movie time, or even that it is still used by the server.

The actual sidebar consumes the ordinary `dggApi:embeds` event. I verified its live delivery and rendered links. The observed payload contains media entries and watcher counts, without a movie-enforcement flag. No `dggApi:overrideEmbeds` event appeared in the short initial-state capture, and no corresponding cache entry existed in the inspected browser page. This does not prove the event never occurs; in particular, the capture did not include an admin turning the described mode on or off.

**Original recommendation, before heuristic authorization:** Do not replace the timers with an embed-count, visibility, or movie-title heuristic. The authoritative activation contract remains unverified.

## Current production evidence

The production bigscreen page delivered the following bundle:

```text
https://www.destiny.gg/bigscreen
https://cdn.destiny.gg/web.16161da85c52db438416.js
SHA-256: 0bdeea4138a02f3f4330630b0b64e4bbfae5fe629932e6d1dd4dd1d211d7f617
```

Offsets below are zero-based JavaScript string offsets in this exact fetched bundle, not stable public API locations. Files were downloaded into the OS temporary directory, not committed to this repository.

### 1. There is an embed-override event name

Near offset 522612, the event-name declaration includes `OverrideEmbeds`, mapped to `dggApi:overrideEmbeds`.

The fetched bundle has one occurrence of that event value. A declaration is evidence of a named concept, not evidence of current server behavior or movie-only semantics.

### 2. The sidebar is populated from a generic live event

Near offset 547773, the website subscribes to `dggApi:embeds` and calls `updateEmbedsList` with the received array. Near offset 525533, that method assigns the array and rerenders the sidebar. Each rendered link uses the platform, media identifier, and watching count. An empty array renders a generic empty-list message.

The inspected browser DOM had `#chat-panel-embeds`, containing `.embed-link` elements. The live connection delivered four entries during the initial capture. Each entry had these observed top-level fields:

```text
platform
id
count
mediaItem
  identifier
  metadata
```

This establishes the displayed-list mechanism. It does not establish whether the backend sometimes substitutes an administrator-selected list, nor how such a substituted list can be distinguished from an organic list.

### 3. The public live-state socket is separate from chat messages

Near offset 537595, the website creates its live-state client for:

```text
wss://live.destiny.gg
```

A read-only connection, without credentials or any outbound application messages, received initial events for stream information, hosting, videos, YouTube VODs, banned embeds, events, and embeds. No admin-enforcement transition was observed.

The website client caches ordinary cacheable messages under their event names in localStorage. The inspected page had no `dggApi:overrideEmbeds` cache entry. A cached entry, even if found later, would not by itself prove that an enforced mode is still active after a disconnect or reload; freshness and reset semantics need verification too.

### 4. Cinema Mode is a viewer layout preference, not this trigger

Near offset 533459, the Cinema Mode button toggles a stream-panel layout class and the localStorage key `bigscreen.theaterMode`. It is driven by the viewer clicking the button, not an admin mode event. It must not activate critic filtering.

### 5. Banned embeds are a different mechanism

Near offsets 547704 and 550459, the website consumes `dggApi:bannedEmbeds` and checks the requested media against that list. A match displays a blocked-content panel instead of the player. The comparison near offset 527726 matches platform and media name, with case handling specific to the platform.

That is a content-specific blocking mechanism, not a verified global movie-period state. The presence of a banned embed, a failed player, or a blocking reason mentioning a movie must not activate the critic list.

### 6. Hosting and manual embed selection are also different

The current player controller handles viewer-selected URL hashes, hosted content, and the main stream as separate branches. Hosting is not identified there as movie-only enforcement. Changing the selected player or receiving hosting information is not sufficient evidence of the requested mode.

### 7. The current stream-info HTTP endpoint is not an established movie detector

A read-only request to the following endpoint returned stream platform status, without a movie-enforcement field in the observed response:

```text
https://www.destiny.gg/api/info/stream
```

Three exploratory candidate paths for embed/override information under `/api/info/` returned 404. They are not documented integration endpoints and should not be put into the userscript.

## Public source-code cross-check

The website repository is historically useful but not a current server specification:

```text
https://github.com/destinygg/website/tree/4f4077671080bb9449435a8bb29f4379eb19a605
https://github.com/destinygg/chat/tree/0981d5add8f3a14989535660eb1b0ef7050b557b
https://github.com/destinygg/chat-gui/tree/2d4132c52a7bc544257a4dacd4757068ca0622c5
```

- The website README says public maintenance stopped October 23, 2021.
- The chat backend README says public maintenance stopped June 28, 2022.
- The examined chat-gui HEAD is dated November 19, 2026. That does not establish which commit production deployed.
- In the archived website, `assets/web/js/bigscreen.js` uses `embeddingOtherContent` for a viewer's local embed selection. It is not an admin movie flag.
- The current public chat-gui handles pinned messages in `assets/chat/js/messages/PinnedMessage.js`; pin content and local pin dismissal are not enforcement metadata.
- Current public `assets/chat/js/chat.js` implements `/host`, `/embed`, and a bigscreen-path check. None establishes a movie-mode trigger. No movie-enforcement handoff from the parent website to the chat iframe was verified in the examined sources.

The live chat page also delivered this asset, which was searched for relevant mode/event/bridge identifiers:

```text
https://cdn.destiny.gg/chat.0e932edaf511431d577e.js
SHA-256: ba78380f4719994fe7d84f862f48f57e0141666cd2bb0f92a65188812fc58a64
```

Its negative search results are scoped to that asset, not proof about all runtime dependencies or private backend code. A public alternative client also consumes the ordinary embeds/hosting/stream-info events without establishing an explicit movie-lock contract. It is a corroborating implementation example, not an authority on admin semantics:

```text
https://github.com/murdrd00/dgg-ios/blob/2fbc939e77f87540de11ee03e8f94f0c8c771fe3/Sources/DGGKit/EmbedFeed.swift
```

## What is still needed

One of the following would close the central gap:

1. Observe the website's live-state messages while an admin actually turns dedicated movie enforcement on **and** off. Compare full envelopes and initial state on a fresh connection during enforcement. Determine whether the override is movie-specific or also used for other events.
2. Obtain the current mode/event contract from a DGG maintainer, including payload shape, permissions, initial-state delivery, reset behavior, and movie-specific meaning.

A screenshot or exact system notice from an enforced session can help identify which admin feature is involved, but the implementation still needs its authoritative state contract. A single forced-looking sidebar screenshot is not a reliable protocol specification.

This research did not log in, submit commands, change hosting, alter native ignores, change server-side state, or attempt to enable enforcement. The browser automation's full-page snapshot timed out; direct page evaluation, delivered-asset inspection, and a read-only public socket connection supplied the current-production evidence.

## Corrected script design

Once that contract is verified:

- Remove weekly schedules, one-off windows, manual start/stop, duration inputs, and persisted manual activation from the user-facing feature.
- Keep the editable critic list. A viewer may opt out, but cannot force activation outside server-enforced movie time.
- Treat enforcement status as read-only server state, not a user setting.
- Establish current state on startup and reconnect; do not assume an old localStorage value is current authority.
- Apply the local filter only when the validated state explicitly establishes dedicated movie enforcement.
- Restore message visibility when enforcement ends, when the user opts out, or when authority becomes unknown. Never convert unknown state into active filtering.
- If the signal exists only in the parent bigscreen, relay it to embedded chat through a carefully validated channel. The current absence of a verified bridge must not be worked around with guessed DOM visibility.
- Keep native permanent ignores untouched.

At the time of this investigation, no activation code was added because it would have required an invented contract or a heuristic. The user subsequently authorized a best guess; version 2 implements and clearly labels that heuristic. It is not represented as verified admin-only detection.

## Replacement acceptance tests

These are requirements for the corrected implementation, not assertions that a verified detector already exists:

1. Editing the critic list alone never starts filtering.
2. No viewer-supplied clock, duration, weekly schedule, or manual button can activate filtering.
3. An authoritative, validated movie-enforcement start activates filtering for the configured list.
4. An authoritative end immediately restores script-hidden messages, leaving native ignores intact.
5. Reloading during active enforcement obtains fresh current state and filters without a user action.
6. Reloading after enforcement ended does not reuse stale active state.
7. Startup without a verified state, invalid payloads, disconnects, and authority loss leave filtering inactive.
8. Reconnection establishes fresh state rather than assuming the pre-disconnect mode continued.
9. Ordinary hosting, viewer-selected embeds, stream offline status, Cinema Mode, one remaining embed, zero embeds, and hidden/collapsed sidebars do not activate filtering.
10. Ordinary content-specific embed bans and movie-related titles, pins, system-message text, or chat messages do not activate filtering.
11. If generic embed overrides can be used for non-movie events, those overrides do not activate filtering without a verified movie discriminator.
12. List edits during real enforcement update which authors are hidden; newly arriving messages are covered.
13. Ending enforcement cannot reveal messages hidden by DGG's native ignore list.
14. Frame relays reject the wrong origin/source and malformed state; an untrusted chat message cannot masquerade as mode metadata.
15. A viewer opt-out prevents filtering even during enforcement; opt-in still cannot create enforcement.

The username-validation and non-destructive message-tagging tests remain useful. The version 1 timer tests described obsolete feature behavior and have been replaced. Version 2 tests validate the documented heuristic and its failure cases, not a verified admin-only contract.

## Live check: November 28, 2026, 03:33 UTC

During the movie session reported by the user, the public feed and visible sidebar both contained one embed: `angelthump/ozma_chan`, with approximately 385 DGG watchers. Stream information reported Destiny offline. No explicit override event was observed in the initial live-state sample.

Executing the actual `LiveMonitor` in the production page exposed a native browser timer receiver bug (`TypeError: Illegal invocation`) that jsdom did not reproduce. Version 2.1.1 preserves the global receiver for both interval setup and cancellation. A regression test reproduces the receiver requirement and passes with the fix.

A fresh read-only browser check using the corrected monitor and real public feed recorded:

```text
03:32:52.179Z  checking       inactive
03:33:12.929Z  single-embed   active, inferred
```

The observer was stopped and its tab closed afterward. This verifies browser timer operation and activation of the existing heuristic against this live session. It does not establish an official admin-enforcement contract, verify the movie's content, or demonstrate a real server-side end transition. Native ignores and server settings were not changed.

## Version 3 implementation decision

The live observation confirmed that the ordinary embed-list event is sufficient to recognize the single-embed pattern. It did not establish an `overrideEmbeds` schema. Version 3 therefore removes that speculative event path, including its immediate activation and persistent-clear latch, instead of inventing a second source of authority.

Sanitized observations before and after the sidebar collapse are retained in `test/fixtures/movie-session-observations.json`. The earlier multi-embed sample was also taken during user-reported movie playback; it is deliberately not labeled as proof that no movie was running. Movie playback and admin enforcement remain distinct, and the current pattern still has false positives and false negatives.

The previous 90-second message-silence timeout could repeatedly expose filtered chatters during an unchanged movie session. Version 3 keeps a qualified session while its socket remains healthy and the scheduler continues running. It resets after a significant scheduler pause, clock reversal, browser offline event, socket failure, or missing initial snapshots. Tests simulate a two-hour quiet session and race a post-sleep incoming event against the delayed interval callback. A review also found and corrected a reconnect deadline that could be stranded by a backward clock change during backoff.

The minimal panel, local-only filtering, existing saved lists, and native ignores are preserved. These changes improve consistency with the observed workflow; they do not convert the inferred pattern into a verified admin-only protocol.


## Prime-time ban signal: November 29, 2026 UTC

During user-confirmed enforced prime time, the live public ban snapshot contained `kick/drt0`, `kick/xqc`, `kick/gemzar`, and `youtube/xOqmoVEzocA`, each with reason `primetime`. The user authorized using this signal directly. The detector matches the reason, not specific channels or embed counts. Each snapshot replaces the prior state; removal of all matching bans ends filtering immediately. Startup, reconnect, invalid data, and offline recovery require fresh valid ban data. An actual server-side end transition has not yet been observed; tests replay removal explicitly.
