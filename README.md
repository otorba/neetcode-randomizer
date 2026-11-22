# NeetCode Randomizer

A Chrome extension that builds a hidden, randomized practice queue from a NeetCode list and
opens the problems on [neetcode.io](https://neetcode.io), one at a time. It is a port of the
[LeetCode Randomizer](https://chromewebstore.google.com/detail/leetcode-randomizer/kpcfdadongbobogdkojpflldijmhllln)
extension (MIT) to NeetCode.

## Features

- Pick a list (Blind 75, NeetCode 150, NeetCode 250, Pro Only or NeetCode All), a session size
  (1-10), any combination of topics and difficulties. Pro Only holds every problem that needs a
  NeetCode Pro subscription; the other lists hold free problems only.
- With "All topics" the session is adaptive: each problem is picked when you reach it, from your
  attempt history. Patterns you struggle with or haven't tried come up more often, failed
  problems come back after 1, 4 and 14 days (the more are due, the more often), and a pattern
  that runs out of unseen problems borrows them from the next larger list. A fifth of the new
  picks stays plain random, so the next topic is never predictable.
- The topic is never shown up front (NeetCode's own Topics block is hidden too). After Accepted
  or Skip you name the pattern, then see what it was.
- Each attempt records how much help you used before solving: none, a hint or the solution.
  Hints and the editorial are picked up on the page; after Accepted you add help from
  anywhere else. A hinted solve counts for less and comes back for review.
- Progress page (popup -> Progress): mastery per pattern, solo solves (no help at all), mix-ups
  between patterns, recent attempts, export / import / clear of the history.
- Problems open on `neetcode.io/problems/<slug>`. Next unlocks only after an accepted **Submit**
  (a passing Run does not count).
- Session bar in the problem navbar: session and problem timers, pause, and an arrow button
  (`Alt+Shift+H`) that opens a dropdown with progress, Next, Skip, Pause, Regenerate question and
  End session. After Accepted the pattern question and the help picker open in the same dropdown;
  it can be collapsed and reopened without moving on.
- While a session runs, the toolbar popup shows its progress and a button back to the session tab
  instead of the setup form.
- Optional auto-reset of the editor to the starter code when a queued problem opens.
- Summary screen with time per question when the queue is finished.
- Dark theme matching the neetcode.io palette.

## Install

1. Clone the repo: `git clone https://github.com/otorba/neetcode-randomizer.git`
2. Open `chrome://extensions` and turn on Developer mode.
3. Click **Load unpacked** and select the cloned `neetcode-randomizer` folder.

## Problem data

`data/problems.json` is generated from the problem list embedded in the neetcode.io bundle, so the slugs are NeetCode's own (for example Contains Duplicate is
`duplicate-integer`). To refresh them, see the usage comment in `scripts/build-problems.mjs`.
