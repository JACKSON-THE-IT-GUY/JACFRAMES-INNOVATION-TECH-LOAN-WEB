(() => {
  const $ = (id) => document.getElementById(id);
  const state = { credential: "", identity: null, loans: [], application: null, busy: false, generation: 0 };
  const privateSections = ["identity", "loansSection"];
  const errors = {
    UNAUTHENTICATED: "Your Google sign-in has expired or could not be verified. Sign in again.",
    FORBIDDEN: "This account is not authorized for that action.",
    INVALID_INPUT: "Check the entered details and try again.",
    INVALID_STATE: "The loan has already changed. Refresh the list before trying again.",
    OVERPAYMENT: "The payment is greater than the outstanding balance.",
    ALREADY_LINKED: "That student number or Google subject is already linked.",
    STUDENT_EXISTS: "This student number is already recorded. Contact the administrator before applying again.",
    CLIENT_UPDATE_REQUIRED: "Please reload the page to use the current application process.",
    REQUEST_CONFLICT: "This request ID was already used for different details.",
    INVALID_SHEET: "The spreadsheet has an invalid or ambiguous configuration. Contact the administrator.",
    NOT_CONFIGURED: "The backend has not been configured.",
    IDENTITY_PROVIDER_UNAVAILABLE: "Google identity verification is temporarily unavailable.",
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
    privateSections.forEach((id) => { $(id).hidden = true; });
    $("loansLink").hidden = true;
    $("identitySubject").textContent = "";
    $("identityDescription").textContent = "";
    $("loansContent").replaceChildren();
    state.loans = [];
  }

  function signOut() {
    state.generation++;
    state.credential = "";
    state.identity = null;
    clearPrivateView();
    setBusy(false);
    $("signOut").hidden = true;
    $("googleSignIn").hidden = false;
    showConnectionStatus("");
    showMessage("");
    if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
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

  async function api(action, data = {}, anonymous = false) {
    const url = backendUrl();
    if (!url || (!anonymous && !state.credential)) throw new Error("NOT_CONFIGURED");
    const response = await fetch(url, {
      method: "POST",
      credentials: "omit",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ ...(anonymous ? {} : { credential: state.credential }), action, ...data })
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
    state.loans = loans.filter((loan) => loan.studentNumber === state.identity.borrower.studentNumber);
    renderLoans();
  }

  async function onCredential(response) {
    if (!response || !response.credential || state.busy) return;
    state.generation++;
    const generation = state.generation;
    state.credential = response.credential;
    clearPrivateView();
    setBusy(true);
    showMessage("");
    try {
      const identity = await api("whoami");
      if (generation !== state.generation) return;
      state.identity = identity;
      $("identitySubject").textContent = identity.subject;
      $("identityDescription").textContent = identity.borrower
        ? `Signed in as ${identity.borrower.fullName}.` : "This Google account is not linked to a student. Ask an administrator to link it.";
      $("identity").hidden = false;
      $("googleSignIn").hidden = true;
      $("signOut").hidden = false;
      $("loansLink").hidden = !identity.borrower;
      showConnectionStatus("");
      $("loansSection").hidden = !identity.borrower;
      $("loansTitle").textContent = "Your loans";
      if (identity.borrower) await refresh(generation);
    } catch (error) {
      if (generation === state.generation) {
        if (!state.identity) {
          state.credential = "";
          clearPrivateView();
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
      const data = Object.fromEntries(new FormData(form).entries());
      delete data.confirmTerms;
      Object.keys(data).forEach((key) => { data[key] = data[key].trim(); });
      data.principal = Number(data.principal);
      data.termWeeks = Number(data.termWeeks);
      const fingerprint = JSON.stringify(data);
      if (state.application && state.application.fingerprint !== fingerprint) throw new Error("PENDING_APPLICATION");
      if (!state.application) {
        if (!crypto.randomUUID) throw new Error("CRYPTO_UNAVAILABLE");
        state.application = { fingerprint, requestId: crypto.randomUUID() };
      }
      let result;
      try {
        result = await api("applyAnonymous", { ...data, requestId: state.application.requestId, workflowVersion: 3 }, true);
      } catch (error) {
        if (["INVALID_INPUT", "STUDENT_EXISTS", "REQUEST_CONFLICT", "CLIENT_UPDATE_REQUIRED"].includes(error.message)) state.application = null;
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
    });
  });
  errors.UNCERTAIN_APPLICATION = "The result is uncertain. Retry with exactly the same details without refreshing, or contact the administrator before trying again.";
  errors.PENDING_APPLICATION = "A previous submission has an uncertain outcome. Retry with the same details, or contact the administrator.";
  $("applicationForm").addEventListener("input", updateApplicationPreview);
  $("applicationForm").addEventListener("change", updateApplicationPreview);
  setInterval(() => {
    document.querySelectorAll("[data-due-at]").forEach((element) => { element.textContent = countdown(element.dataset.dueAt); });
  }, 1000);

  if (!backendUrl() || !APP_CONFIG.googleClientId) {
    showConnectionStatus("The secure connection has not been configured. Use the local demo until deployment is complete.");
    return;
  }
  const script = document.createElement("script");
  script.src = "https://accounts.google.com/gsi/client";
  script.async = true;
  script.onload = () => {
    google.accounts.id.initialize({ client_id: APP_CONFIG.googleClientId, callback: onCredential, auto_select: false });
    google.accounts.id.renderButton($("googleSignIn"), { theme: "outline", size: "medium", width: 190 });
    showConnectionStatus("");
  };
  script.onerror = () => { showConnectionStatus("Google sign-in could not be loaded. Check your connection."); };
  document.head.append(script);
})();
