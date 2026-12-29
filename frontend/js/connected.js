(() => {
  const $ = (id) => document.getElementById(id);
  const state = { client: null, session: null, identity: null, authReady: false, loans: [], application: null, busy: false, generation: 0 };
  const collateralMimeTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
  const collateralExtensions = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
  const maxCollateralFiles = 3;
  const maxCollateralBytes = 2 * 1024 * 1024;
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
    ACTIVE_LOAN: "You cannot submit a new loan while a confirmed loan remains unpaid.",
    INVALID_SHEET: "The spreadsheet has an invalid or ambiguous configuration. Contact the administrator.",
    NOT_CONFIGURED: "The backend has not been configured.",
    IDENTITY_PROVIDER_UNAVAILABLE: "Identity verification is temporarily unavailable.",
    BUSY: "The service is busy. Retry the same action.",
    INTERNAL_ERROR: "The service could not complete the request. Refresh before retrying.",
    SAVED_REFRESH_FAILED: "The change was saved, but the display could not refresh. Refresh the loan list; do not submit it again.",
    COLLATERAL_REQUIRED: "Select one to three JPEG, PNG, or WebP photos.",
    COLLATERAL_COUNT: "Select no more than three collateral photos.",
    COLLATERAL_TYPE: "Only JPEG, PNG, and WebP collateral photos are supported.",
    COLLATERAL_SIZE: "Each collateral photo must be no larger than 2 MB.",
    STORAGE_NOT_CONFIGURED: "Private photo storage is not configured. Contact the administrator.",
    UPLOAD_FAILED: "A collateral photo could not be uploaded. Check the connection and try again."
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
    renderSelectedPhotos();
    updateApplicationPreview();
  }

  function setApplicationAccess(allowed) {
    $("applicationFields").disabled = !allowed;
    $("signInToApply").hidden = allowed;
    $("applicationForm").querySelector('button[type="submit"]').hidden = !allowed;
  }

  function hasActiveLoan() {
    return state.loans.some((loan) => ["Approved", "Overdue"].includes(loan.status) && Number(loan.balance) > 0);
  }

  function updateApplicationEligibility() {
    if (!state.session || !state.identity) return;
    const blocked = hasActiveLoan();
    setApplicationAccess(!blocked);
    if (blocked) {
      $("applicationMode").textContent = "You already have a confirmed loan. Complete the repayment before submitting another application.";
      showMessage("A new application is unavailable until your current confirmed loan is fully paid.");
    } else {
      $("applicationMode").textContent = state.identity.borrower
        ? `Signed in as ${state.identity.borrower.fullName}. Your application will be linked to your account.`
        : "Your application will be linked to your signed-in account.";
      showMessage("");
    }
  }

  async function signOut() {
    await removePendingUploads();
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

  function selectedCollateralFiles() {
    return Array.from($("collateralPhotos").files || []);
  }

  function validateCollateralFiles(files) {
    if (!files.length) throw new Error("COLLATERAL_REQUIRED");
    if (files.length > maxCollateralFiles) throw new Error("COLLATERAL_COUNT");
    files.forEach((file) => {
      if (!collateralMimeTypes.has(file.type)) throw new Error("COLLATERAL_TYPE");
      if (!Number.isInteger(file.size) || file.size < 1 || file.size > maxCollateralBytes) throw new Error("COLLATERAL_SIZE");
    });
  }

  function renderSelectedPhotos() {
    const list = $("collateralUploadList");
    const status = $("collateralUploadStatus");
    const files = selectedCollateralFiles();
    list.replaceChildren();
    status.hidden = true;
    status.textContent = "";
    files.forEach((file) => {
      const item = text("li", "");
      item.append(text("span", file.name));
      item.append(text("small", `${(file.size / 1024 / 1024).toFixed(2)} MB`));
      list.append(item);
    });
  }

  async function uploadCollateral(files, requestId) {
    if (!APP_CONFIG.collateralBucket) throw new Error("STORAGE_NOT_CONFIGURED");
    validateCollateralFiles(files);
    const storage = state.client.storage.from(APP_CONFIG.collateralBucket);
    const uploaded = [];
    const userId = state.session.user.id;
    try {
      for (let index = 0; index < files.length; index++) {
        const file = files[index];
        const path = `${userId}/${requestId}/${index + 1}-${crypto.randomUUID()}.${collateralExtensions[file.type]}`;
        const { error } = await storage.upload(path, file, {
          cacheControl: "3600",
          contentType: file.type,
          upsert: false
        });
        if (error) throw new Error("UPLOAD_FAILED");
        uploaded.push({ path, fileName: file.name, mimeType: file.type, sizeBytes: file.size });
      }
      return uploaded;
    } catch (error) {
      if (uploaded.length) await storage.remove(uploaded.map((photo) => photo.path));
      throw error;
    }
  }

  async function removePendingUploads() {
    if (!state.application || !state.application.photos || !state.client) return;
    const paths = state.application.photos.map((photo) => photo.path);
    try {
      await state.client.storage.from(APP_CONFIG.collateralBucket).remove(paths);
    } catch (error) {
      // The storage policy and next session cleanup prevent these files from being public.
    }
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

  function countdownParts(dueAt) {
    const target = Date.parse(dueAt);
    if (!Number.isFinite(target)) return { label: "Unavailable", days: "--", remaining: NaN };
    const remaining = target - Date.now();
    if (remaining <= 0) return { label: "Overdue", days: "0", remaining: 0 };
    const seconds = Math.floor(remaining / 1000);
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor(seconds % 86400 / 3600);
    const minutes = Math.floor(seconds % 3600 / 60);
    return { label: `${hours}h ${minutes}m ${seconds % 60}s`, days: String(days), remaining };
  }

  function countdown(dueAt) {
    const value = countdownParts(dueAt);
    return value.label === "Overdue" || value.label === "Unavailable"
      ? value.label
      : `${value.days}d ${value.label} left`;
  }

  function countdownTimer(loan) {
    const timer = text("div", "", `countdown-ring loan-${loan.status.toLowerCase()}`);
    timer.dataset.dueAt = loan.dueAt;
    timer.dataset.approvedAt = loan.approvedAt;
    timer.dataset.status = loan.status;
    const inner = text("div", "", "countdown-inner");
    const days = text("strong", "");
    const detail = text("span", "");
    inner.append(days, detail);
    timer.append(inner);
    updateCountdownTimer(timer);
    return timer;
  }

  function updateCountdownTimer(timer) {
    const value = countdownParts(timer.dataset.dueAt);
    const target = Date.parse(timer.dataset.dueAt);
    const start = Date.parse(timer.dataset.approvedAt);
    const progress = Number.isFinite(target) && Number.isFinite(start) && target > start
      ? Math.max(0, Math.min(1, (target - Date.now()) / (target - start)))
      : 0;
    timer.style.setProperty("--countdown-progress", `${progress * 360}deg`);
    timer.classList.toggle("is-overdue", value.remaining === 0);
    const [days, detail] = timer.querySelector(".countdown-inner").children;
    days.textContent = value.label === "Unavailable" ? "—" : `${value.days}`;
    detail.textContent = value.label === "Unavailable" ? "Unavailable" : value.label;
  }

  function makeLoan(loan) {
    const item = text("article", "", `loan loan-status-${loan.status.toLowerCase()}`);
    const heading = text("div", "", "loan-heading");
    const title = text("div");
    title.append(text("h3", loan.loanId));
    const statusLabel = loan.status === "Approved" ? "Confirmed"
      : loan.status === "Rejected" ? "Declined"
      : loan.status;
    title.append(text("span", statusLabel, `loan-status status-${loan.status.toLowerCase()}`));
    heading.append(title);
    if (["Approved", "Overdue"].includes(loan.status)) heading.append(countdownTimer(loan));
    item.append(heading);
    item.append(text("p", `Principal ${money(loan.principal)} · ${loan.termWeeks} weeks at ${loan.ratePercent}% · Total ${money(loan.totalDue)}`));
    if (loan.status === "Pending") {
      item.append(text("p", "Awaiting approval; the repayment countdown has not started."));
    } else if (loan.status === "Rejected") {
      item.append(text("p", "Application declined. You may submit a new application when ready."));
    } else if (loan.status === "Paid") {
      item.append(text("p", `Paid in full: ${money(loan.amountPaid)}.`));
    } else {
      item.append(text("p", `Paid ${money(loan.amountPaid)} · Outstanding ${money(loan.balance)}`));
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
      ["Confirmed and outstanding", state.loans.filter((loan) => ["Approved", "Overdue"].includes(loan.status))],
      ["Awaiting decision", state.loans.filter((loan) => loan.status === "Pending")],
      ["Completed and declined", state.loans.filter((loan) => ["Paid", "Rejected"].includes(loan.status))]
    ];
    groups.forEach(([label, loans]) => {
      container.append(text("h3", label));
      if (!loans.length) container.append(text("p", "None."));
      const cards = text("div", "", "loan-list");
      loans.forEach((loan) => cards.append(makeLoan(loan)));
      container.append(cards);
    });
  }

  async function refresh(generation) {
    const loans = await api("listLoans");
    if (generation !== state.generation) return;
    state.loans = loans;
    renderLoans();
    updateApplicationEligibility();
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

  if ($("applicationForm").dataset.workflowVersion !== "4") {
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
      delete data.collateralPhotos;
      const collateralName = data.collateralName;
      const collateralType = data.collateralType;
      const collateralValue = Number(data.collateralValue);
      delete data.collateralName;
      delete data.collateralType;
      delete data.collateralValue;
      Object.keys(data).forEach((key) => { data[key] = data[key].trim(); });
      data.principal = Number(data.principal);
      data.termWeeks = Number(data.termWeeks);
      data.collateral = { name: collateralName.trim(), type: collateralType.trim(), estimatedValue: collateralValue, photos: [] };
      const files = selectedCollateralFiles();
      validateCollateralFiles(files);
      const fileFingerprint = files.map((file) => ({ name: file.name, type: file.type, size: file.size, modified: file.lastModified }));
      const fingerprint = JSON.stringify({ data, files: fileFingerprint, account: state.session.user.id });
      if (state.application && state.application.fingerprint !== fingerprint) throw new Error("PENDING_APPLICATION");
      if (!state.application) {
        if (!crypto.randomUUID) throw new Error("CRYPTO_UNAVAILABLE");
        const requestId = crypto.randomUUID();
        $("collateralUploadStatus").textContent = "Uploading collateral photos…";
        $("collateralUploadStatus").hidden = false;
        const photos = await uploadCollateral(files, requestId);
        state.application = { fingerprint, requestId, photos };
      }
      data.collateral.photos = state.application.photos;
      let result;
      try {
        result = await api("applyAuthenticated", { ...data, requestId: state.application.requestId, workflowVersion: 4 });
      } catch (error) {
        if (["INVALID_INPUT", "STUDENT_EXISTS", "PROFILE_MISMATCH", "REQUEST_CONFLICT", "CLIENT_UPDATE_REQUIRED", "ACTIVE_LOAN"].includes(error.message)) {
          await removePendingUploads();
          state.application = null;
        }
        if (error.message === "NETWORK_ERROR" || error instanceof TypeError || error instanceof SyntaxError || error.message === "INTERNAL_ERROR") throw new Error("UNCERTAIN_APPLICATION");
        throw error;
      }
      if (generation !== state.generation) return;
      state.application = null;
      form.reset();
      renderSelectedPhotos();
      $("collateralUploadStatus").textContent = "";
      $("collateralUploadStatus").hidden = true;
      updateApplicationPreview();
      const container = $("applicationResult");
      container.replaceChildren(
        text("p", `Application recorded. Reference: ${result.loanId}. Total due: ${money(result.totalDue)}.`),
        text("p", result.status === "Approved" ? `Confirmed. Due: ${new Date(result.dueAt).toLocaleString()}.`
          : result.status === "Rejected" ? "Application declined."
          : "Awaiting confirmation. The repayment countdown has not started.")
      );
      if (result.status === "Approved") {
        container.append(countdownTimer({
          status: result.status,
          dueAt: result.dueAt,
          approvedAt: result.approvedAt || new Date().toISOString()
        }));
      }
      container.hidden = false;
      container.scrollIntoView({ behavior: "smooth", block: "nearest" });
      if (state.session) {
        try {
          const identity = await api("whoami");
          if (generation === state.generation) {
            state.identity = identity;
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
  $("collateralPhotos").addEventListener("change", () => {
    renderSelectedPhotos();
    try {
      validateCollateralFiles(selectedCollateralFiles());
      $("collateralUploadStatus").hidden = true;
    } catch (error) {
      $("collateralUploadStatus").textContent = errorMessage(error);
      $("collateralUploadStatus").hidden = false;
    }
  });
  setInterval(() => {
    document.querySelectorAll("[data-due-at]").forEach((element) => {
      if (element.classList.contains("countdown-ring")) updateCountdownTimer(element);
      else element.textContent = countdown(element.dataset.dueAt);
    });
  }, 1000);
  $("whatsappToggle").addEventListener("click", () => {
    const open = $("whatsappToggle").getAttribute("aria-expanded") !== "true";
    $("whatsappToggle").setAttribute("aria-expanded", String(open));
    $("whatsappChoices").hidden = !open;
  });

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
