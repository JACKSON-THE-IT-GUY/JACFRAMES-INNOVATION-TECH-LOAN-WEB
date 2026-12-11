(() => {
  const $ = (id) => document.getElementById(id);
  const state = { credential: "", identity: null, loans: [], pending: null, application: null, busy: false, generation: 0 };
  const privateSections = ["identity", "loansSection", "repaymentSection", "growthSection", "linkSection"];
  const errors = {
    UNAUTHENTICATED: "Your Google sign-in has expired or could not be verified. Sign in again.",
    FORBIDDEN: "This account is not authorized for that action.",
    INVALID_INPUT: "Check the entered details and try again.",
    INVALID_STATE: "The loan has already changed. Refresh the list before trying again.",
    OVERPAYMENT: "The payment is greater than the outstanding balance.",
    ALREADY_LINKED: "That student number or Google subject is already linked.",
    STUDENT_EXISTS: "This student number is already recorded. Contact the administrator before applying again.",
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

  function clearPrivateView() {
    privateSections.forEach((id) => { $(id).hidden = true; });
    $("identitySubject").textContent = "";
    $("identityDescription").textContent = "";
    $("loansContent").replaceChildren();
    $("growthContent").replaceChildren();
    $("repaymentForm").reset();
    $("linkForm").reset();
    state.loans = [];
  }

  function signOut() {
    const uncertain = !!state.pending;
    state.generation++;
    state.credential = "";
    state.identity = null;
    state.pending = null;
    clearPrivateView();
    setBusy(false);
    $("signOut").hidden = true;
    $("googleSignIn").hidden = false;
    $("connectionStatus").textContent = "Sign in with your Google account.";
    showMessage(uncertain ? "A request may still have completed. After signing in again, check the loan list before submitting it again." : "");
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

  async function mutation(action, data) {
    const fingerprint = JSON.stringify({ action, data, subject: state.identity.subject });
    if (state.pending && state.pending.fingerprint !== fingerprint) {
      throw new Error("PENDING_OPERATION");
    }
    if (!state.pending) {
      if (!crypto.randomUUID) throw new Error("CRYPTO_UNAVAILABLE");
      state.pending = { fingerprint, subject: state.identity.subject, requestId: crypto.randomUUID() };
    }
    const pending = state.pending;
    try {
      const result = await api(action, { ...data, requestId: pending.requestId });
      if (state.pending === pending) state.pending = null;
      return result;
    } catch (error) {
      if (state.pending === pending && ["INVALID_INPUT", "INVALID_STATE", "OVERPAYMENT", "FORBIDDEN", "REQUEST_CONFLICT"].includes(error.message)) {
        state.pending = null;
      }
      if (error.message === "NETWORK_ERROR" || error instanceof TypeError || error instanceof SyntaxError || error.message === "INTERNAL_ERROR") {
        throw new Error("UNCERTAIN_OPERATION");
      }
      throw error;
    }
  }

  errors.PENDING_OPERATION = "A previous request has an uncertain outcome. Retry it with the same details, or check the loan list before reloading.";
  errors.UNCERTAIN_OPERATION = "The result is uncertain. Retry this same request without changing its details, or check the loan list before reloading.";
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
    $("previewDueDate").textContent = cents > 0
      ? `Approximately ${new Date(Date.now() + tier.days * 86400000).toLocaleDateString()}`
      : "-";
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
    if (state.identity.admin) item.append(text("p", `Student: ${loan.studentNumber}`));
    item.append(text("p", `Principal ${money(loan.principal)} · ${loan.termWeeks} weeks at ${loan.ratePercent}% · Total ${money(loan.totalDue)}`));
    if (loan.status === "Pending") {
      item.append(text("p", "Awaiting approval; the repayment countdown has not started."));
      if (state.identity.admin) {
        for (const action of ["approve", "reject"]) {
          const button = text("button", action === "approve" ? "Approve" : "Reject", action === "reject" ? "secondary" : "");
          button.type = "button";
          button.dataset.action = action;
          button.dataset.loanId = loan.loanId;
          item.append(button);
        }
      }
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

  function renderRepaymentOptions() {
    const select = $("repaymentForm").elements.loanId;
    const selected = select.value;
    select.replaceChildren();
    const available = state.loans.filter((loan) => ["Approved", "Overdue"].includes(loan.status));
    const placeholder = text("option", available.length ? "Select a loan" : "No loans available for payment");
    placeholder.value = "";
    select.append(placeholder);
    available.forEach((loan) => {
      const option = text("option", `${loan.studentNumber} · ${loan.loanId} · ${money(loan.balance)} due`);
      option.value = loan.loanId;
      select.append(option);
    });
    if (available.some((loan) => loan.loanId === selected)) select.value = selected;
  }

  function renderGrowth(weeks) {
    const container = $("growthContent");
    container.replaceChildren();
    if (!weeks.length) {
      container.append(text("p", "No approved loans or repayments yet."));
      return;
    }
    const maximum = Math.max(...weeks.flatMap((week) => [week.principal, week.repayments]), 1);
    weeks.forEach((week) => {
      const row = text("div", "", "growth-row");
      row.append(text("strong", week.week));
      const series = document.createElement("div");
      [["Approved", week.principal, ""], ["Repayments", week.repayments, "repayment"]].forEach(([label, amount, css]) => {
        series.append(text("div", `${label}: ${money(amount)}`, "bar-label"));
        const bar = text("div", "", `bar ${css}`);
        bar.style.width = `${Math.max(0, Math.min(100, amount / maximum * 100))}%`;
        series.append(bar);
      });
      row.append(series);
      container.append(row);
    });
  }

  async function refresh(generation) {
    const loans = await api("listLoans");
    const growth = state.identity.admin ? await api("weeklyGrowth") : null;
    if (generation !== state.generation) return;
    state.loans = loans;
    renderLoans();
    if (state.identity.admin) {
      renderRepaymentOptions();
      renderGrowth(growth);
    }
  }

  async function refreshAfterWrite(generation) {
    try {
      await refresh(generation);
    } catch (error) {
      throw new Error("SAVED_REFRESH_FAILED");
    }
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
      if (state.pending && state.pending.subject !== identity.subject) state.pending = null;
      state.identity = identity;
      $("identitySubject").textContent = identity.subject;
      $("identityDescription").textContent = identity.admin ? "Signed in as administrator." :
        identity.borrower ? `Signed in as ${identity.borrower.fullName}.` : "This Google account is not linked to a student. Ask an administrator to link it.";
      $("identity").hidden = false;
      $("googleSignIn").hidden = true;
      $("signOut").hidden = false;
      $("connectionStatus").textContent = "Signed in.";
      $("loansSection").hidden = !identity.admin && !identity.borrower;
      $("loansTitle").textContent = identity.admin ? "Loan ledger" : "Your loans";
      ["repaymentSection", "growthSection", "linkSection"].forEach((id) => { $(id).hidden = !identity.admin; });
      if (identity.admin || identity.borrower) await refresh(generation);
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
        result = await api("applyAnonymous", { ...data, requestId: state.application.requestId }, true);
      } catch (error) {
        if (["INVALID_INPUT", "STUDENT_EXISTS", "REQUEST_CONFLICT"].includes(error.message)) state.application = null;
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
        text("p", `Due: ${new Date(result.dueAt).toLocaleString()}.`),
        text("p", countdown(result.dueAt))
      );
      container.lastChild.dataset.dueAt = result.dueAt;
      container.hidden = false;
    });
  });
  errors.UNCERTAIN_APPLICATION = "The result is uncertain. Retry with exactly the same details without refreshing, or contact the administrator before trying again.";
  errors.PENDING_APPLICATION = "A previous submission has an uncertain outcome. Retry with the same details, or contact the administrator.";
  $("applicationForm").addEventListener("input", updateApplicationPreview);
  $("applicationForm").addEventListener("change", updateApplicationPreview);
  $("repaymentForm").addEventListener("submit", (event) => {
    event.preventDefault();
    perform(async (generation) => {
      const form = event.target;
      await mutation("repay", { loanId: form.elements.loanId.value, amount: Number(form.elements.amount.value) });
      if (generation !== state.generation) return;
      form.reset();
      await refreshAfterWrite(generation);
    });
  });
  $("linkForm").addEventListener("submit", (event) => {
    event.preventDefault();
    perform(async (generation) => {
      const form = event.target;
      const data = Object.fromEntries(new FormData(form).entries());
      await api("linkBorrower", data);
      if (generation !== state.generation) return;
      form.reset();
      showMessage("Borrower linked successfully.");
    });
  });
  $("loansContent").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    perform(async (generation) => {
      await api(button.dataset.action, { loanId: button.dataset.loanId });
      if (generation === state.generation) await refreshAfterWrite(generation);
    });
  });
  setInterval(() => {
    document.querySelectorAll("[data-due-at]").forEach((element) => { element.textContent = countdown(element.dataset.dueAt); });
  }, 1000);

  if (!backendUrl() || !APP_CONFIG.googleClientId) {
    $("connectionStatus").textContent = "The secure connection has not been configured. Use the local demo until deployment is complete.";
    return;
  }
  const script = document.createElement("script");
  script.src = "https://accounts.google.com/gsi/client";
  script.async = true;
  script.onload = () => {
    google.accounts.id.initialize({ client_id: APP_CONFIG.googleClientId, callback: onCredential, auto_select: false });
    google.accounts.id.renderButton($("googleSignIn"), { theme: "outline", size: "large" });
    $("connectionStatus").textContent = "Sign in with your Google account.";
  };
  script.onerror = () => { $("connectionStatus").textContent = "Google sign-in could not be loaded. Check your connection."; };
  document.head.append(script);
})();
