# NeetCode Randomizer: project notes

Chrome MV3 extension, plain JS, no build step, no dependencies, no tests. Port of the MIT-licensed
LeetCode Randomizer (Chrome Web Store id `kpcfdadongbobogdkojpflldijmhllln`, author eson39) retargeted
at neetcode.io. Keep the original copyright line in `LICENSE`.

## Where things live

- `popup.html` / `popup.js` / `popup.css`: session setup (list, count 1-10, topic, difficulty, auto-reset).
  Writes the `activeSession` and `settings` keys in `chrome.storage.local`. "All topics" starts an
  adaptive session: the popup picks only the first problem. While `activeSession` exists the popup
  shows it instead (progress, session timer, the current problem's title and difficulty but never
  its topic) with "Go to session tab" (focuses the tab on the current problem, or sends
  `OPEN_CURRENT_PROBLEM`) and "End session" (`END_SESSION`).
- `theme.css`: the palette variables, shared by `popup.css` and `progress.css`.
- `progress.html` / `progress.js` / `progress.css`: per-pattern mastery, the review schedule, mix-ups, recent attempts,
  export / import (merge) / clear of the history. Writes `attemptHistory` directly. "Debug log"
  downloads `neetcode-randomizer-debug-log-<date>.json`: the `debugLog` entries plus the current
  `activeSession`, `settings` and extension version.
