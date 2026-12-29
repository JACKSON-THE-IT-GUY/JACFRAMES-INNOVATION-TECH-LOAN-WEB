const LOAN_DECISION_HEADERS = [
  "loan_id", "student_number", "applied_at_utc", "principal_zmw", "term_weeks",
  "rate_percent", "interest_zmw", "total_due_zmw", "status", "approved_at_utc",
  "approved_by_subject", "due_at_utc", "rejected_at_utc", "rejected_by_subject"
];
const REPAYMENT_HEADERS = ["payment_id", "loan_id", "paid_at_utc", "amount_zmw", "recorded_by_subject"];

function onOpen() {
  SpreadsheetApp.getUi().createMenu("Loan decisions")
    .addItem("Confirm selected loan", "confirmSelectedLoan")
    .addItem("Decline selected loan", "declineSelectedLoan")
    .addItem("Record repayment for selected loan", "recordSelectedRepayment")
    .addToUi();
}

function repaymentCents(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 ||
      value > 100000000 || Math.abs(value * 100 - Math.round(value * 100)) > 1e-7) {
    throw new Error("An amount is invalid. Check the loan and repayment records.");
  }
  return Math.round(value * 100);
}

function repaymentSnapshot(spreadsheet, sheet, row, id) {
  const headers = sheet.getRange(1, 1, 1, LOAN_DECISION_HEADERS.length).getValues()[0];
  if (LOAN_DECISION_HEADERS.some((header, i) => headers[i] !== header)) throw new Error("Loans sheet headers do not match the expected layout.");
  const values = sheet.getRange(row, 1, 1, LOAN_DECISION_HEADERS.length).getValues()[0];
  const ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  if (String(values[0]) !== id || ids.filter((entry) => String(entry[0]) === id).length !== 1) {
    throw new Error("The selected loan changed or its ID is duplicated. Refresh and try again.");
  }
  if (values[8] !== "Approved") throw new Error("Repayments can only be recorded for confirmed loans.");
  const total = repaymentCents(values[7]);
  const payments = spreadsheet.getSheetByName("Repayments");
  if (!payments || REPAYMENT_HEADERS.some((header, i) => payments.getRange(1, i + 1).getValue() !== header)) {
    throw new Error("Repayments sheet headers do not match the expected layout.");
  }
  const last = payments.getLastRow();
  const entries = last > 1 ? payments.getRange(2, 1, last - 1, REPAYMENT_HEADERS.length).getValues() : [];
  let paid = 0;
  const paymentIds = new Set();
  entries.forEach((entry) => {
    if (entry.every((value) => value === "")) return;
    if (!entry[0] || !entry[1] || !entry[2] || !entry[4] || paymentIds.has(String(entry[0]))) {
      throw new Error("Repayment records are incomplete or have duplicate IDs.");
    }
    paymentIds.add(String(entry[0]));
    const amount = repaymentCents(entry[3]);
    if (String(entry[1]) === id) paid += amount;
  });
  if (paid > total) throw new Error("Recorded repayments exceed the loan total. Check the ledger.");
  return { total, paid, payments };
}

