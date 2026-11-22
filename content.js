const SESSION_STORAGE_KEY = "activeSession";
const SETTINGS_STORAGE_KEY = "settings";
const ACCEPTED_TEXT = "Accepted";
const SUBMISSION_TIMEOUT_MS = 25000;
const SUBMISSION_POLL_MS = 400;
// NeetCode problem page hooks (Angular components on neetcode.io/problems/*).
const SUBMIT_BUTTON_SELECTOR = "app-code-actions .submit-btn";
const SUBMITTING_TEXT = "Submitting...";
const RESULT_SELECTOR =
  "app-output-tab .submission-result-accepted, app-output-tab .submission-result-wrong";
const ACCEPTED_RESULT_CLASS = "submission-result-accepted";
const RESET_BUTTON_SELECTOR =
  'button[data-tooltip="Reset Code"], button[data-tooltip="Reset code"]';
const RESET_MODAL_TITLE = "Reset Code";
const RESET_CONFIRM_TEXT = "Reset";
const EDITOR_SELECTOR = ".monaco-editor";
const RESET_WAIT_TIMEOUT_MS = 15000;
const RESET_CONFIRM_TIMEOUT_MS = 3000;
const RESET_CONFIRM_DELAY_MS = 300;
const URL_WATCH_INTERVAL_MS = 500;
// Route /problems/:problemId/:tab; NeetCode's tab enum value for the editorial.
const SOLUTION_TAB = "solution";
// Help on the page. The Hint button asks for AI hints (the panel opens on Hint 1); the
// panel's items are labelled "Hint 1".."Hint 3" and sometimes "Solution". NeetBot (AI chat)
// isn't tracked: its "Ask NeetBot" popup appears on any code selection, so stray clicks
// would log help that wasn't used.
const HINT_BUTTON_SELECTOR = "button.status-hint-btn";
const HINT_ITEM_HEADER_SELECTOR = "app-hint-content .hint-item-header";
const HINT_ITEM_LABEL_SELECTOR = ".hint-label";
const HINT_SOLUTION_LABEL = "Solution";
// The question tab lists the problem's tags in a <details> with this summary.
const TOPICS_DISCLOSURE_TITLE = "Topics";
const HIDDEN_DISCLOSURE_ATTRIBUTE = "data-neetcode-randomizer-hidden";
// The question tab's heading. NeetCode renamed many problems on the page, while its list (our
// problems.json) keeps the old LeetCode names, e.g. "Islands and Treasure" vs "Walls And Gates".
const PROBLEM_TITLE_SELECTOR = "h1.problem-title";
const MAX_VERDICT_LENGTH = 80;
const TIMER_INTERVAL_MS = 1000;
const PAUSE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
const PLAY_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>';
const CHEVRON_DOWN_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const TOGGLE_SHORTCUT_LABEL = "Alt+Shift+H";

let activeSession = null;
// The dropdown under the session bar. Not stored: it starts closed on every page load.
let sessionMenuOpen = false;
let waitingForSubmissionResult = false;
let submissionStartedAt = 0;
let submissionTimeoutId = null;
let submissionPollId = null;
let submissionObserver = null;
let submissionResultBaseline = "";
let sawPendingAfterSubmit = false;
let lastReportedSessionItem = null;
let timerIntervalId = null;
let urlWatchId = null;
let lastObservedSlug = null;
let lastObservedPath = null;
// The heading read from the page, for the slug it was read on.
let pageTitle = { slug: null, title: "" };
let lastAutoResetSlug = null;
let overlayMessage = "";
let actionPending = false;
// Holds the timer bar, the menu button and the session menu.
let sessionBarHost = null;
// "accepted" or "skip" while the session menu shows the outcome prompt, otherwise null.
let outcomePromptMode = null;
// Shown in red inside the prompt; the menu's notice then skips the same text.
let outcomePromptError = "";
let celebrationHost = null;
let celebrationSessionId = null;

document.addEventListener("click", handleDocumentClick, true);
document.addEventListener("keydown", handleKeydown, true);
chrome.storage.onChanged.addListener(handleStorageChange);
window.addEventListener("resize", positionSessionBar);
void initialize();

async function initialize() {
  const stored = await chrome.storage.local.get(SESSION_STORAGE_KEY);
  activeSession = stored[SESSION_STORAGE_KEY] || null;

  if (isSessionComplete(activeSession)) {
    showCelebrationScreen();
  } else {
    syncOutcomePrompt();
  }
  renderSessionBar();
  syncTimerState();
  startWatching();

  lastObservedSlug = getProblemSlug();
  lastObservedPath = window.location.pathname;
  void maybeScheduleEditorReset();
  maybeReportSolutionView();
  syncTopicsDisclosure();
}

function startWatching() {
  startUrlWatching();
}

function clearSubmissionWatch() {
  waitingForSubmissionResult = false;
  submissionResultBaseline = "";
  sawPendingAfterSubmit = false;

  if (submissionTimeoutId) {
    clearTimeout(submissionTimeoutId);
    submissionTimeoutId = null;
  }

  if (submissionPollId) {
    clearInterval(submissionPollId);
    submissionPollId = null;
  }

  if (submissionObserver) {
    submissionObserver.disconnect();
    submissionObserver = null;
  }
}

function beginSubmissionWatch() {
  clearSubmissionWatch();
  waitingForSubmissionResult = true;
  sawPendingAfterSubmit = false;
  submissionStartedAt = Date.now();
  submissionResultBaseline = getLiveResultSignature();

  submissionPollId = window.setInterval(() => {
    void checkForSubmissionResult();
  }, SUBMISSION_POLL_MS);

  submissionObserver = new MutationObserver(() => {
    void checkForSubmissionResult();
  });
  submissionObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true
  });

  submissionTimeoutId = window.setTimeout(() => {
    if (!waitingForSubmissionResult) {
      return;
    }

    clearSubmissionWatch();
    logDebugEvent("submission_timeout", { slug: getCurrentProblem()?.slug });
    overlayMessage = "Result detection timed out. Submit again to retry.";
    renderSessionBar();
  }, SUBMISSION_TIMEOUT_MS);

  void checkForSubmissionResult();
}

function startUrlWatching() {
  if (urlWatchId) {
    clearInterval(urlWatchId);
  }

  urlWatchId = window.setInterval(() => {
    // NeetCode renders the question tab lazily, so keep checking for its Topics block and heading.
    syncTopicsDisclosure();
    syncPageTitle();
    positionSessionBar();

    const path = window.location.pathname;
    if (path === lastObservedPath) {
      return;
    }

    lastObservedPath = path;
    maybeReportSolutionView();

    const slug = getProblemSlug();
    if (!slug || slug === lastObservedSlug) {
      return;
    }

    lastObservedSlug = slug;
    void maybeScheduleEditorReset();
  }, URL_WATCH_INTERVAL_MS);
}

function startTimerUpdates() {
  if (timerIntervalId || isSessionComplete(activeSession)) {
    return;
  }

  timerIntervalId = window.setInterval(updateTimerDisplay, TIMER_INTERVAL_MS);
}

function stopTimerUpdates() {
  if (!timerIntervalId) {
    return;
  }

  clearInterval(timerIntervalId);
  timerIntervalId = null;
}