- `backup.js`: the backup folder (iCloud or any folder the user picks with "Backup folder" on
  the progress page). The `FileSystemDirectoryHandle` lives in the extension's IndexedDB
  (`chrome.storage` can't hold it). Export writes `neetcode-randomizer-history-<date>.json`
  there instead of downloading, and the background writes the same file when a session
  completes or ends (`backUpHistory`, one file per day). Chrome drops the write permission on
  restart and only a click on an extension page can grant it again, so the background records
  `backupStatus.error = "permission"`, the popup flags it, and the next Export asks. Loaded by
  the progress page and the background; the folder picker can't run in the popup (it closes).
- `ui-helpers.js`: `escapeHtml`, `formatElapsed`, the session clock and size (`getSessionElapsed`,
  `getSessionSize`, `isSessionComplete`), `getProblemSlugFromPath` and `HELP_LEVELS` /
  `maxHelpLevel`; loaded before `content.js` (manifest), by the popup and progress page, and by
  the background (`importScripts`), so nothing in it may touch the DOM at load time.
- `data/recommender.js`: `scoreAttempt`, `getTopicStats` (per-topic Beta belief), `getReviewSchedule`,
  `pickAdaptiveProblem`. Classic script shared by popup, background and progress page; the tuning
  constants are at the top.
- `background.js`: the session state machine. All session mutations go through its message handlers
  (`OPEN_CURRENT_PROBLEM`, `NEETCODE_PROBLEM_ACCEPTED`, `NEETCODE_SUBMISSION_REJECTED`,
  `NEETCODE_HELP_USED`, `RECORD_OUTSIDE_HELP`, `RECORD_PATTERN_GUESS`, `ADVANCE_TO_NEXT_PROBLEM`,
  `SKIP_CURRENT_PROBLEM`, `TOGGLE_SESSION_PAUSE`, `REGENERATE_CURRENT_QUESTION`, `END_SESSION`). The content script never
  writes the session directly. It also appends one attempt per finished or rerolled problem to
  `attemptHistory`, and in adaptive sessions picks the next problem when it's reached
  (`session.size` is the session length, `queue` only what was picked so far).
  The first Accepted pauses the session clock (`pauseSessionClock`; the solve time already
  stopped there) and moving to the next problem always resumes it (`resumeSessionClock`), so
  reviewing the editorial or the pattern costs no session time.
  It is the only writer of `debugLog` (last 500 entries, appends chained so none are lost): one
  entry per handled message with its result, plus page events the content script sends as
  `DEBUG_LOG` (`logDebugEvent`: submit clicked, verdict seen, timeouts, failed requests). When
  the user reports a problem, ask for that file and read it before reasoning from the code.
- `content.js`: everything on the problem page. Two Shadow-DOM hosts: the session bar in the navbar
  (`renderSessionBar`: timers, pause / resume button, and an arrow button that opens the session
  menu, a dropdown that also holds the accepted / skip prompt) and the summary screen. The bar,
  menu and prompt each have a `get*Styles()` function but share one shadow root, so their
  selectors stay scoped (`.timer-bar`, `.menu`, `.prompt`). The menu's open state is not stored;
  only a new prompt opens it, so it stays collapsed once the user hides it. The NeetCode-specific
  hooks are the constants at the top (`SUBMIT_BUTTON_SELECTOR`, `RESULT_SELECTOR`, `RESET_*`,
  `EDITOR_SELECTOR`, `PROBLEM_TITLE_SELECTOR`, the `HINT_*` help hooks) plus `getChangedSubmissionStatus`,
  `scheduleEditorReset`, `findResetConfirmButton` and `findPageHeaderAnchor`. Everything else is site-agnostic.
- `data/problem-lists.js`: the list registry (`PROBLEM_LISTS`), `getProblemsForList`,
  `filterProblems` and `shuffle`, shared by popup and background (`importScripts`, so it stays a
  classic script).
- `data/problems.json` (1093 entries) is generated. Don't edit it by hand.

## Adaptive sessions

- The goal is pattern recognition without knowing the topic, so nothing may show the topic of the
  current problem before the guess: not the session menu, not the prompt, and NeetCode's Topics
  `<details>` stays hidden (`syncTopicsDisclosure`). The summary screen and the progress page are
  fine.
- `patternChoices` is every pattern for adaptive sessions (the options must not hint at the pool),
  the selected topics otherwise, and empty for one topic (no guess asked). The first guess sticks.
- Avoid hard rules in picking (never-repeat, fixed rotations): they make the next topic deducible.
  Keep the soft recency penalty, the 3x need cap and the random share.
- Topic weight is cube root of the topic's size in the list x need (1-3) x recency. A pattern
  with no attempts gets the full need weight, one attempt half the boost (`NOVELTY_BOOSTS`).
  A wrong guess also counts against the pattern that was named (`MIXUP_PENALTY`), so
  `getTopicStats` can hold an entry with `attempts: 0` and `lastAt: null`.
- Due reviews take 8% of the picks each, up to 30%, weighted by how long they are overdue.
  A repeat of a problem seen before gets at most 0.6 mastery credit, like a single-topic
  attempt.
- Solve-time targets follow the user's pace after five solves at a difficulty
  (`getTimeTargetMs`: 1.25x the median, between the default and twice the default). The
  background stores the target on the attempt as `targetMs`; never rescore old attempts
  against a new target, it would reshuffle the review schedule.
- Cleanly solved problems never come back; only weak attempts are rescheduled.
- Help levels (`HELP_LEVELS` in `ui-helpers.js`): `none` < `hint` < `solution`. Detected help
  (`session.currentHelp`: Hint button, hint panel items, the solution tab; NeetBot is
  deliberately untracked) only goes up
  and counts only before Accepted and before the guess. The user's own report
  (`currentOutsideHelp`, the picker in the accepted prompt) can't go below it. The attempt stores
  the higher of the two as `help`; older attempts carry `sawSolution`, read via `getAttemptHelp`.
  A hint caps the score at 0.6, just under `STRONG_ATTEMPT_SCORE`, so the problem enters the
  review schedule like any weak attempt.
- Single-topic sessions ask no guess, so their attempts get at most 0.6 mastery credit
  (`KNOWN_TOPIC_MAX_SCORE`); the review schedule scores them uncapped.

## Problem data

- NeetCode slugs differ from LeetCode slugs (`contains-duplicate` -> `duplicate-integer`). Never
  derive a NeetCode URL from a LeetCode slug.
- Source of truth is the problem list embedded in the neetcode.io `main.<hash>.js` bundle: flat
  objects `{problem, pattern, link, difficulty, code, neetcode150:!0, blind75:!0, neetcode250:!0, premiumAlgo100:!0,
  pro:!0, ncLink:"slug/"}`. `scripts/build-problems.mjs <bundle>` parses it as text (never eval),
  keeps every entry with an `ncLink` (the JavaScript set has none and no problem page), stores the
  list flags in `lists` and the Pro flag in `pro`, and fails unless the lists hold exactly
  75 / 150 / 250 / 100. Usage is in the script header. Keep downloaded bundles in a `/tmp` dir, not in
  the repo.
- NeetCode's own list ids (bundle enum): `blind75`, `neetcode150`, `neetcode250`, `allNC`,
  `coreSkills`, `systemDesign`. Core Skills and System Design are not judged problems. There is
  also a `premiumAlgo100` flag (93 of 100 Pro); the data keeps it, no list offers it.
- NeetCode's `allNC` is 791 free + 302 Pro problems; 75 / 150 / 250 hold no Pro problems.
  The extension splits it on the Pro flag (`isInProblemList`): "Pro Only" (`proOnly`, our own
  id) is the 302 Pro problems and "NeetCode All" the 791 free ones, so every list is either
  all Pro or all free. Without a subscription a Pro problem opens a paywall and the session
  can't reach an accepted submit. Adaptive picks never cross that boundary: Pro Only widens
  to nothing, and due reviews are filtered by the same flag.
- `topics` holds a single entry, NeetCode's `pattern` (18 values).
- Session `filters.topics` is an array, empty means all. Sessions stored before multi-topic carry
  `filters.topic` (a string); `filterProblems` reads both.

## NeetCode page facts (from the bundle, verify again when something breaks)

- Angular SPA. Routes: `/problems/:problemId[/:tab[/:postId]]`. The problem page is lazy chunk 7326.
  `curl` returns the same shell for valid and bogus slugs, so links can't be checked by fetch.
- Hints: `button.status-hint-btn` ("Get hints based on your code") is the only `requestHints()`
  trigger; it opens `app-hint-content` with Hint 1 expanded. Items are `.hint-item-header` with a
  `.hint-label` of "Hint 1".."Hint 3" or "Solution".
- Submit: `app-code-actions .submit-btn`. Its text is `Submitting...` while judging; that is the only
  pending signal, the result panel is not cleared.
- Verdict: `app-output-tab p.submission-result-accepted` or `.submission-result-wrong`; text is
  `status.description` (a raw error message for runtime errors). Run and Submit render into the same
  component, so detection must stay gated on the Submit click. After a submit NeetCode switches to the
  OUTPUT console tab itself.
- Reset: `button[data-tooltip="Reset Code"]` (another layout uses `Reset code` and resets directly).
  It opens an `app-modal` moved to `<body>`: `.modal.dialog-open`, header "Reset Code", footer
  `.modal-card-foot` button "Reset". Reset does nothing until the editor is ready, hence the wait for
  `.monaco-editor`.
- Title: `h1.problem-title` on the question tab, text is `problemConfig.name`. It often differs from
  the bundle list's `problem` (old LeetCode names: "Walls And Gates" vs "Islands and Treasure"), so
  the session menu shows the page heading for the current problem; everything else uses `title`.
- Bare `<header>` tags on the problem page belong to modals. The navbar is `app-problem-navbar .my-navbar`
  (host has `overflow-x: hidden`).
- To re-discover hooks: fetch `https://neetcode.io/practice`, take `runtime.<hash>.js`, download the
  chunks it lists (`<id>.<hash>.js`), grep for `selectors:[["app-...` and the visible text.

## Theme

Dark only, NeetCode's dark palette as sampled from a neetcode.io/roadmap screenshot (2026-10-19):
page `#1d1c1e` (flat, no glow), card `#262527`, inset boxes `#232123`, buttons / selects `#292929`,
deep overlay `#131214`, borders `rgba(255,255,255,.08/.15)`, roadmap node `#4c517f` (popup chips), primary
`#615fff` / hover `#7c86ff`, success `#00bc7d` / `#00a26e`, difficulty easy `#009f6c`, medium
`#d28200`, hard `#d12d34`. `theme.css` holds them as variables for the popup and progress page; the
in-page styles in `content.js` use literal colors from the same palette.

## Verifying changes

- `node --check` on every JS file. A data rebuild asserts the 75 / 150 / 250 / 100 counts itself.
- Visual check without loading the extension: copy the popup and content files to a `/tmp` dir, add a
  stub `window.chrome` (`storage.local.get/set/remove`, `storage.onChanged`, `runtime.getURL/sendMessage`)
  loaded before the scripts, serve with `python3 -m http.server`, and screenshot with
  `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --screenshot=...`.
  Give the harness page `<meta charset="utf-8">`, otherwise `›` and `·` render as mojibake.
- The backup write path can be checked headless without the picker: load the extension in
  Chrome for Testing (`~/.cache/puppeteer/chrome`; branded Chrome ignores `--load-extension`)
  with `--remote-debugging-port`, store an OPFS directory (`navigator.storage.getDirectory()`)
  with `setBackupFolder`, and call `endSession` / `exportHistory` over CDP. The real picker and
  the permission prompt after a restart need a manual check.
- Submission detection, auto-reset and the navbar timer can only be verified on live neetcode.io via
  `chrome://extensions` -> Load unpacked. Say so when reporting; don't claim them as tested.

## Known limitation

If a submit fails after `Submitting...` while the output tab still shows an earlier Run's Accepted,
Next unlocks. Requiring a signature change would break the Run-passes-then-Submit-passes path, which
renders identical DOM. Don't "fix" it that way.
