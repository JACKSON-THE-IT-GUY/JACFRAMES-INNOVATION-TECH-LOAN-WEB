const STORAGE_KEY = "weekly_loan_desk_records_v1";

const DEFAULT_LOANS = [
  {
    loanId: "LN-100001",
    fullName: "Chanda Mwape",
    studentNumber: "202201488",
    phone: "0977123456",
    roomNumber: "Block A - 14",
    sponsorshipStatus: "HELSB",
    yearOfStudy: "Year 3",
    principal: 1000,
    termWeeks: 2,
    ratePercent: 25,
    interest: 250,
    totalDue: 1250,
    amountPaid: 0,
    balance: 1250,
    appliedAt: "2026-12-04T09:00:00.000Z",
    disbursementDate: "2026-12-04",
    dueDate: "2026-12-18"
  }
];

let loans = [];

function loadLoans() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      loans = [...DEFAULT_LOANS];
      saveLoans();
      return;
    }
    const parsed = JSON.parse(raw);
    loans = Array.isArray(parsed) ? parsed : [...DEFAULT_LOANS];
  } catch (_err) {
    loans = [...DEFAULT_LOANS];
  }
}

function saveLoans() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(loans));
}

function computeStatus(loan) {
  const balance = roundToCents(loan.balance);
  if (balance <= 0) return "Paid";
  if (loan.dueDate) {
    const endOfDueDay = new Date(`${loan.dueDate}T23:59:59`);
    if (!Number.isNaN(endOfDueDay.getTime()) && new Date() > endOfDueDay) {
      return "Overdue";
    }
  }
  return "Active";
}

function formatCountdown(dueDateStr, balance) {
  if (roundToCents(balance) <= 0) {
    return {
      label: "Settled",
      tone: "text-emerald-700 bg-emerald-50 border-emerald-200"
    };
  }
  if (!dueDateStr) {
    return {
      label: "No due date",
      tone: "text-slate-600 bg-slate-100 border-slate-200"
    };
  }

  const targetMs = new Date(`${dueDateStr}T23:59:59`).getTime();
  const diffMs = targetMs - Date.now();

  if (Number.isNaN(targetMs)) {
    return {
      label: "Invalid date",
      tone: "text-slate-600 bg-slate-100 border-slate-200"
    };
  }
  if (diffMs <= 0) {
    const overdueDays = Math.max(1, Math.ceil(Math.abs(diffMs) / (1000 * 60 * 60 * 24)));
    return {
      label: `Overdue by ${overdueDays}d`,
      tone: "text-rose-700 bg-rose-50 border-rose-200"
    };
  }

  const totalSeconds = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return {
    label: `${days}d ${hours}h ${minutes}m ${seconds}s left`,
    tone: "text-blue-800 bg-blue-50 border-blue-200"
  };
}

function renderStats() {
  let principalSum = 0;
  let expectedSum = 0;
  let collectedSum = 0;
  let balanceSum = 0;

  loans.forEach((loan) => {
    principalSum = roundToCents(principalSum + Number(loan.principal || 0));
    expectedSum = roundToCents(expectedSum + Number(loan.totalDue || 0));
    collectedSum = roundToCents(collectedSum + Number(loan.amountPaid || 0));
    balanceSum = roundToCents(balanceSum + Math.max(0, Number(loan.balance || 0)));
  });

  document.getElementById("statPrincipal").textContent = formatZMW(principalSum);
  document.getElementById("statExpected").textContent = formatZMW(expectedSum);
  document.getElementById("statCollected").textContent = formatZMW(collectedSum);
  document.getElementById("statOutstanding").textContent = formatZMW(balanceSum);
}

function statusBadgeHtml(status) {
  if (status === "Paid") {
    return `<span class="status-pill bg-emerald-100 text-emerald-800">Paid</span>`;
  }
  if (status === "Overdue") {
    return `<span class="status-pill bg-rose-100 text-rose-800">Overdue</span>`;
  }
  return `<span class="status-pill bg-blue-100 text-blue-800">Active</span>`;
}