function syncTimerState() {
  if (!activeSession) {
    stopTimerUpdates();
    removeSessionBar();
    return;
  }

  renderSessionBar();

  if (isSessionComplete(activeSession) || isSessionPaused(activeSession)) {
    stopTimerUpdates();
    updateTimerDisplay();
    return;
  }

  startTimerUpdates();
}

function isGuessPending(session = activeSession) {
  return (
    Boolean(session?.patternChoices?.length) && (session.currentGuess ?? null) === null
  );
}

function isSessionPaused(session = activeSession) {
  return Boolean(session?.isPaused);
}

function handleKeydown(event) {
  if (!event.altKey || !event.shiftKey || event.key.toLowerCase() !== "h") {
    return;
  }

  if (!activeSession) {
    return;
  }

  event.preventDefault();
  toggleSessionMenu();
}

function handleDocumentClick(event) {
  const helpLevel = getHelpLevelFromClick(event);
  if (helpLevel) {
    reportHelpUsed(helpLevel);
    return;
  }

  const submitButton = getSubmitButtonFromEvent(event);
  if (!submitButton) {
    return;
  }

  if (!isCurrentQueuedPage()) {
    return;
  }

  beginSubmissionWatch();
  logDebugEvent("submit_clicked", { slug: getCurrentProblem().slug });
  overlayMessage = "Checking submission result…";
  renderSessionBar();
  syncTimerState();
}

function getHelpLevelFromClick(event) {
  const target = event.target;
  if (target.closest(HINT_BUTTON_SELECTOR)) {
    return "hint";
  }

  const hintItem = target.closest(HINT_ITEM_HEADER_SELECTOR);
  if (hintItem) {
    const label = hintItem.querySelector(HINT_ITEM_LABEL_SELECTOR)?.textContent || "";
    return label.trim() === HINT_SOLUTION_LABEL ? "solution" : "hint";
  }

  return null;
}

function getSubmitButtonFromEvent(event) {
  return event.target.closest(SUBMIT_BUTTON_SELECTOR);
}

async function checkForSubmissionResult() {
  if (!waitingForSubmissionResult || !isCurrentQueuedPage() || !activeSession) {
    return;
  }

  const status = getChangedSubmissionStatus();
  if (!status) {
    return;
  }

  logDebugEvent("verdict_seen", { slug: getCurrentProblem().slug, status });
  if (status !== ACCEPTED_TEXT) {
    clearSubmissionWatch();
    void reportToSession({
      type: "NEETCODE_SUBMISSION_REJECTED",
      slug: getCurrentProblem().slug,
      sessionId: activeSession.id
    });
    overlayMessage = `Not accepted: ${status}`;
    renderSessionBar();
    return;
  }

  await recordAcceptedAndShowPrompt();
}

async function recordAcceptedAndShowPrompt() {
  const currentProblem = getCurrentProblem();
  if (!currentProblem) {
    clearSubmissionWatch();
    return;
  }

  const reportKey = `${activeSession.id}:${currentProblem.slug}`;
  if (lastReportedSessionItem === reportKey) {
    clearSubmissionWatch();
    activeSession = { ...activeSession, acceptedSlug: currentProblem.slug };
    openOutcomePrompt("accepted");
    renderSessionBar();
    return;
  }

  try {
    const response = await chrome.runtime.sendMessage({
      type: "NEETCODE_PROBLEM_ACCEPTED",
      slug: currentProblem.slug,
      sessionId: activeSession.id
    });

    if (!response?.ok) {
      throw new Error(response?.error || "Could not record the accepted result.");
    }

    lastReportedSessionItem = reportKey;
    activeSession = { ...activeSession, acceptedSlug: currentProblem.slug };
    clearSubmissionWatch();
    overlayMessage = isGuessPending()
      ? "Accepted — name the pattern to unlock Next."
      : "Accepted — Next is now unlocked.";
    openOutcomePrompt("accepted");
  } catch (error) {
    console.error("Failed to report accepted problem:", error);
    logDebugEvent("accept_failed", { error: error.message });
    overlayMessage = error.message;
  }

  renderSessionBar();
  syncTimerState();
}

function isVisible(element) {
  if (!element) {
    return false;
  }

  const style = window.getComputedStyle(element);
  return (
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    element.getClientRects().length > 0
  );
}

function getSubmissionResultElement() {
  const results = Array.from(document.querySelectorAll(RESULT_SELECTOR));
  return results.find(isVisible) || results[0] || null;
}

function getLiveResultSignature() {
  const element = getSubmissionResultElement();
  if (!element) {
    return "";
  }

  return `${element.className}:${(element.textContent || "").trim()}`.slice(0, 280);
}

// NeetCode shows judging on the Submit button, not in the result panel.
function isSubmitting() {
  const button = document.querySelector(SUBMIT_BUTTON_SELECTOR);
  return (button?.textContent || "").trim() === SUBMITTING_TEXT;
}

function getChangedSubmissionStatus() {
  if (isSubmitting()) {
    sawPendingAfterSubmit = true;
    return null;
  }

  const element = getSubmissionResultElement();
  if (!element) {
    if (submissionResultBaseline) {
      sawPendingAfterSubmit = true;
      submissionResultBaseline = "";
    }
    return null;
  }

  // Same leftover result from a prior run, wait until submit produces a change.
  if (getLiveResultSignature() === submissionResultBaseline && !sawPendingAfterSubmit) {
    return null;
  }

  if (element.classList.contains(ACCEPTED_RESULT_CLASS)) {
    return ACCEPTED_TEXT;
  }

  // Wrong answers carry a short verdict; runtime errors carry the raw error message.
  const verdict = (element.textContent || "").trim().split("\n")[0] || "Wrong Answer";
  return verdict.length > MAX_VERDICT_LENGTH
    ? `${verdict.slice(0, MAX_VERDICT_LENGTH)}…`
    : verdict;
}

function handleStorageChange(changes, areaName) {
  if (areaName !== "local") {
    return;
  }

  if (!changes[SESSION_STORAGE_KEY]) {
    return;
  }

  const previousSession = activeSession;
  activeSession = changes[SESSION_STORAGE_KEY].newValue || null;
  actionPending = false;

  if (!activeSession) {
    clearSubmissionWatch();
    lastReportedSessionItem = null;
    overlayMessage = "";
    celebrationSessionId = null;
    closeOutcomePrompt();
    removeCelebrationScreen();
    removeSessionBar();
    return;
  }

  if (previousSession?.id !== activeSession.id) {
    clearSubmissionWatch();
    lastReportedSessionItem = null;
    overlayMessage = "New session started.";
    celebrationSessionId = null;
    lastAutoResetSlug = null;
    removeCelebrationScreen();
    closeOutcomePrompt();
    void maybeScheduleEditorReset();
  } else if (previousSession?.currentIndex !== activeSession.currentIndex) {
    clearSubmissionWatch();
    overlayMessage = "";
    closeOutcomePrompt();
    void maybeScheduleEditorReset();
  } else if (
    getCurrentProblem(previousSession)?.slug !==
    getCurrentProblem(activeSession)?.slug
  ) {
    clearSubmissionWatch();
    lastReportedSessionItem = null;
    overlayMessage = "New question loaded.";
    closeOutcomePrompt();
    void maybeScheduleEditorReset();
  }

  if (isSessionComplete(activeSession)) {
    showCelebrationScreen();
  } else {
    syncOutcomePrompt();
  }

  syncTopicsDisclosure();
  renderSessionBar();
  syncTimerState();
}