function recordSelectedRepayment() {
  const ui = SpreadsheetApp.getUi();
  let paymentId = "";
  let writeAttempted = false;
  try {
    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = spreadsheet.getActiveSheet();
    const selected = sheet.getActiveRange();
    if (sheet.getName() !== "Loans" || !selected || selected.getRow() < 2 || selected.getNumRows() !== 1) {
      throw new Error("Select one loan row on the Loans sheet.");
    }
    const row = selected.getRow();
    const id = String(sheet.getRange(row, 1).getValue());
    if (!id) throw new Error("The selected row has no loan ID.");
    const initial = repaymentSnapshot(spreadsheet, sheet, row, id);
    const balance = initial.total - initial.paid;
    if (!balance) throw new Error("This loan is already fully paid.");
    const response = ui.prompt("Record repayment", `Loan ${id}\nOutstanding: K${(balance / 100).toFixed(2)}\nEnter the amount received in ZMW:`, ui.ButtonSet.OK_CANCEL);
    if (response.getSelectedButton() !== ui.Button.OK) return;
    const input = response.getResponseText().trim();
    if (!/^\d+(?:\.\d{1,2})?$/.test(input)) throw new Error("Enter a positive amount with at most two decimal places, without a currency symbol.");
    const amount = repaymentCents(Number(input));
    if (amount > balance) throw new Error("The repayment exceeds the outstanding balance.");
    const answer = ui.alert("Confirm repayment", `Record K${(amount / 100).toFixed(2)} received for loan ${id}?\nRemaining balance: K${((balance - amount) / 100).toFixed(2)}`, ui.ButtonSet.YES_NO);
    if (answer !== ui.Button.YES) return;

    const lock = LockService.getDocumentLock();
    if (!lock || !lock.tryLock(30000)) throw new Error("Another ledger action is in progress. Try again.");
    try {
      const current = repaymentSnapshot(spreadsheet, sheet, row, id);
      if (current.total !== initial.total || current.paid !== initial.paid) {
        throw new Error("The loan balance changed. Start again and review the current balance.");
      }
      const email = Session.getActiveUser().getEmail();
      if (!email) throw new Error("Google could not identify your account. The repayment was not recorded.");
      const payments = current.payments;
      const last = payments.getLastRow();
      const ids = payments.getRange(1, 1, last, 1).getValues();
      let destination = last + 1;
      while (destination > 2 && ids[destination - 2][0] === "") destination--;
      if (destination > payments.getMaxRows()) payments.insertRowsAfter(payments.getMaxRows(), destination - payments.getMaxRows());
      if (payments.getRange(destination, 1, 1, REPAYMENT_HEADERS.length).getValues()[0].some((value) => value !== "")) {
        throw new Error("The next repayment row is not empty. Check the Repayments sheet.");
      }
      paymentId = Utilities.getUuid();
      [1, 2, 3, 5].forEach((column) => payments.getRange(destination, column).setNumberFormat("@"));
      writeAttempted = true;
      payments.getRange(destination, 1, 1, 5).setValues([[paymentId, id, new Date().toISOString(), amount / 100, `sheet-editor:${email}`]]);
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
    ui.alert(`Repayment recorded. Reference: ${paymentId}\nRemaining balance: K${((balance - amount) / 100).toFixed(2)}`);
  } catch (error) {
    console.error("Repayment recording failed", error.message);
    ui.alert(writeAttempted
      ? `The result is uncertain. Check the Repayments sheet for reference ${paymentId} before retrying.`
      : `Repayment not recorded: ${error.message}`);
  }
}

function confirmSelectedLoan() {
  decideSelectedLoan("Approved");
}

function declineSelectedLoan() {
  decideSelectedLoan("Rejected");
}

function decideSelectedLoan(decision) {
  const ui = SpreadsheetApp.getUi();
  try {
    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = spreadsheet.getActiveSheet();
    const selected = sheet.getActiveRange();
    if (sheet.getName() !== "Loans" || !selected || selected.getRow() < 2 || selected.getNumRows() !== 1) {
      throw new Error("Select one loan row on the Loans sheet.");
    }
    const row = selected.getRow();
    const id = String(sheet.getRange(row, 1).getValue());
    if (!id) throw new Error("The selected row has no loan ID.");
    const answer = ui.alert("Confirm loan decision", `${decision === "Approved" ? "Confirm" : "Decline"} loan ${id}?`, ui.ButtonSet.YES_NO);
    if (answer !== ui.Button.YES) return;

    const lock = LockService.getDocumentLock();
    if (!lock || !lock.tryLock(30000)) throw new Error("Another decision is in progress. Try again.");
    try {
      const headers = sheet.getRange(1, 1, 1, LOAN_DECISION_HEADERS.length).getValues()[0];
      if (LOAN_DECISION_HEADERS.some((header, i) => headers[i] !== header)) throw new Error("Loans sheet headers do not match the expected layout.");
      const values = sheet.getRange(row, 1, 1, LOAN_DECISION_HEADERS.length).getValues()[0];
      const ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
      if (String(values[0]) !== id || ids.filter((entry) => String(entry[0]) === id).length !== 1) {
        throw new Error("The selected loan changed or its ID is duplicated. Refresh and try again.");
      }
      if (values[8] !== "Pending" || values.slice(9, 14).some((value) => value !== "")) {
        throw new Error("Only an undecided pending loan can be confirmed or declined.");
      }
      const term = Number(values[4]);
      if (!Number.isInteger(term) || term < 1 || term > 4) throw new Error("The loan term is invalid.");
      const email = Session.getActiveUser().getEmail();
      if (!email) throw new Error("Google could not identify your account. The decision was not recorded.");
      const now = new Date();
      const stamp = now.toISOString();
      const actor = `sheet-editor:${email}`;
      const update = decision === "Approved"
        ? ["Approved", stamp, actor, new Date(now.getTime() + term * 7 * 86400000).toISOString(), "", ""]
        : ["Rejected", "", "", "", stamp, actor];
      sheet.getRange(row, 10, 1, 5).setNumberFormat("@");
      sheet.getRange(row, 9, 1, 6).setValues([update]);
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
    ui.alert(`Loan ${id} ${decision === "Approved" ? "confirmed" : "declined"}.`);
  } catch (error) {
    console.error("Loan decision failed", error.message);
    ui.alert(`Loan decision failed: ${error.message}`);
  }
}