function renderTable() {
  const query = (document.getElementById("searchInput").value || "").trim().toLowerCase();
  const statusFilter = document.getElementById("statusFilter").value;
  const tbody = document.getElementById("loanTableBody");

  const filtered = loans.filter((loan) => {
    const status = computeStatus(loan);
    if (statusFilter !== "ALL" && status !== statusFilter) return false;
    if (!query) return true;

    const haystack = [
      loan.loanId,
      loan.fullName,
      loan.studentNumber,
      loan.roomNumber,
      loan.sponsorshipStatus,
      loan.yearOfStudy,
      loan.phone
    ]
      .join(" ")
      .toLowerCase();

    return haystack.includes(query);
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="py-6 text-center text-slate-500 text-sm">No matching loan records found.</td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filtered
    .map((loan) => {
      const status = computeStatus(loan);
      const balance = roundToCents(loan.balance);
      const canPay = balance > 0;
      const timer = formatCountdown(loan.dueDate, balance);

      return `
        <tr>
          <td class="py-3 pr-3">
            <div class="font-semibold text-slate-900">${escapeHtml(loan.fullName)}</div>
            <div class="text-xs text-slate-500">
              #${escapeHtml(loan.studentNumber)} | ${escapeHtml(loan.roomNumber)}
            </div>
            <div class="text-xs text-slate-500">
              ${escapeHtml(loan.sponsorshipStatus)} | ${escapeHtml(loan.yearOfStudy)}
            </div>
          </td>
          <td class="py-3 px-3">
            <div class="font-medium text-slate-800">${loan.termWeeks}w @ ${loan.ratePercent}%</div>
            <div class="text-xs text-slate-500">Due: ${escapeHtml(loan.dueDate || "-")}</div>
            <div class="mt-1">
              <span class="inline-block px-2 py-0.5 text-[11px] font-semibold rounded border ${timer.tone}" data-timer-loan="${escapeHtml(loan.loanId)}">
                ${escapeHtml(timer.label)}
              </span>
            </div>
          </td>
          <td class="py-3 px-3 font-medium text-slate-800">${formatZMW(loan.totalDue)}</td>
          <td class="py-3 px-3 font-semibold text-slate-900">${formatZMW(balance)}</td>
          <td class="py-3 px-3">${statusBadgeHtml(status)}</td>
          <td class="py-3 pl-3 text-right">
            ${
              canPay
                ? `<button type="button" data-pay-id="${escapeHtml(loan.loanId)}"
                    class="px-2.5 py-1 text-xs font-semibold rounded bg-emerald-600 hover:bg-emerald-700 text-white">
                    + Pay
                   </button>`
                : `<span class="text-xs text-slate-400">Settled</span>`
            }
          </td>
        </tr>
      `;
    })
    .join("");
}

function populateBorrowerSelect(preferredKey) {
  const select = document.getElementById("borrowerHistorySelect");
  if (!select) return;

  const previousValue = preferredKey || select.value;
  const map = new Map();

  loans.forEach((loan) => {
    const key = String(loan.studentNumber || loan.fullName || "").trim();
    if (!key) return;
    if (!map.has(key)) {
      map.set(key, `${loan.fullName} (#${loan.studentNumber})`);
    }
  });

  const options = ['<option value="">Select a student to inspect...</option>'];
  map.forEach((label, key) => {
    options.push(`<option value="${escapeHtml(key)}">${escapeHtml(label)}</option>`);
  });

  select.innerHTML = options.join("");
  if (previousValue && map.has(previousValue)) {
    select.value = previousValue;
  } else if (map.size > 0) {
    select.value = Array.from(map.keys())[0];
  }
}

function renderBorrowerHistory(preferredKey) {
  populateBorrowerSelect(preferredKey);
  const select = document.getElementById("borrowerHistorySelect");
  const container = document.getElementById("borrowerHistoryContent");
  if (!select || !container) return;

  const selectedKey = select.value;
  if (!selectedKey) {
    container.innerHTML = `<p class="text-sm text-slate-500">No student loan records available yet.</p>`;
    return;
  }

  const studentLoans = loans.filter(
    (loan) => String(loan.studentNumber || loan.fullName || "").trim() === selectedKey
  );

  const currentOrApplied = studentLoans.filter((loan) => roundToCents(loan.balance) > 0);
  const pastSettled = studentLoans.filter((loan) => roundToCents(loan.balance) <= 0);

  const currentHtml =
    currentOrApplied.length === 0
      ? `<p class="text-xs text-slate-500">No active or unpaid loans.</p>`
      : currentOrApplied
          .map((loan) => {
            const timer = formatCountdown(loan.dueDate, loan.balance);
            const appliedDate = loan.appliedAt ? loan.appliedAt.slice(0, 10) : "Not recorded";
            return `
              <div class="rounded-lg border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div class="font-semibold text-slate-900">${escapeHtml(loan.loanId)} - ${escapeHtml(loan.fullName)}</div>
                  <div class="text-xs text-slate-500">
                    Applied: ${escapeHtml(appliedDate)} | Due: ${escapeHtml(loan.dueDate || "-")} |
                    ${loan.termWeeks}w @ ${loan.ratePercent}% |
                    Balance: <strong class="text-slate-900">${formatZMW(loan.balance)}</strong> of ${formatZMW(loan.totalDue)}
                  </div>
                </div>
                <span class="px-2.5 py-1 text-xs font-semibold rounded border ${timer.tone}" data-timer-loan="${escapeHtml(loan.loanId)}">
                  ${escapeHtml(timer.label)}
                </span>
              </div>
            `;
          })
          .join("");

  const historyHtml =
    pastSettled.length === 0
      ? `<p class="text-xs text-slate-500">No past settled loans yet.</p>`
      : pastSettled
          .map(
            (loan) => `
              <div class="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <span class="font-semibold text-slate-800">${escapeHtml(loan.loanId)}</span>
                  <span class="text-slate-500">(${loan.termWeeks}w @ ${loan.ratePercent}%, Principal ${formatZMW(loan.principal)})</span>
                </div>
                <div class="font-medium text-emerald-700">Paid ${formatZMW(loan.totalDue)}</div>
              </div>
            `
          )
          .join("");

  container.innerHTML = `
    <div class="space-y-4">
      <div>
        <h3 class="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2">Applied & Outstanding Loans</h3>
        <div class="space-y-2">${currentHtml}</div>
      </div>
      <div>
        <h3 class="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2">Past Loans (Settled History)</h3>
        <div class="space-y-2">${historyHtml}</div>
      </div>
    </div>
  `;
}

function tickTimers() {
  document.querySelectorAll("[data-timer-loan]").forEach((el) => {
    const loanId = el.getAttribute("data-timer-loan");
    const loan = loans.find((item) => item.loanId === loanId);
    if (!loan) return;
    const timer = formatCountdown(loan.dueDate, loan.balance);
    el.textContent = timer.label;
    el.className = `px-2.5 py-1 text-xs font-semibold rounded border ${timer.tone}`;
  });
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function updatePreview() {
  const principalVal = document.getElementById("principal").value;
  const termVal = document.getElementById("termWeeks").value;
  const startVal = document.getElementById("disbursementDate").value;

  const calc = calculateLoanTerms(principalVal, termVal, startVal);
  const tier = APP_CONFIG.weeklyRates[Number(termVal)];

  document.getElementById("previewRate").textContent = tier ? `${tier.ratePercent}%` : "-";
  document.getElementById("previewInterest").textContent = calc ? formatZMW(calc.interest) : "K0.00";
  document.getElementById("previewTotal").textContent = calc ? formatZMW(calc.totalDue) : "K0.00";
  document.getElementById("previewDueDate").textContent = calc && calc.dueDateIso ? calc.dueDateIso : "-";
}

function handleFormSubmit(e) {
  e.preventDefault();

  const fullName = document.getElementById("fullName").value.trim();
  const studentNumber = document.getElementById("studentNumber").value.trim();
  const phone = document.getElementById("phone").value.trim();
  const roomNumber = document.getElementById("roomNumber").value.trim();
  const sponsorshipStatus = document.getElementById("sponsorshipStatus").value;
  const yearOfStudy = document.getElementById("yearOfStudy").value;
  const principalVal = document.getElementById("principal").value;
  const termVal = document.getElementById("termWeeks").value;
  const disbursementDate = document.getElementById("disbursementDate").value;

  const calc = calculateLoanTerms(principalVal, termVal, disbursementDate);
  if (!calc) {
    alert("Enter a valid positive principal amount, weekly term, and start date.");
    return;
  }

  const loanId = `LN-${Math.floor(100000 + Math.random() * 900000)}`;
  const newLoan = {
    loanId,
    fullName,
    studentNumber,
    phone,
    roomNumber,
    sponsorshipStatus,
    yearOfStudy,
    principal: calc.principal,
    termWeeks: calc.termWeeks,
    ratePercent: calc.ratePercent,
    interest: calc.interest,
    totalDue: calc.totalDue,
    amountPaid: 0,
    balance: calc.totalDue,
    appliedAt: new Date().toISOString(),
    disbursementDate,
    dueDate: calc.dueDateIso
  };

  loans.unshift(newLoan);
  saveLoans();
  renderStats();
  renderTable();
  renderBorrowerHistory(studentNumber || fullName);

  e.target.reset();
  setDefaultStartDate();
  updatePreview();
}

function handleTableClick(e) {
  const btn = e.target.closest("[data-pay-id]");
  if (!btn) return;

  const loanId = btn.getAttribute("data-pay-id");
  const loan = loans.find((item) => item.loanId === loanId);
  if (!loan) return;

  const currentBalance = roundToCents(loan.balance);
  const input = prompt(
    `Record repayment for ${loan.fullName} (${loan.loanId}). Remaining balance: ${formatZMW(currentBalance)}. Enter amount in ZMW:`
  );
  if (input === null) return;

  const payment = roundToCents(Number(input));
  if (!Number.isFinite(payment) || payment <= 0) {
    alert("Enter a valid payment amount greater than 0.");
    return;
  }
  if (payment > currentBalance) {
    alert(`Payment cannot exceed remaining balance (${formatZMW(currentBalance)}).`);
    return;
  }

  loan.amountPaid = roundToCents(Number(loan.amountPaid || 0) + payment);
  loan.balance = roundToCents(currentBalance - payment);

  saveLoans();
  renderStats();
  renderTable();
  renderBorrowerHistory(loan.studentNumber || loan.fullName);
}

function exportCsv() {
  const headers = [
    "loan_id",
    "full_name",
    "student_number",
    "phone",
    "room_number",
    "sponsorship_status",
    "year_of_study",
    "principal_zmw",
    "term_weeks",
    "rate_percent",
    "interest_zmw",
    "total_due_zmw",
    "amount_paid_zmw",
    "balance_zmw",
    "applied_at",
    "disbursement_date",
    "due_date",
    "status"
  ];

  const rows = loans.map((loan) => {
    const status = computeStatus(loan);
    return [
      loan.loanId,
      loan.fullName,
      loan.studentNumber,
      loan.phone,
      loan.roomNumber,
      loan.sponsorshipStatus,
      loan.yearOfStudy,
      loan.principal,
      loan.termWeeks,
      loan.ratePercent,
      loan.interest,
      loan.totalDue,
      loan.amountPaid,
      loan.balance,
      loan.appliedAt || "",
      loan.disbursementDate,
      loan.dueDate,
      status
    ];
  });

  const csvContent = [headers, ...rows]
    .map((row) =>
      row
        .map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`)
        .join(",")
    )
    .join("\n");

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `weekly-loans-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function setDefaultStartDate() {
  const dateInput = document.getElementById("disbursementDate");
  if (!dateInput.value) {
    const now = new Date();
    const localDate = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    dateInput.value = localDate.toISOString().slice(0, 10);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  loadLoans();
  setDefaultStartDate();
  updatePreview();
  renderStats();
  renderTable();
  renderBorrowerHistory();

  document.getElementById("principal").addEventListener("input", updatePreview);
  document.getElementById("termWeeks").addEventListener("change", updatePreview);
  document.getElementById("disbursementDate").addEventListener("change", updatePreview);
  document.getElementById("loanForm").addEventListener("submit", handleFormSubmit);
  document.getElementById("loanTableBody").addEventListener("click", handleTableClick);
  document.getElementById("searchInput").addEventListener("input", renderTable);
  document.getElementById("statusFilter").addEventListener("change", renderTable);
  document.getElementById("borrowerHistorySelect").addEventListener("change", () => renderBorrowerHistory());
  document.getElementById("exportCsvBtn").addEventListener("click", exportCsv);

  setInterval(tickTimers, 1000);
});