function renderSessionBar() {
  if (!activeSession) {
    removeSessionBar();
    return;
  }

  ensureSessionBarHost();
  mountSessionBar();

  const total = getSessionSize(activeSession);
  const isComplete = activeSession.currentIndex >= total;
  const isPaused = isSessionPaused();
  const position = isComplete
    ? `${total}/${total}`
    : `${activeSession.currentIndex + 1}/${total}`;
  const pauseLabel = isPaused ? "Resume session" : "Pause session";
  const menuLabel = sessionMenuOpen ? "Hide session details" : "Show session details";
  const shadow = sessionBarHost.shadowRoot;
  // Rendering replaces the menu, so its scroll position is carried over.
  const menuScrollTop = shadow.querySelector(".menu")?.scrollTop || 0;

  shadow.innerHTML = `
    <style>${getSessionBarStyles()}${getSessionMenuStyles()}${getOutcomePromptStyles()}</style>
    <div class="session-bar">
      <div class="timer-bar ${isPaused ? "paused" : ""}" aria-label="Practice session timers">
        <span class="progress">${position}</span>
        <span class="divider" aria-hidden="true"></span>
        <span class="timer">
          <span class="label">Session</span>
          <strong data-timer="session">${formatElapsed(getSessionElapsed(activeSession))}</strong>
        </span>
        <span class="divider" aria-hidden="true"></span>
        <span class="timer">
          <span class="label">Problem</span>
          <strong data-timer="problem">${formatElapsed(getProblemElapsed())}</strong>
        </span>
        ${
          isComplete
            ? ""
            : `<button class="pause-button" type="button" data-action="pause" title="${pauseLabel}" aria-label="${pauseLabel}">${
                isPaused ? PLAY_ICON : PAUSE_ICON
              }</button>`
        }
      </div>
      <button
        class="menu-toggle ${sessionMenuOpen ? "open" : ""} ${outcomePromptMode || ""}"
        type="button"
        data-action="toggle"
        aria-expanded="${sessionMenuOpen}"
        aria-label="${menuLabel}"
        title="${menuLabel} (${TOGGLE_SHORTCUT_LABEL})"
      >${CHEVRON_DOWN_ICON}</button>
      ${sessionMenuOpen ? renderSessionMenu({ total, isComplete, isPaused, position }) : ""}
    </div>
  `;

  const menu = shadow.querySelector(".menu");
  if (menu) {
    menu.scrollTop = menuScrollTop;
  }

  for (const button of shadow.querySelectorAll("[data-action]")) {
    button.addEventListener("click", () => {
      const action = button.dataset.action;
      if (action === "toggle") {
        toggleSessionMenu();
      } else if (action === "cancel") {
        closeOutcomePrompt();
        renderSessionBar();
      } else {
        void handleSessionAction(action);
      }
    });
  }

  for (const button of shadow.querySelectorAll("[data-guess]")) {
    button.addEventListener("click", () => {
      void submitPatternGuess(button.dataset.guess);
    });
  }

  for (const button of shadow.querySelectorAll("[data-help]")) {
    button.addEventListener("click", () => {
      void submitOutsideHelp(button.dataset.help);
    });
  }
}

function ensureSessionBarHost() {
  if (sessionBarHost?.isConnected) {
    return;
  }

  sessionBarHost = document.createElement("div");
  sessionBarHost.id = "neetcode-randomizer-session-bar-host";
  sessionBarHost.attachShadow({ mode: "open" });
}

function mountSessionBar() {
  if (sessionBarHost.parentElement !== document.documentElement) {
    document.documentElement.appendChild(sessionBarHost);
  }

  sessionBarHost.style.position = "fixed";
  // The navbar's own layer (above the page, under NeetCode's overlays) while the menu is
  // closed; an open menu goes above everything.
  sessionBarHost.style.zIndex = sessionMenuOpen ? "2147483647" : "151";
  sessionBarHost.style.transform = "translate(-50%, -50%)";
  positionSessionBar();
}

// Fixed at the navbar's center, measured instead of placed inside it, so NeetCode's
// navbar styles can't move it. Re-measured on resize and on the URL watch tick.
function positionSessionBar() {
  if (!sessionBarHost?.isConnected) {
    return;
  }

  const rect = findPageHeaderAnchor()?.getBoundingClientRect();
  const hasNavbar = Boolean(rect?.width && rect.height);
  sessionBarHost.style.left = hasNavbar ? `${rect.left + rect.width / 2}px` : "50%";
  sessionBarHost.style.top = hasNavbar ? `${rect.top + rect.height / 2}px` : "28px";
}

// Bare header tags on NeetCode belong to modals, so only the problem navbar qualifies.
function findPageHeaderAnchor() {
  return (
    document.querySelector("app-problem-navbar .my-navbar") ||
    document.querySelector("app-problem-navbar")
  );
}

function removeSessionBar() {
  sessionBarHost?.remove();
  sessionBarHost = null;
  sessionMenuOpen = false;
}

function toggleSessionMenu() {
  sessionMenuOpen = !sessionMenuOpen;
  renderSessionBar();
}

