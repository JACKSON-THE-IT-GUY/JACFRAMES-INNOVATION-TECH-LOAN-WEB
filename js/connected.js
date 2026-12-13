(() => {
  const $ = (id) => document.getElementById(id);
  const state = { client: null, session: null, identity: null, authReady: false, loans: [], application: null, busy: false, generation: 0 };
  const errors = {
    UNAUTHENTICATED: "Your sign-in has expired or could not be verified. Sign in again.",
    FORBIDDEN: "This account is not authorized for that action.",
    INVALID_INPUT: "Check the entered details and try again.",
    INVALID_STATE: "The loan has already changed. Refresh the list before trying again.",
    OVERPAYMENT: "The payment is greater than the outstanding balance.",
    ALREADY_LINKED: "That student number or Google subject is already linked.",
    STUDENT_EXISTS: "This student number is already recorded. Contact the administrator before applying again.",
    PROFILE_MISMATCH: "Your details differ from your existing profile. Contact the administrator to update them before applying.",
    CLIENT_UPDATE_REQUIRED: "Please reload the page to use the current application process.",
    REQUEST_CONFLICT: "This request ID was already used for different details.",
    INVALID_SHEET: "The spreadsheet has an invalid or ambiguous configuration. Contact the administrator.",
    NOT_CONFIGURED: "The backend has not been configured.",
    IDENTITY_PROVIDER_UNAVAILABLE: "Identity verification is temporarily unavailable.",
    BUSY: "The service is busy. Retry the same action.",
    INTERNAL_ERROR: "The service could not complete the request. Refresh before retrying.",
    SAVED_REFRESH_FAILED: "The change was saved, but the display could not refresh. Refresh the loan list; do not submit it again."
  };

  function showMessage(message) {
    $("message").textContent = message;
    $("message").hidden = !message;
  }

  function showConnectionStatus(message) {
    $("connectionStatus").textContent = message;
    $("connectionStatus").hidden = !message;
  }

  function clearPrivateView() {
    $("loansSection").hidden = true;
    $("loansContent").replaceChildren();
    state.loans = [];
  }

  function clearApplicationView() {
    $("applicationForm").reset();
    $("applicationResult").replaceChildren();
    $("applicationResult").hidden = true;
    updateApplicationPreview();
  }

  function setApplicationAccess(allowed) {
    $("applicationFields").disabled = !allowed;
    $("signInToApply").hidden = allowed;
    $("applicationForm").querySelector('button[type="submit"]').hidden = !allowed;
  }

  async function signOut() {
    const { error } = await state.client.auth.signOut();
    if (error) { showMessage(error.message); return; }
    resetSession();
  }

  function resetSession() {
    state.generation++;
    if (state.session) clearApplicationView();
    state.session = null;
    state.identity = null;
    clearPrivateView();
    setApplicationAccess(false);
    setBusy(false);
    $("signOut").hidden = true;
    $("accountLink").hidden = false;
    showConnectionStatus("");
    $("applicationMode").textContent = "Sign in to apply and keep track of your loans.";
    $("accountLink").textContent = "Sign in ↗";
    $("accountLink").href = "auth.html";
    showMessage("");
  }

  function backendUrl() {
    if (!APP_CONFIG.backendUrl) return null;
    try {
      const url = new URL(APP_CONFIG.backendUrl);
      if (url.protocol !== "https:" || url.hostname !== "script.google.com" ||
          !/^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url.pathname) || url.search || url.hash) return null;
      return url.href;
    } catch (error) {
      return null;
    }
  }

  async function api(action, data = {}) {
    const url = backendUrl();
    if (!url) throw new Error("NOT_CONFIGURED");
    if (!state.client) throw new Error("NOT_CONFIGURED");
    const { data: sessionData, error } = await state.client.auth.getSession();
    if (error || !sessionData.session || !state.session ||
        sessionData.session.user.id !== state.session.user.id) throw new Error("UNAUTHENTICATED");
    const credential = sessionData.session.access_token;
    const response = await fetch(url, {
      method: "POST",
      credentials: "omit",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ credential, identityProvider: "supabase", action, ...data })
    });
    if (!response.ok) throw new Error("NETWORK_ERROR");
    const result = await response.json();
    if (!result || result.ok !== true) throw new Error(result && result.error || "INVALID_RESPONSE");
    return result.data;
  }

  function errorMessage(error) {
    return errors[error.message] || "Could not reach the service or read its response. Check the connection and try again.";
  }

  function setBusy(busy) {
    state.busy = busy;
    document.querySelectorAll("main button:not(#signOut)").forEach((button) => { button.disabled = busy; });
  }

  async function perform(task) {
    if (state.busy) return;
    const generation = state.generation;
    setBusy(true);
    showMessage("");
    try {
      await task(generation);
    } catch (error) {
      if (generation === state.generation) showMessage(errorMessage(error));
    } finally {
      if (generation === state.generation) setBusy(false);
    }
  }

  errors.CRYPTO_UNAVAILABLE = "This browser cannot create secure request IDs. Use a current browser over HTTPS.";

  function text(tag, value, className) {
    const node = document.createElement(tag);
    node.textContent = value;
    if (className) node.className = className;
    return node;
  }

  function money(value) {
    return "K" + Number(value).toLocaleString("en-ZM", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function updateApplicationPreview() {
    const form = $("applicationForm");
    const principal = Number(form.elements.principal.value);
    const term = Number(form.elements.termWeeks.value);
    const tier = APP_CONFIG.weeklyRates[term];
    const cents = Number.isFinite(principal) && principal > 0 ? Math.round(principal * 100) : 0;
    if (!tier) return;
    const interest = Math.round(cents * tier.ratePercent / 100);
    $("previewRate").textContent = `${tier.ratePercent}%`;
    $("previewInterest").textContent = money(interest / 100);
    $("previewTotal").textContent = money((cents + interest) / 100);
    $("previewDueDate").textContent = "Set on confirmation";
  }

  function countdown(dueAt) {
    const target = Date.parse(dueAt);
    if (!Number.isFinite(target)) return "Due time unavailable";
    const remaining = target - Date.now();
    if (remaining <= 0) return "Overdue";
    const seconds = Math.floor(remaining / 1000);
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor(seconds % 86400 / 3600);
    const minutes = Math.floor(seconds % 3600 / 60);
    return `${days}d ${hours}h ${minutes}m ${seconds % 60}s left`;
  }

  function makeLoan(loan) {
    const item = text("article", "", "loan");
    item.append(text("h3", `${loan.loanId} — ${loan.status}`));
    item.append(text("p", `Principal ${money(loan.principal)} · ${loan.termWeeks} weeks at ${loan.ratePercent}% · Total ${money(loan.totalDue)}`));
    if (loan.status === "Pending") {
      item.append(text("p", "Awaiting approval; the repayment countdown has not started."));
    } else if (loan.status === "Rejected") {
      item.append(text("p", "Application rejected."));
    } else {
      item.append(text("p", `Paid ${money(loan.amountPaid)} · Outstanding ${money(loan.balance)}`));
      if (loan.status !== "Paid") {
        const timer = text("p", countdown(loan.dueAt));
        timer.dataset.dueAt = loan.dueAt;
        item.append(timer);
      }
    }
    return item;
  }

  function renderLoans() {
    const container = $("loansContent");
    container.replaceChildren();
    if (!state.loans.length) {
      container.append(text("p", "No loans found."));
      return;
    }
    const groups = [
      ["Applied and outstanding", state.loans.filter((loan) => !["Paid", "Rejected"].includes(loan.status))],
      ["History", state.loans.filter((loan) => ["Paid", "Rejected"].includes(loan.status))]
    ];
    groups.forEach(([label, loans]) => {
      container.append(text("h3", label));
      if (!loans.length) container.append(text("p", "None."));
      loans.forEach((loan) => container.append(makeLoan(loan)));
    });
  }

  async function refresh(generation) {
    const loans = await api("listLoans");
    if (generation !== state.generation) return;
    state.loans = loans;
    renderLoans();
  }

  async function onSession(session) {
    state.authReady = true;
    if (!session) { resetSession(); return; }
    if (state.session && state.session.user.id !== session.user.id) clearApplicationView();
    state.generation++;
    const generation = state.generation;
    state.session = session;
    state.identity = null;
    clearPrivateView();
    setApplicationAccess(false);
    setBusy(true);
    showMessage("");
    try {
      const identity = await api("whoami");
      if (generation !== state.generation) return;
      state.identity = identity;
      setApplicationAccess(true);
      $("signOut").hidden = false;
      $("accountLink").hidden = false;
      showConnectionStatus("");
      $("applicationMode").textContent = identity.borrower
        ? `Signed in as ${identity.borrower.fullName}. Your application will be linked to your account.`
        : "Your application will be linked to your signed-in account.";
      $("accountLink").textContent = "Your loans ↗";
      $("accountLink").href = "#loansSection";
      $("loansSection").hidden = false;
      $("loansTitle").textContent = "Your loans";
      if (identity.borrower) {
        const form = $("applicationForm");
        ["studentNumber", "googleEmail", "fullName", "phone", "roomNumber", "sponsorshipStatus", "yearOfStudy"].forEach((key) => {
          form.elements[key].value = identity.borrower[key];
        });
      }
      await refresh(generation);
    } catch (error) {
      if (generation === state.generation) {
        if (!state.identity) {
          clearPrivateView();
          showConnectionStatus("Signed in, but your loan account could not be loaded. Reload the page or sign out.");
          $("signOut").hidden = false;
          $("accountLink").hidden = true;
        }
        showMessage(errorMessage(error));
      }
    } finally {
      if (generation === state.generation) setBusy(false);
    }
  }

  if ($("applicationForm").dataset.workflowVersion !== "3") {
    $("applicationForm").querySelector('button[type="submit"]').disabled = true;
    showMessage("The application page is out of date. Reload it before applying.");
    return;
  }
  $("signOut").addEventListener("click", signOut);
  $("refreshLoans").addEventListener("click", () => perform(refresh));
  $("applicationForm").addEventListener("submit", (event) => {
    event.preventDefault();
    perform(async (generation) => {
      const form = event.target;
      if (!state.authReady) throw new Error("AUTH_LOADING");
      if (!state.session) throw new Error("UNAUTHENTICATED");
      if (!state.identity) throw new Error("ACCOUNT_UNAVAILABLE");
      const data = Object.fromEntries(new FormData(form).entries());
      delete data.confirmTerms;
      Object.keys(data).forEach((key) => { data[key] = data[key].trim(); });
      data.principal = Number(data.principal);
      data.termWeeks = Number(data.termWeeks);
      const fingerprint = JSON.stringify({ data, account: state.session.user.id });
      if (state.application && state.application.fingerprint !== fingerprint) throw new Error("PENDING_APPLICATION");
      if (!state.application) {
        if (!crypto.randomUUID) throw new Error("CRYPTO_UNAVAILABLE");
        state.application = { fingerprint, requestId: crypto.randomUUID() };
      }
      let result;
      try {
        result = await api("applyAuthenticated", { ...data, requestId: state.application.requestId, workflowVersion: 3 });
      } catch (error) {
        if (["INVALID_INPUT", "STUDENT_EXISTS", "PROFILE_MISMATCH", "REQUEST_CONFLICT", "CLIENT_UPDATE_REQUIRED"].includes(error.message)) state.application = null;
        if (error.message === "NETWORK_ERROR" || error instanceof TypeError || error instanceof SyntaxError || error.message === "INTERNAL_ERROR") throw new Error("UNCERTAIN_APPLICATION");
        throw error;
      }
      if (generation !== state.generation) return;
      state.application = null;
      form.reset();
      updateApplicationPreview();
      const container = $("applicationResult");
      container.replaceChildren(
        text("p", `Application recorded. Reference: ${result.loanId}. Total due: ${money(result.totalDue)}.`),
        text("p", result.status === "Approved" ? `Confirmed. Due: ${new Date(result.dueAt).toLocaleString()}.`
          : result.status === "Rejected" ? "Application declined."
          : "Awaiting confirmation. The repayment countdown has not started.")
      );
      if (result.status === "Approved") {
        const timer = text("p", countdown(result.dueAt));
        timer.dataset.dueAt = result.dueAt;
        container.append(timer);
      }
      container.hidden = false;
      if (state.session) {
        try {
          const identity = await api("whoami");
          if (generation === state.generation) {
            state.identity = identity;
            if (state.identity.borrower) {
              ["studentNumber", "googleEmail", "fullName", "phone", "roomNumber", "sponsorshipStatus", "yearOfStudy"].forEach((key) => {
                form.elements[key].value = state.identity.borrower[key];
              });
            }
            await refresh(generation);
          }
        } catch (error) {
          if (generation === state.generation) showConnectionStatus("Application saved, but your loan list could not refresh. Use Refresh.");
        }
      }
    });
  });
  errors.UNCERTAIN_APPLICATION = "The result is uncertain. Retry with exactly the same details without refreshing, or contact the administrator before trying again.";
  errors.PENDING_APPLICATION = "A previous submission has an uncertain outcome. Retry with the same details, or contact the administrator.";
  errors.ACCOUNT_UNAVAILABLE = "Your account could not be loaded. Sign out and sign in again before applying.";
  errors.AUTH_LOADING = "Your account is still loading. Please wait before applying.";
  $("applicationForm").addEventListener("input", updateApplicationPreview);
  $("applicationForm").addEventListener("change", updateApplicationPreview);
  setInterval(() => {
    document.querySelectorAll("[data-due-at]").forEach((element) => { element.textContent = countdown(element.dataset.dueAt); });
  }, 1000);

  if (!backendUrl() || !APP_CONFIG.supabaseUrl || !APP_CONFIG.supabasePublishableKey) {
    showConnectionStatus("The account connection has not been configured.");
    return;
  }
  if (!window.supabase) {
    showConnectionStatus("Sign-in could not load. Reload the page to try again.");
    return;
  }
  state.client = window.supabase.createClient(APP_CONFIG.supabaseUrl, APP_CONFIG.supabasePublishableKey);
  state.client.auth.onAuthStateChange((event, session) => {
    if (event === "TOKEN_REFRESHED") { state.session = session; return; }
    if (event === "INITIAL_SESSION" || event === "SIGNED_IN" || event === "SIGNED_OUT") {
      setTimeout(() => { onSession(session); }, 0);
    }
  });
})();