// The dropdown under the session bar: the outcome prompt when one is due, then the
// session details and actions.
function renderSessionMenu({ total, isComplete, isPaused, position }) {
  const currentProblem = getCurrentProblem();
  const isAccepted =
    Boolean(currentProblem) &&
    activeSession.acceptedSlug === currentProblem.slug;
  const progress = total
    ? Math.min((activeSession.currentIndex / total) * 100, 100)
    : 0;
  const pageMatches = isCurrentQueuedPage();
  // The prompt shows its own failures.
  const showMessage =
    Boolean(overlayMessage) &&
    !(outcomePromptMode && overlayMessage === outcomePromptError);

  return `
    <div class="menu" role="region" aria-label="NeetCode Randomizer session">
      ${outcomePromptMode ? renderOutcomePrompt() : ""}

      <header class="menu-header">
        <div>
          <p class="eyebrow">Practice session</p>
          <h2>NeetCode Randomizer</h2>
        </div>
        <span class="state ${isAccepted ? "accepted" : ""}">
          ${isComplete ? "Complete" : isAccepted ? "Accepted" : isPaused ? "Paused" : "In progress"}
        </span>
      </header>

      <div class="timers">
        <div class="timer">
          <span class="timer-label">Session</span>
          <strong data-timer="session">${formatElapsed(getSessionElapsed(activeSession))}</strong>
        </div>
        <div class="timer">
          <span class="timer-label">Problem</span>
          <strong data-timer="problem">${formatElapsed(getProblemElapsed())}</strong>
        </div>
      </div>

      <div class="progress-row">
        <span>Problem ${position.replace("/", " of ")}</span>
        <span>${activeSession.completedSlugs.length} solved</span>
      </div>
      <div class="progress-track" aria-hidden="true">
        <span style="width: ${progress}%"></span>
      </div>

      <section class="problem">
        <p class="label">${isComplete ? "Session complete" : "Current problem"}</p>
        <strong>${escapeHtml(currentProblem ? getDisplayedTitle(currentProblem) : "Queue finished")}</strong>
        ${
          currentProblem
            ? `<span>${escapeHtml(currentProblem.difficulty)}</span>`
            : `<span>You reached the end of this queue.</span>`
        }
      </section>

      <div class="stats">
        <span><strong>${activeSession.completedSlugs.length}</strong>Solved</span>
        <span><strong>${activeSession.skippedSlugs?.length || 0}</strong>Skipped</span>
        <span><strong>${Math.max(total - activeSession.currentIndex, 0)}</strong>Left</span>
      </div>

      ${
        !isComplete && !pageMatches
          ? `<p class="notice">The current problem is open in another tab.</p>`
          : ""
      }
      ${
        showMessage
          ? `<p class="notice ${isAccepted ? "success" : ""}">${escapeHtml(
              overlayMessage
            )}</p>`
          : ""
      }

      <div class="primary-actions">
        <button type="button" class="button next" data-action="next" ${
          !isAccepted || isComplete || actionPending ? "disabled" : ""
        }>Next</button>
        <button type="button" class="button skip" data-action="skip" ${
          isComplete || actionPending ? "disabled" : ""
        }>Skip</button>
      </div>
      <div class="secondary-actions">
        <button type="button" class="text-button" data-action="pause" ${
          isComplete || actionPending ? "disabled" : ""
        }>${isPaused ? "Resume session" : "Pause session"}</button>
        <button type="button" class="text-button" data-action="regenerate" ${
          isComplete || actionPending ? "disabled" : ""
        }>Regenerate Question</button>
        <button type="button" class="text-button danger" data-action="end" ${
          actionPending ? "disabled" : ""
        }>End session</button>
      </div>
      <p class="shortcut-hint">${TOGGLE_SHORTCUT_LABEL} to open/close</p>
    </div>
  `;
}

// Opens the outcome prompt when the session state calls for it: after an accepted
// submit, or after a guess made while skipping (so a reload keeps the reveal).
function syncOutcomePrompt() {
  const currentProblem = getCurrentProblem();
  if (!currentProblem || isSessionComplete(activeSession)) {
    closeOutcomePrompt();
    return;
  }

  const mode =
    activeSession.acceptedSlug === currentProblem.slug
      ? "accepted"
      : activeSession.patternChoices?.length && !isGuessPending()
        ? "skip"
        : null;
  if (mode) {
    // Only a new prompt opens the menu, so it stays hidden once the user collapses it.
    if (mode !== outcomePromptMode) {
      openOutcomePrompt(mode);
    }
  } else if (outcomePromptMode !== "skip") {
    closeOutcomePrompt();
  }
}

function openOutcomePrompt(mode) {
  outcomePromptMode = mode;
  sessionMenuOpen = true;
}

function closeOutcomePrompt() {
  if (outcomePromptMode) {
    // The prompt opened the menu or took it over, so the menu goes with it.
    sessionMenuOpen = false;
  }

  outcomePromptMode = null;
  outcomePromptError = "";
}

// Accepted: name the pattern (when the session asks), see the answer, then Next.
// Skip: the same, then Skip. Without pattern choices it's the plain Next prompt.
function renderOutcomePrompt() {
  const isAccepted = outcomePromptMode === "accepted";
  const choices = activeSession.patternChoices || [];
  const guess = activeSession.currentGuess ?? null;
  const pattern = getCurrentProblem().topics[0];
  const disabled = actionPending ? "disabled" : "";

  let body;
  if (choices.length && guess === null) {
    body = `
      <span>Which pattern was this?</span>
      <div class="choices">
        ${choices
          .map(
            (choice) =>
              `<button type="button" class="choice" data-guess="${escapeHtml(choice)}" ${disabled}>${escapeHtml(choice)}</button>`
          )
          .join("")}
        <button type="button" class="choice unsure" data-guess="" ${disabled}>Not sure</button>
      </div>
      ${isAccepted ? "" : `<button type="button" class="text-button" data-action="cancel">Keep solving</button>`}
    `;
  } else {
    const reveal = !choices.length
      ? `<span>Ready for the next question?</span>`
      : guess === pattern
        ? `<span class="reveal right">✓ ${escapeHtml(pattern)}</span>`
        : guess
          ? `<span class="reveal wrong">You said ${escapeHtml(guess)} · it was <b>${escapeHtml(pattern)}</b></span>`
          : `<span class="reveal">It was <b>${escapeHtml(pattern)}</b></span>`;
    body = `
      <div class="result">
        ${reveal}
        <button type="button" class="next ${isAccepted ? "" : "skip"}" data-action="${isAccepted ? "next" : "skip"}" ${disabled}>${isAccepted ? "Next" : "Skip"}</button>
      </div>
      ${isAccepted ? renderHelpPicker(disabled) : ""}
    `;
  }

  return `
    <section class="prompt ${outcomePromptMode}" aria-label="${isAccepted ? "Accepted submission" : "Skip problem"}">
      <strong>${isAccepted ? "Correct" : "Skipping"}${isAccepted && isSessionPaused() ? `<span class="clock-note">Clock paused until Next</span>` : ""}</strong>
      ${body}
      ${outcomePromptError ? `<span class="error" role="alert">${escapeHtml(outcomePromptError)}</span>` : ""}
    </section>
  `;
}

const HELP_LABELS = { none: "None", hint: "Hint", solution: "Solution" };

// Help seen on the page is fixed; the user adds help from elsewhere on top of it.
function renderHelpPicker(disabled) {
  const detected = activeSession.currentHelp || "none";
  const selected = maxHelpLevel(detected, activeSession.currentOutsideHelp || "none");
  const buttons = HELP_LEVELS.map((level) => {
    const belowDetected = HELP_LEVELS.indexOf(level) < HELP_LEVELS.indexOf(detected);
    return `<button type="button" class="help-option ${level === selected ? "selected" : ""}" data-help="${level}" ${belowDetected ? "disabled" : disabled}>${HELP_LABELS[level]}</button>`;
  }).join("");
  const note =
    detected === "none"
      ? "Count help from outside NeetCode too."
      : `${HELP_LABELS[detected]} seen on the page.`;
  return `
    <div class="help-row">
      <span>Help used</span>
      <div class="help-options">${buttons}</div>
      <span class="help-note">${note}</span>
    </div>
  `;
}

async function submitOutsideHelp(level) {
  const currentProblem = getCurrentProblem();
  if (!currentProblem || actionPending) {
    return;
  }

  // Next waits for this, otherwise the attempt could be recorded without it.
  actionPending = true;
  renderSessionBar();
  try {
    const response = await chrome.runtime.sendMessage({
      type: "RECORD_OUTSIDE_HELP",
      slug: currentProblem.slug,
      sessionId: activeSession.id,
      level
    });
    if (!response?.ok) {
      throw new Error(response?.error || "Could not record the help used.");
    }

    activeSession = { ...activeSession, currentOutsideHelp: response.level };
    overlayMessage = "";
    outcomePromptError = "";
  } catch (error) {
    console.error("Failed to record outside help:", error);
    logDebugEvent("help_failed", { error: error.message });
    overlayMessage = error.message;
    outcomePromptError = error.message;
  } finally {
    actionPending = false;
  }

  renderSessionBar();
}

async function submitPatternGuess(guess) {
  const currentProblem = getCurrentProblem();
  if (!currentProblem || actionPending) {
    return;
  }

  try {
    const response = await chrome.runtime.sendMessage({
      type: "RECORD_PATTERN_GUESS",
      slug: currentProblem.slug,
      sessionId: activeSession.id,
      guess
    });
    if (!response?.ok) {
      throw new Error(response?.error || "Could not record the pattern.");
    }

    activeSession = { ...activeSession, currentGuess: response.guess };
    overlayMessage = "";
    outcomePromptError = "";
  } catch (error) {
    console.error("Failed to record the pattern guess:", error);
    logDebugEvent("guess_failed", { error: error.message });
    overlayMessage = error.message;
    outcomePromptError = error.message;
  }

  renderSessionBar();
  syncTopicsDisclosure();
}

function getCelebrationStats() {
  const times = activeSession?.questionTimes || [];
  const totalMs = getSessionElapsed(activeSession);
  const recordedTotal = times.reduce((sum, entry) => sum + entry.elapsedMs, 0);
  const averageMs = times.length ? Math.round(recordedTotal / times.length) : 0;

  return { totalMs, averageMs, times };
}

function showCelebrationScreen() {
  if (!activeSession || !isSessionComplete(activeSession)) {
    return;
  }

  if (celebrationSessionId === activeSession.id && celebrationHost?.isConnected) {
    return;
  }

  celebrationSessionId = activeSession.id;
  removeCelebrationScreen();
  closeOutcomePrompt();

  const { totalMs, averageMs, times } = getCelebrationStats();
  const solvedCount = times.filter((entry) => entry.outcome === "completed").length;
  const skippedCount = times.length - solvedCount;

  celebrationHost = document.createElement("div");
  celebrationHost.id = "neetcode-randomizer-celebration-host";
  celebrationHost.style.position = "fixed";
  celebrationHost.style.inset = "0";
  celebrationHost.style.zIndex = "2147483647";
  celebrationHost.attachShadow({ mode: "open" });

  const questionRows = times.length
    ? times
        .map(
          (entry, index) => `
            <li class="question-row ${entry.outcome}">
              <span class="index">${index + 1}</span>
              <div class="question-info">
                <strong>${escapeHtml(entry.title)}</strong>
                <span class="meta">${escapeHtml(formatQuestionMeta(entry))}</span>
              </div>
              <span class="outcome-badge">${entry.outcome === "completed" ? "Solved" : "Skipped"}</span>
              <span class="time">${formatElapsed(entry.elapsedMs)}</span>
            </li>
          `
        )
        .join("")
    : `<li class="empty">No question times recorded.</li>`;

  celebrationHost.shadowRoot.innerHTML = `
    <style>${getCelebrationStyles()}</style>
    <div class="backdrop" data-action="close" aria-hidden="true"></div>
    <section class="card" role="dialog" aria-labelledby="lr-celebration-title" aria-modal="true">
      <button class="close" type="button" data-action="close" aria-label="Close celebration screen">×</button>
      <p class="eyebrow">Queue complete</p>
      <h2 id="lr-celebration-title">Session complete!</h2>
      <p class="subtitle">${solvedCount} solved · ${skippedCount} skipped · ${times.length} total</p>

      <div class="stats-grid">
        <div class="stat">
          <span class="label">Total session time</span>
          <strong>${formatElapsed(totalMs)}</strong>
        </div>
        <div class="stat">
          <span class="label">Average per question</span>
          <strong>${formatElapsed(averageMs)}</strong>
        </div>
      </div>

      <div class="list-wrap">
        <p class="list-label">Time per question</p>
        <ol class="question-list">${questionRows}</ol>
      </div>

      <button class="end-button" type="button" data-action="end">End session</button>
    </section>
  `;

  for (const button of celebrationHost.shadowRoot.querySelectorAll("[data-action]")) {
    button.addEventListener("click", () => {
      if (button.dataset.action === "close") {
        removeCelebrationScreen();
        return;
      }

      if (button.dataset.action === "end") {
        void handleSessionAction("end");
      }
    });
  }

  document.documentElement.appendChild(celebrationHost);
}

function formatQuestionMeta(entry) {
  const parts = [entry.difficulty];
  if (entry.topic) {
    parts.push(entry.topic);
  }
  if (entry.guess != null) {
    parts.push(
      entry.guess === entry.topic
        ? "✓ named"
        : entry.guess
          ? `✗ you said ${entry.guess}`
          : "not named"
    );
  }

  return parts.join(" · ");
}

function removeCelebrationScreen() {
  celebrationHost?.remove();
  celebrationHost = null;
}

function getCelebrationStyles() {
  return `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .backdrop {
      position: fixed;
      inset: 0;
      background: rgba(19, 18, 20, .72);
      backdrop-filter: blur(4px);
    }
    .card {
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      width: min(520px, calc(100vw - 32px));
      max-height: min(82vh, 720px);
      display: flex;
      flex-direction: column;
      gap: 16px;
      padding: 24px;
      border: 1px solid rgba(255, 255, 255, .16);
      border-radius: 20px;
      background: linear-gradient(180deg, rgba(29, 28, 30, .98), rgba(29, 28, 30, .94));
      color: #f4f4f4;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      box-shadow: 0 24px 80px rgba(0, 0, 0, .45);
      overflow: hidden;
    }
    .close {
      position: absolute;
      top: 14px;
      right: 14px;
      width: 32px;
      height: 32px;
      border: 0;
      border-radius: 999px;
      background: rgba(255, 255, 255, .09);
      color: #d4d4d4;
      font-size: 22px;
      line-height: 1;
      cursor: pointer;
    }
    .close:hover { background: rgba(255, 255, 255, .16); }
    .eyebrow {
      margin: 0;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: .12em;
      text-transform: uppercase;
      color: #a3b3ff;
    }
    h2 {
      margin: 0;
      font-size: 28px;
      line-height: 1.1;
      letter-spacing: -.02em;
    }
    .subtitle {
      margin: 0;
      color: #a3a3a3;
      font-size: 14px;
    }
    .stats-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    .stat {
      padding: 14px 16px;
      border-radius: 14px;
      background: rgba(38, 37, 39, .72);
      border: 1px solid rgba(255, 255, 255, .11);
    }
    .stat .label {
      display: block;
      margin-bottom: 6px;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: .06em;
      text-transform: uppercase;
      color: #a3a3a3;
    }
    .stat strong {
      font-size: 24px;
      font-weight: 700;
      color: #e5e5e5;
      font-variant-numeric: tabular-nums;
    }
    .list-wrap {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-height: 0;
      flex: 1;
    }
    .list-label {
      margin: 0;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: .08em;
      text-transform: uppercase;
      color: #a3a3a3;
    }
    .question-list {
      margin: 0;
      padding: 0;
      list-style: none;
      overflow: auto;
      max-height: 280px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .question-row {
      display: grid;
      grid-template-columns: 28px 1fr auto auto;
      align-items: center;
      gap: 10px;
      padding: 10px 12px;
      border-radius: 12px;
      background: rgba(38, 37, 39, .55);
      border: 1px solid rgba(255, 255, 255, .08);
    }
    .question-row .index {
      font-size: 12px;
      font-weight: 700;
      color: #737373;
      font-variant-numeric: tabular-nums;
    }
    .question-info {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .question-info strong {
      font-size: 14px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .question-info .meta {
      font-size: 12px;
      color: #a3a3a3;
    }
    .outcome-badge {
      padding: 4px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: .04em;
      text-transform: uppercase;
      white-space: nowrap;
    }
    .question-row.completed .outcome-badge {
      background: rgba(0, 188, 125, .16);
      color: #00bc7d;
    }
    .question-row.skipped .outcome-badge {
      background: rgba(210, 130, 0, .14);
      color: #d28200;
    }
    .time {
      font-size: 14px;
      font-weight: 700;
      color: #e5e5e5;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .empty {
      padding: 16px;
      border-radius: 12px;
      background: rgba(38, 37, 39, .55);
      color: #a3a3a3;
      font-size: 14px;
      text-align: center;
    }
    .end-button {
      width: 100%;
      margin-top: 4px;
      padding: 12px 16px;
      border: 0;
      border-radius: 12px;
      background: linear-gradient(135deg, #615fff, #4f39f6);
      color: #fff;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      transition: transform .15s ease, box-shadow .15s ease;
      box-shadow: 0 10px 24px rgba(97, 95, 255, .28);
    }
    .end-button:hover {
      transform: translateY(-1px);
      box-shadow: 0 14px 28px rgba(97, 95, 255, .34);
    }
  `;
}

function updateTimerDisplay() {
  if (!activeSession) {
    return;
  }

  if (!sessionBarHost?.isConnected) {
    renderSessionBar();
  }

  const sessionText = formatElapsed(getSessionElapsed(activeSession));
  const problemText = formatElapsed(getProblemElapsed());

  for (const timer of sessionBarHost.shadowRoot.querySelectorAll("[data-timer]")) {
    timer.textContent = timer.dataset.timer === "session" ? sessionText : problemText;
  }
}

function getProblemElapsed() {
  const endTime = getSessionClockTime(activeSession);
  const startedAt =
    activeSession?.currentProblemStartedAt || activeSession?.startedAt || endTime;
  const activeElapsed = endTime - startedAt - getCurrentProblemPausedMs();
  return Math.max(0, activeElapsed);
}

function getCurrentProblemPausedMs() {
  return activeSession?.currentProblemPausedMs || 0;
}

async function handleSessionAction(action) {
  if (!activeSession || actionPending) {
    return;
  }

  // Next and Skip go through the pattern question first.
  if ((action === "next" || action === "skip") && isGuessPending()) {
    openOutcomePrompt(action === "next" ? "accepted" : "skip");
    renderSessionBar();
    return;
  }

  const currentProblem = getCurrentProblem();
  const messages = {
    next: {
      type: "ADVANCE_TO_NEXT_PROBLEM",
      slug: currentProblem?.slug,
      sessionId: activeSession.id
    },
    skip: {
      type: "SKIP_CURRENT_PROBLEM",
      slug: currentProblem?.slug,
      sessionId: activeSession.id
    },
    pause: {
      type: "TOGGLE_SESSION_PAUSE",
      sessionId: activeSession.id
    },
    regenerate: {
      type: "REGENERATE_CURRENT_QUESTION",
      slug: currentProblem?.slug,
      sessionId: activeSession.id
    },
    end: {
      type: "END_SESSION",
      sessionId: activeSession.id
    }
  };

  const message = messages[action];
  if (!message) {
    return;
  }

  actionPending = true;
  overlayMessage =
    action === "pause"
      ? activeSession.isPaused
        ? "Resuming session…"
        : "Pausing session…"
      : action === "regenerate"
      ? "Picking a new question…"
      : action === "end"
        ? "Ending session…"
        : "Loading the next problem…";
  renderSessionBar();

  try {
    const response = await chrome.runtime.sendMessage(message);
    if (!response?.ok) {
      throw new Error(response?.error || "The session action failed.");
    }

    if (response.status === "completed") {
      overlayMessage = "";
      actionPending = false;
      showCelebrationScreen();
      syncTimerState();
    } else if (response.status === "paused") {
      overlayMessage = "Session paused.";
      actionPending = false;
      syncTimerState();
    } else if (response.status === "resumed") {
      overlayMessage = "Session resumed.";
      actionPending = false;
      syncTimerState();
    } else if (response.status === "question_regenerated") {
      clearSubmissionWatch();
      lastReportedSessionItem = null;
      overlayMessage = "Loaded a new question.";
      actionPending = false;
      syncTimerState();
    }

    // The storage change usually lands before this response and renders the pending text.
    renderSessionBar();
  } catch (error) {
    console.error(`Failed to ${action} session:`, error);
    logDebugEvent("action_failed", { action, error: error.message });
    actionPending = false;
    overlayMessage = error.message;
    outcomePromptError = error.message;
    renderSessionBar();
  }
}

function getSessionBarStyles() {
  return `
    :host {
      all: initial;
      display: block;
      pointer-events: none;
    }
    * { box-sizing: border-box; }
    .session-bar {
      position: relative;
      display: flex;
      align-items: center;
      gap: 6px;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .timer-bar {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 6px 12px;
      border: 1px solid rgba(255, 255, 255, .13);
      border-radius: 999px;
      background: rgba(29, 28, 30, .92);
      color: #f4f4f4;
      box-shadow: 0 8px 24px rgba(0, 0, 0, .22);
      backdrop-filter: blur(14px);
      font-size: 12px;
      line-height: 1;
      white-space: nowrap;
    }
    .timer-bar .progress {
      color: #a3b3ff;
      font-size: 11px;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
    }
    .timer-bar .divider {
      width: 1px;
      height: 14px;
      background: rgba(255, 255, 255, .16);
    }
    .timer-bar .timer {
      display: inline-flex;
      align-items: baseline;
      gap: 6px;
    }
    .timer-bar .label {
      color: #a3a3a3;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: .04em;
      text-transform: uppercase;
    }
    .timer-bar strong {
      color: #f4f4f4;
      font-size: 13px;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
    }
    .timer-bar.paused strong { color: #a3a3a3; }
    .pause-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      margin: -4px -6px -4px 0;
      padding: 0;
      border: 0;
      border-radius: 999px;
      background: #292929;
      color: #f4f4f4;
      cursor: pointer;
      pointer-events: auto;
    }
    .pause-button:hover { background: #615fff; }
    .pause-button svg { width: 12px; height: 12px; fill: currentColor; }
    .menu-toggle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      align-self: stretch;
      width: 28px;
      padding: 0;
      border: 1px solid rgba(255, 255, 255, .13);
      border-radius: 999px;
      background: rgba(29, 28, 30, .92);
      color: #d4d4d4;
      box-shadow: 0 8px 24px rgba(0, 0, 0, .22);
      backdrop-filter: blur(14px);
      cursor: pointer;
      pointer-events: auto;
    }
    .menu-toggle:hover, .menu-toggle.open { background: #292929; color: #ffffff; }
    .menu-toggle.accepted { border-color: rgba(0, 188, 125, .7); color: #00bc7d; }
    .menu-toggle.skip { border-color: rgba(210, 130, 0, .7); color: #d28200; }
    .menu-toggle svg {
      width: 14px;
      height: 14px;
      fill: none;
      stroke: currentColor;
      stroke-width: 2.5;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .menu-toggle.open svg { transform: rotate(180deg); }
  `;
}

function getSessionMenuStyles() {
  return `
    .menu {
      position: absolute;
      top: calc(100% + 8px);
      right: 0;
      width: 340px;
      max-width: calc(100vw - 16px);
      max-height: calc(100vh - 72px);
      overflow-y: auto;
      padding: 14px;
      border: 1px solid rgba(255, 255, 255, .15);
      border-radius: 16px;
      background: rgba(29, 28, 30, .96);
      color: #f4f4f4;
      box-shadow: 0 18px 45px rgba(0, 0, 0, .4);
      backdrop-filter: blur(18px);
      font-size: 13px;
      line-height: 1.4;
      pointer-events: auto;
    }
    .menu-header, .progress-row, .primary-actions, .secondary-actions, .stats, .timers {
      display: flex;
      align-items: center;
    }
    .menu-header { justify-content: space-between; gap: 12px; }
    .eyebrow {
      margin: 0 0 2px;
      color: #7c86ff;
      font-size: 10px;
      font-weight: 800;
      letter-spacing: .1em;
      text-transform: uppercase;
    }
    .menu h2 { margin: 0; font-size: 16px; letter-spacing: -.02em; }
    .state {
      flex: 0 0 auto;
      padding: 5px 8px;
      border-radius: 999px;
      background: rgba(255, 255, 255, .08);
      color: #d4d4d4;
      font-size: 10px;
      font-weight: 700;
    }
    .state.accepted { background: rgba(0, 188, 125, .16); color: #00bc7d; }
    .timers {
      justify-content: space-between;
      gap: 8px;
      margin-top: 12px;
      padding: 10px 12px;
      border: 1px solid rgba(255, 255, 255, .08);
      border-radius: 12px;
      background: rgba(255, 255, 255, .04);
    }
    .timers .timer { flex: 1; }
    .timer-label {
      display: block;
      color: #a3a3a3;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
    }
    .timers strong {
      display: block;
      margin-top: 2px;
      font-size: 18px;
      letter-spacing: -.02em;
      font-variant-numeric: tabular-nums;
    }
    .progress-row {
      justify-content: space-between;
      margin-top: 12px;
      color: #a3a3a3;
      font-size: 11px;
    }
    .progress-track {
      height: 5px;
      margin-top: 7px;
      overflow: hidden;
      border-radius: 999px;
      background: rgba(255, 255, 255, .09);
    }
    .progress-track span {
      display: block;
      height: 100%;
      border-radius: inherit;
      background: linear-gradient(90deg, #615fff, #7c86ff);
      transition: width .25s ease;
    }
    .problem {
      margin-top: 12px;
      padding: 12px;
      border: 1px solid rgba(255, 255, 255, .08);
      border-radius: 12px;
      background: rgba(255, 255, 255, .04);
    }
    .problem .label {
      margin: 0 0 3px;
      color: #a3a3a3;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
    }
    .problem strong { display: block; font-size: 14px; }
    .problem span { display: block; margin-top: 3px; color: #a3a3a3; font-size: 11px; }
    .stats {
      justify-content: space-around;
      margin-top: 12px;
      padding: 10px 0;
      border-top: 1px solid rgba(255, 255, 255, .07);
      border-bottom: 1px solid rgba(255, 255, 255, .07);
    }
    .stats span { color: #a3a3a3; font-size: 10px; text-align: center; }
    .stats strong { display: block; color: #f4f4f4; font-size: 15px; }
    .notice {
      margin: 10px 0 0;
      padding: 8px 10px;
      border-radius: 9px;
      background: rgba(97, 95, 255, .12);
      color: #a3b3ff;
      font-size: 11px;
    }
    .notice.success { background: rgba(0, 188, 125, .12); color: #00bc7d; }
    .primary-actions { gap: 8px; margin-top: 12px; }
    .primary-actions .button {
      flex: 1;
      min-height: 38px;
      border: 0;
      border-radius: 10px;
      color: white;
      font: inherit;
      font-weight: 700;
      cursor: pointer;
    }
    .primary-actions .next { background: linear-gradient(135deg, #615fff, #4f39f6); }
    .primary-actions .skip { background: rgba(255, 255, 255, .09); }
    .secondary-actions { justify-content: space-between; margin-top: 10px; }
    .menu .text-button {
      border: 0;
      padding: 4px;
      background: transparent;
      color: #a3b3ff;
      font: inherit;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .menu .text-button.danger { color: #d12d34; }
    .menu button:disabled { opacity: .4; cursor: not-allowed; }
    .shortcut-hint {
      margin: 10px 0 0;
      color: #737373;
      font-size: 10px;
      text-align: center;
    }
  `;
}

function getOutcomePromptStyles() {
  return `
    .prompt {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-bottom: 14px;
      padding: 12px;
      border: 1px solid rgba(0, 188, 125, .3);
      border-radius: 12px;
      background: rgba(0, 188, 125, .06);
    }
    .prompt.skip {
      border-color: rgba(210, 130, 0, .35);
      background: rgba(210, 130, 0, .06);
    }
    .prompt strong {
      color: #00bc7d;
      font-size: 14px;
      line-height: 1.2;
    }
    .prompt.skip strong { color: #d28200; }
    .prompt span {
      color: #d4d4d4;
      font-size: 12px;
      line-height: 1.3;
    }
    .prompt .clock-note {
      margin-left: 8px;
      color: #a3a3a3;
      font-size: 11px;
      font-weight: 500;
    }
    .choices {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .choice {
      padding: 6px 10px;
      border: 1px solid rgba(255, 255, 255, .15);
      border-radius: 999px;
      background: rgba(255, 255, 255, .05);
      color: #f4f4f4;
      font: inherit;
      font-size: 12px;
      cursor: pointer;
    }
    .choice:hover:not(:disabled) {
      border-color: #7c86ff;
      background: rgba(97, 95, 255, .15);
    }
    .choice.unsure { color: #a3a3a3; }
    .prompt .text-button {
      align-self: flex-start;
      padding: 2px 0;
    }
    .result {
      display: flex;
      align-items: center;
      gap: 14px;
    }
    .prompt .reveal {
      flex: 1;
      min-width: 0;
      font-size: 13px;
    }
    .prompt .reveal.right { color: #00bc7d; font-weight: 700; }
    .prompt .reveal.wrong { color: #d12d34; }
    .prompt .reveal b { color: #f4f4f4; }
    .prompt .next {
      min-height: 36px;
      border: 0;
      border-radius: 10px;
      padding: 0 14px;
      background: linear-gradient(135deg, #00bc7d, #00a26e);
      color: #ffffff;
      font: inherit;
      font-size: 13px;
      font-weight: 800;
      cursor: pointer;
    }
    .prompt .next.skip { background: rgba(255, 255, 255, .12); }
    .prompt .next:hover:not(:disabled) { filter: brightness(1.05); }
    .help-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding-top: 8px;
      border-top: 1px solid rgba(255, 255, 255, .08);
    }
    .help-options {
      display: flex;
      border: 1px solid rgba(255, 255, 255, .15);
      border-radius: 8px;
      overflow: hidden;
    }
    .help-option {
      padding: 4px 10px;
      border: 0;
      background: #292929;
      color: #d4d4d4;
      font: inherit;
      font-size: 12px;
      cursor: pointer;
    }
    .help-option + .help-option { border-left: 1px solid rgba(255, 255, 255, .08); }
    .help-option:hover:not(:disabled) { background: rgba(97, 95, 255, .15); }
    .help-option.selected {
      background: #615fff;
      color: #ffffff;
      font-weight: 700;
    }
    .prompt .help-option.selected:disabled { opacity: 1; }
    .prompt .help-note { color: #a3a3a3; font-size: 11px; }
    .prompt .error { color: #d12d34; font-size: 11px; }
  `;
}

function getProblemSlug() {
  return getProblemSlugFromPath(window.location.pathname);
}

function getProblemTab() {
  const match = window.location.pathname.match(/^\/problems\/[^/]+\/([^/]+)/);
  return match ? match[1] : null;
}

function getCurrentProblem() {
  return activeSession?.queue?.[activeSession.currentIndex] || null;
}

function maybeReportSolutionView() {
  if (getProblemTab() === SOLUTION_TAB) {
    reportHelpUsed("solution");
  }
}

// Hints and the editorial count against the attempt until it's solved or the pattern is
// named; using them afterwards is free.
function reportHelpUsed(level) {
  if (
    !isCurrentQueuedPage() ||
    activeSession.acceptedSlug === getCurrentProblem().slug ||
    (activeSession.currentGuess ?? null) !== null
  ) {
    return;
  }

  const currentHelp = activeSession.currentHelp || "none";
  if (maxHelpLevel(currentHelp, level) === currentHelp) {
    return;
  }

  activeSession = { ...activeSession, currentHelp: level };
  void reportToSession({
    type: "NEETCODE_HELP_USED",
    slug: getCurrentProblem().slug,
    sessionId: activeSession.id,
    level
  });
}

function syncPageTitle() {
  const slug = isCurrentQueuedPage() ? getProblemSlug() : null;
  const title = slug
    ? (document.querySelector(PROBLEM_TITLE_SELECTOR)?.textContent || "").trim()
    : "";
  if (slug === pageTitle.slug && title === pageTitle.title) {
    return;
  }

  pageTitle = { slug, title };
  renderSessionBar();
}

function getDisplayedTitle(problem) {
  return (pageTitle.slug === problem.slug && pageTitle.title) || problem.title;
}

// NeetCode's own Topics block names the pattern; keep it hidden until it's guessed.
function syncTopicsDisclosure() {
  if (isCurrentQueuedPage() && isGuessPending()) {
    for (const summary of document.querySelectorAll("details > summary")) {
      const details = summary.parentElement;
      if (
        (summary.textContent || "").trim() === TOPICS_DISCLOSURE_TITLE &&
        !details.hasAttribute(HIDDEN_DISCLOSURE_ATTRIBUTE)
      ) {
        details.setAttribute(HIDDEN_DISCLOSURE_ATTRIBUTE, "");
        details.style.display = "none";
      }
    }
    return;
  }

  for (const details of document.querySelectorAll(`details[${HIDDEN_DISCLOSURE_ATTRIBUTE}]`)) {
    details.removeAttribute(HIDDEN_DISCLOSURE_ATTRIBUTE);
    details.style.display = "";
  }
}

async function reportToSession(message) {
  try {
    const response = await chrome.runtime.sendMessage(message);
    if (!response?.ok) {
      console.warn(`${message.type} was not recorded:`, response?.error);
    }
  } catch (error) {
    console.error(`Failed to send ${message.type}:`, error);
    logDebugEvent("send_failed", { type: message.type, error: error.message });
  }
}

// Page-side events for the debug log; the background stores them and logs every session
// request itself. Nothing reaches the log once the extension context is gone.
function logDebugEvent(event, data = {}) {
  try {
    void chrome.runtime
      .sendMessage({ type: "DEBUG_LOG", event, path: window.location.pathname, data })
      .catch(() => {});
  } catch {
    // The extension was reloaded under this tab.
  }
}

function isCurrentQueuedPage() {
  const currentProblem = getCurrentProblem();
  return Boolean(currentProblem && getProblemSlug() === currentProblem.slug);
}

function normalizeText(value) {
  return String(value || "").trim().toLowerCase();
}

async function maybeScheduleEditorReset() {
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
  const settings = {
    autoResetEnabled: true,
    ...(stored[SETTINGS_STORAGE_KEY] || {})
  };

  if (!settings.autoResetEnabled || !isCurrentQueuedPage()) {
    return;
  }

  const slug = getProblemSlug();
  if (!slug || slug === lastAutoResetSlug) {
    return;
  }

  scheduleEditorReset(slug);
}

async function scheduleEditorReset(expectedSlug) {
  if (!expectedSlug) {
    return;
  }

  try {
    // NeetCode ignores Reset until the editor has loaded.
    const editor = await waitForElement(
      () => document.querySelector(EDITOR_SELECTOR),
      expectedSlug,
      RESET_WAIT_TIMEOUT_MS
    );
    const resetButton = await waitForElement(
      () => document.querySelector(RESET_BUTTON_SELECTOR),
      expectedSlug,
      RESET_WAIT_TIMEOUT_MS
    );
    if (!editor || !resetButton || getProblemSlug() !== expectedSlug) {
      return;
    }

    resetButton.click();
    lastAutoResetSlug = expectedSlug;

    // Some editor layouts reset straight away; others ask for confirmation.
    await sleep(RESET_CONFIRM_DELAY_MS);
    const confirmButton = await waitForElement(
      findResetConfirmButton,
      expectedSlug,
      RESET_CONFIRM_TIMEOUT_MS
    );
    if (confirmButton && getProblemSlug() === expectedSlug) {
      confirmButton.click();
    }
  } catch (error) {
    console.error("Failed to auto-reset editor:", error);
    logDebugEvent("reset_failed", { error: error.message });
  }
}

function sleep(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function findResetConfirmButton() {
  for (const modal of document.querySelectorAll(".modal.dialog-open")) {
    if (!(modal.textContent || "").includes(RESET_MODAL_TITLE)) {
      continue;
    }

    for (const button of modal.querySelectorAll(".modal-card-foot button")) {
      if ((button.textContent || "").trim() === RESET_CONFIRM_TEXT) {
        return button;
      }
    }
  }

  return null;
}

function waitForElement(find, expectedSlug, timeoutMs) {
  return new Promise((resolve) => {
    const found = find();
    if (found) {
      resolve(found);
      return;
    }

    let settled = false;
    const observer = new MutationObserver(() => {
      if (expectedSlug && getProblemSlug() !== expectedSlug) {
        finish(null);
        return;
      }

      const element = find();
      if (element) {
        finish(element);
      }
    });

    const timeoutId = window.setTimeout(() => finish(null), timeoutMs);

    function finish(result) {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timeoutId);
      observer.disconnect();
      resolve(result);
    }

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class"]
    });
  });
}
