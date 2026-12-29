const forge = require("node-forge");

const SCHEMA = {
  Borrowers: ["student_number", "google_subject", "google_email", "full_name", "phone", "room_number", "sponsorship_status", "year_of_study"],
  Loans: ["loan_id", "student_number", "applied_at_utc", "principal_zmw", "term_weeks", "rate_percent", "interest_zmw", "total_due_zmw", "status", "approved_at_utc", "approved_by_subject", "due_at_utc", "rejected_at_utc", "rejected_by_subject", "amount_paid_zmw", "balance_zmw"],
  Repayments: ["payment_id", "loan_id", "paid_at_utc", "amount_zmw", "recorded_by_subject"],
  Collateral: ["loan_id", "collateral_name", "collateral_type", "estimated_value_zmw", "image_number", "object_path", "file_name", "mime_type", "size_bytes"],
  Admins: ["google_subject", "google_email", "display_name", "active"]
};
const RATES = { 1: 12, 2: 25, 3: 30, 4: 40 };
const COLLATERAL_TYPES = { "image/jpeg": "jpg|jpeg", "image/png": "png", "image/webp": "webp" };
const CERT_URL = "https://www.googleapis.com/oauth2/v3/certs";

class RequestError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function fail(code) {
  throw new RequestError(code);
}

function jsonResponse(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function doPost(event) {
  try {
    if (!event || !event.postData || typeof event.postData.contents !== "string" || event.postData.contents.length > 20000) fail("INVALID_REQUEST");
    let request;
    try {
      request = JSON.parse(event.postData.contents);
    } catch (error) {
      fail("INVALID_REQUEST");
    }
    if (!request || typeof request !== "object" || Array.isArray(request)) fail("INVALID_REQUEST");
    const config = PropertiesService.getScriptProperties();
    const audience = config.getProperty("GOOGLE_CLIENT_ID");
    const sheetId = config.getProperty("SPREADSHEET_ID");
    if (!audience || !sheetId) fail("NOT_CONFIGURED");
    if (request.action === "applyAnonymous") {
      fail("UNAUTHENTICATED");
    }
    if (request.identityProvider === "supabase") {
      const identity = verifySupabaseIdentity(request.credential, config);
      const spreadsheet = SpreadsheetApp.openById(sheetId);
      if (request.action === "applyAuthenticated") {
        return jsonResponse({ ok: true, data: lockAndRun(() => applyAuthenticated(spreadsheet, identity, request)) });
      }
      const borrower = findBorrowerBySubject(spreadsheet, identity.sub);
      if (request.action === "whoami") {
        return jsonResponse({ ok: true, data: { borrower } });
      }
      if (request.action === "listLoans") {
        return jsonResponse({ ok: true, data: borrower
          ? loanObjects(spreadsheet).filter((loan) => loan.studentNumber === borrower.studentNumber) : [] });
      }
      fail("FORBIDDEN");
    }
    const identity = verifyIdentity(request.credential, audience);
    const spreadsheet = SpreadsheetApp.openById(sheetId);
    const admin = isAdmin(spreadsheet, identity.sub);
    const borrower = findBorrowerBySubject(spreadsheet, identity.sub);
    if (request.action === "whoami") {
      return jsonResponse({ ok: true, data: { subject: identity.sub, admin, borrower } });
    }
    if (!admin && !borrower) fail("FORBIDDEN");
    const result = dispatch(spreadsheet, identity, admin, borrower, request);
    return jsonResponse({ ok: true, data: result });
  } catch (error) {
    if (error instanceof RequestError) return jsonResponse({ ok: false, error: error.code });
    console.error("Backend request failed", error && error.message);
    return jsonResponse({ ok: false, error: "INTERNAL_ERROR" });
  }
}

function verifySupabaseIdentity(token, config) {
  const projectUrl = config.getProperty("SUPABASE_URL");
  const publicKey = config.getProperty("SUPABASE_PUBLISHABLE_KEY");
  if (projectUrl !== "https://rzjoepbiqciwlrrdosdy.supabase.co" || !publicKey) fail("NOT_CONFIGURED");
  if (typeof token !== "string" || token.length > 12000 || !/^[A-Za-z0-9._-]+$/.test(token)) fail("UNAUTHENTICATED");
  let response;
  try {
    response = UrlFetchApp.fetch(projectUrl + "/auth/v1/user", {
      headers: { apikey: publicKey, Authorization: "Bearer " + token },
      muteHttpExceptions: true
    });
  } catch (error) {
    fail("IDENTITY_PROVIDER_UNAVAILABLE");
  }
  const status = response.getResponseCode();
  if (status === 401 || status === 403) fail("UNAUTHENTICATED");
  if (status !== 200) fail("IDENTITY_PROVIDER_UNAVAILABLE");
  let user;
  try {
    user = JSON.parse(response.getContentText());
  } catch (error) {
    fail("IDENTITY_PROVIDER_UNAVAILABLE");
  }
  if (!user || typeof user.id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id) ||
      user.aud !== "authenticated") fail("UNAUTHENTICATED");
  return { sub: "supabase:" + user.id.toLowerCase() };
}

function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) fail("UNAUTHENTICATED");
  if (value.length % 4 === 1) fail("UNAUTHENTICATED");
  return forge.util.decode64(value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "="));
}

function parseTokenPart(value) {
  try {
    return JSON.parse(forge.util.decodeUtf8(decodeBase64Url(value)));
  } catch (error) {
    fail("UNAUTHENTICATED");
  }
}

function verifyIdentity(token, audience) {
  if (typeof token !== "string" || token.length > 12000) fail("UNAUTHENTICATED");
  const parts = token.split(".");
  if (parts.length !== 3) fail("UNAUTHENTICATED");
  const header = parseTokenPart(parts[0]);
  const payload = parseTokenPart(parts[1]);
  if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || !payload ||
      payload.aud !== audience || !["accounts.google.com", "https://accounts.google.com"].includes(payload.iss) ||
      !Number.isInteger(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000) ||
      typeof payload.sub !== "string" || !/^[0-9]{1,255}$/.test(payload.sub)) fail("UNAUTHENTICATED");
  const response = UrlFetchApp.fetch(CERT_URL, { muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) fail("IDENTITY_PROVIDER_UNAVAILABLE");
  let keys;
  try {
    keys = JSON.parse(response.getContentText()).keys;
  } catch (error) {
    fail("IDENTITY_PROVIDER_UNAVAILABLE");
  }
  if (!Array.isArray(keys)) fail("IDENTITY_PROVIDER_UNAVAILABLE");
  const matches = keys.filter((key) => key.kid === header.kid && key.kty === "RSA" && key.alg === "RS256" && key.use === "sig");
  if (matches.length !== 1) fail("UNAUTHENTICATED");
  let valid = false;
  try {
    const key = matches[0];
    const modulus = new forge.jsbn.BigInteger(forge.util.bytesToHex(decodeBase64Url(key.n)), 16);
    const exponent = new forge.jsbn.BigInteger(forge.util.bytesToHex(decodeBase64Url(key.e)), 16);
    const publicKey = forge.pki.rsa.setPublicKey(modulus, exponent);
    const digest = forge.md.sha256.create().update(parts[0] + "." + parts[1], "utf8").digest().bytes();
    valid = publicKey.verify(digest, decodeBase64Url(parts[2]));
  } catch (error) {
    fail("UNAUTHENTICATED");
  }
  if (!valid) fail("UNAUTHENTICATED");
  return { sub: payload.sub };
}

function sheetFor(spreadsheet, name) {
  const sheet = spreadsheet.getSheetByName(name);
  if (!sheet) fail("INVALID_SHEET");
  const headers = sheet.getRange(1, 1, 1, SCHEMA[name].length).getValues()[0];
  if (SCHEMA[name].some((header, i) => headers[i] !== header)) fail("INVALID_SHEET");
  return sheet;
}

function rows(spreadsheet, name) {
  const sheet = sheetFor(spreadsheet, name);
  const last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, SCHEMA[name].length).getValues()
    .map((values, i) => ({ values, row: i + 2 }))
    .filter((entry) => entry.values[0] !== "");
}

function sheetText(value) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) fail("INVALID_SHEET");
  return String(value);
}

function isAdmin(spreadsheet, subject) {
  const matches = rows(spreadsheet, "Admins").filter(({ values }) => sheetText(values[0]) === subject && (values[3] === true || values[3] === "TRUE"));
  if (matches.length > 1) fail("INVALID_SHEET");
  return matches.length === 1;
}

function findBorrowerBySubject(spreadsheet, subject) {
  const all = rows(spreadsheet, "Borrowers");
  const matches = all.filter(({ values }) => sheetText(values[1]) === subject);
  if (matches.length > 1) fail("INVALID_SHEET");
  if (!matches.length) return null;
  const student = sheetText(matches[0].values[0]);
  if (!student || all.filter(({ values }) => sheetText(values[0]) === student).length !== 1) fail("INVALID_SHEET");
  return borrowerObject(matches[0].values);
}

function borrowerObject(v) {
  return { studentNumber: sheetText(v[0]), googleEmail: String(v[2]), fullName: String(v[3]), phone: String(v[4]), roomNumber: String(v[5]), sponsorshipStatus: String(v[6]), yearOfStudy: String(v[7]) };
}

function requiredText(value, maxLength) {
  if (typeof value !== "string" || value.trim() !== value || !value || value.length > maxLength || /^[=+\-@]/.test(value)) fail("INVALID_INPUT");
  return value;
}

function identifier(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_-]{0,99}$/.test(value)) fail("INVALID_INPUT");
  return value;
}

function requestId(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) fail("INVALID_INPUT");
  return value;
}

function cents(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 ||
      value > 100000000 || Math.abs(value * 100 - Math.round(value * 100)) > 1e-7) fail("INVALID_INPUT");
  return Math.round(value * 100);
}

function collateralInput(request, subject) {
  const id = requestId(request.requestId);
  const userId = subject.startsWith("supabase:") ? subject.slice(9) : "";
  const collateral = request.collateral;
  if (!collateral || typeof collateral !== "object" || Array.isArray(collateral) ||
      !userId || !/^[0-9a-f-]{36}$/i.test(userId) ||
      !Array.isArray(collateral.photos) || collateral.photos.length < 1 || collateral.photos.length > 3) {
    fail("INVALID_INPUT");
  }
  const value = cents(collateral.estimatedValue);
  const name = requiredText(collateral.name, 100);
  const type = requiredText(collateral.type, 100);
  const photos = collateral.photos.map((photo, index) => {
    if (!photo || typeof photo !== "object" || Array.isArray(photo)) fail("INVALID_INPUT");
    const mimeType = photo.mimeType;
    const fileName = requiredText(photo.fileName, 255);
    const path = requiredText(photo.path, 500);
    const size = photo.sizeBytes;
    if (!Object.prototype.hasOwnProperty.call(COLLATERAL_TYPES, mimeType) ||
        !Number.isInteger(size) || size < 1 || size > 2 * 1024 * 1024 ||
        !new RegExp(`^${userId}/${id}/${index + 1}-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.(?:${COLLATERAL_TYPES[mimeType]})$`, "i").test(path)) {
      fail("INVALID_INPUT");
    }
    return [id, name, type, value / 100, index + 1, path, fileName, mimeType, size];
  });
  return { rows: photos };
}

function lockAndRun(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) fail("BUSY");
  try {
    const result = fn();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

function nextAppendRow(sheet, width) {
  const lastRow = sheet.getLastRow();
  const ids = sheet.getRange(1, 1, lastRow, 1).getValues();
  let row = lastRow + 1;
  while (row > 2 && ids[row - 2][0] === "") row--;
  if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), row - sheet.getMaxRows());
  if (sheet.getRange(row, 1, 1, width).getValues()[0].some((value) => value !== "")) fail("INVALID_SHEET");
  return row;
}

function appendRow(sheet, values, textColumns) {
  const row = nextAppendRow(sheet, values.length);
  textColumns.forEach((column) => sheet.getRange(row, column).setNumberFormat("@"));
  sheet.getRange(row, 1, 1, values.length).setValues([values]);
}

function ensureCollateralMatches(spreadsheet, loanId, collateral) {
  if (!collateral) return;
  const stored = rows(spreadsheet, "Collateral")
    .filter(({ values }) => sheetText(values[0]) === loanId)
    .map(({ values }) => values.map((value) => typeof value === "number" ? Number(value) : String(value)));
  const expected = collateral ? collateral.rows.map((row) => row.map((value) => typeof value === "number" ? Number(value) : String(value))) : [];
  if (stored.length > expected.length ||
      stored.some((row, index) => JSON.stringify(row) !== JSON.stringify(expected[index]))) {
    fail("REQUEST_CONFLICT");
  }
  const sheet = sheetFor(spreadsheet, "Collateral");
  collateral.rows.slice(stored.length).forEach((row) => appendRow(sheet, row, [1, 2, 3, 6, 7, 8, 9]));
}

function loanObjects(spreadsheet) {
  const payments = new Map();
  rows(spreadsheet, "Repayments").forEach(({ values }) => {
    const id = String(values[1]);
    const amount = cents(Number(values[3]));
    payments.set(id, (payments.get(id) || 0) + amount);
  });
  return rows(spreadsheet, "Loans").map(({ values: v }) => {
    const total = cents(Number(v[7]));
    const paid = payments.get(String(v[0])) || 0;
    if (paid > total) fail("INVALID_SHEET");
    let status = String(v[8]);
    if (status === "Approved" && paid === total) status = "Paid";
    else if (status === "Approved" && v[11] && Date.parse(v[11]) <= Date.now()) status = "Overdue";
    return {
      loanId: String(v[0]), studentNumber: sheetText(v[1]), appliedAt: String(v[2]),
      principal: Number(v[3]), termWeeks: Number(v[4]), ratePercent: Number(v[5]),
      interest: Number(v[6]), totalDue: total / 100, status,
      approvedAt: String(v[9] || ""), dueAt: String(v[11] || ""),
      rejectedAt: String(v[12] || ""), amountPaid: paid / 100, balance: (total - paid) / 100
    };
  });
}

function rejectActiveLoan(spreadsheet, studentNumber) {
  const active = loanObjects(spreadsheet).find((loan) =>
    loan.studentNumber === studentNumber &&
    ["Approved", "Overdue"].includes(loan.status) &&
    loan.balance > 0
  );
  if (active) fail("ACTIVE_LOAN");
}

function dispatch(spreadsheet, identity, admin, borrower, request) {
  switch (request.action) {
    case "listLoans": {
      const loans = loanObjects(spreadsheet);
      return admin ? loans : loans.filter((loan) => loan.studentNumber === borrower.studentNumber);
    }
    case "apply":
      if (!borrower) fail("FORBIDDEN");
      return lockAndRun(() => applyLoan(spreadsheet, borrower, request));
    case "linkBorrower":
      if (!admin) fail("FORBIDDEN");
      return lockAndRun(() => linkBorrower(spreadsheet, request));
    case "weeklyGrowth":
      if (!admin) fail("FORBIDDEN");
      return weeklyGrowth(spreadsheet);
    default:
      fail("UNKNOWN_ACTION");
  }
}

function applyLoan(spreadsheet, borrower, request, collateral = null) {
  const principal = cents(request.principal);
  const term = request.termWeeks;
  if (!Number.isInteger(term) || !Object.prototype.hasOwnProperty.call(RATES, term)) fail("INVALID_INPUT");
  const id = requestId(request.requestId);
  const existing = rows(spreadsheet, "Loans").filter(({ values }) => String(values[0]) === id);
  if (existing.length) {
    if (existing.length !== 1 || sheetText(existing[0].values[1]) !== borrower.studentNumber ||
        cents(Number(existing[0].values[3])) !== principal || Number(existing[0].values[4]) !== term) fail("REQUEST_CONFLICT");
    ensureCollateralMatches(spreadsheet, id, collateral);
    return { loanId: id };
  }
  rejectActiveLoan(spreadsheet, borrower.studentNumber);
  const interest = Math.round(principal * RATES[term] / 100);
  const now = new Date().toISOString();
  const row = [id, borrower.studentNumber, now, principal / 100, term, RATES[term], interest / 100, (principal + interest) / 100, "Pending", "", "", "", "", ""];
  appendRow(sheetFor(spreadsheet, "Loans"), row, [1, 2, 3]);
  ensureCollateralMatches(spreadsheet, id, collateral);
  return { loanId: id };
}

function createBorrowerApplication(spreadsheet, request, subject, collateral) {
  const id = requestId(request.requestId);
  const student = identifier(request.studentNumber);
  const email = requiredText(request.googleEmail, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("INVALID_INPUT");
  const profile = [
    student, subject, email, requiredText(request.fullName, 200),
    requiredText(request.phone, 50), requiredText(request.roomNumber, 100),
    requiredText(request.sponsorshipStatus, 100), requiredText(request.yearOfStudy, 50)
  ];
  const principal = cents(request.principal);
  const term = request.termWeeks;
  if (!Number.isInteger(term) || !Object.prototype.hasOwnProperty.call(RATES, term)) fail("INVALID_INPUT");
  const borrowers = rows(spreadsheet, "Borrowers").filter(({ values }) => sheetText(values[0]) === student);
  if (borrowers.length > 1) fail("INVALID_SHEET");
  if (borrowers.length && profile.some((value, i) => sheetText(borrowers[0].values[i]) !== value)) fail("STUDENT_EXISTS");
  const existing = rows(spreadsheet, "Loans").filter(({ values }) => String(values[0]) === id);
  if (existing.length) {
    const loan = existing[0].values;
    if (!borrowers.length || existing.length !== 1 || sheetText(loan[1]) !== student ||
        cents(Number(loan[3])) !== principal || Number(loan[4]) !== term ||
        !["Pending", "Approved", "Rejected"].includes(loan[8])) fail("REQUEST_CONFLICT");
    ensureCollateralMatches(spreadsheet, id, collateral);
    return { loanId: id, totalDue: Number(loan[7]), status: loan[8], dueAt: String(loan[11] || "") };
  }
  rejectActiveLoan(spreadsheet, student);
  const loanSheet = sheetFor(spreadsheet, "Loans");
  nextAppendRow(loanSheet, 14);
  if (!borrowers.length) appendRow(sheetFor(spreadsheet, "Borrowers"), profile, [1, 2, 3, 5]);
  const interest = Math.round(principal * RATES[term] / 100);
  const timestamp = new Date().toISOString();
  appendRow(loanSheet, [
    id, student, timestamp, principal / 100, term, RATES[term], interest / 100,
    (principal + interest) / 100, "Pending", "", "", "", "", ""
  ], [1, 2, 3]);
  ensureCollateralMatches(spreadsheet, id, collateral);
  return { loanId: id, totalDue: (principal + interest) / 100, status: "Pending", dueAt: "" };
}

function applyAuthenticated(spreadsheet, identity, request) {
  const collateral = collateralInput(request, identity.sub);
  const borrower = findBorrowerBySubject(spreadsheet, identity.sub);
  if (!borrower) return createBorrowerApplication(spreadsheet, request, identity.sub, collateral);
  if (identifier(request.studentNumber) !== borrower.studentNumber) fail("STUDENT_EXISTS");
  if (["googleEmail", "fullName", "phone", "roomNumber", "sponsorshipStatus", "yearOfStudy"]
    .some((key) => request[key] !== borrower[key])) fail("PROFILE_MISMATCH");
  const result = applyLoan(spreadsheet, borrower, request, collateral);
  const loan = loanObjects(spreadsheet).find((item) => item.loanId === result.loanId);
  if (!loan) fail("INVALID_SHEET");
  return { loanId: loan.loanId, totalDue: loan.totalDue, status: loan.status, dueAt: loan.dueAt };
}

function linkBorrower(spreadsheet, request) {
  const student = identifier(request.studentNumber);
  const subject = requiredText(request.subject, 255);
  if (!/^[0-9]+$/.test(subject)) fail("INVALID_INPUT");
  const email = requiredText(request.email, 254);
  const fullName = requiredText(request.fullName, 200);
  const phone = requiredText(request.phone, 50);
  const room = requiredText(request.roomNumber, 100);
  const sponsorship = requiredText(request.sponsorshipStatus, 100);
  const year = requiredText(request.yearOfStudy, 50);
  const existing = rows(spreadsheet, "Borrowers");
  if (existing.some(({ values }) => sheetText(values[0]) === student || sheetText(values[1]) === subject)) fail("ALREADY_LINKED");
  appendRow(sheetFor(spreadsheet, "Borrowers"), [student, subject, email, fullName, phone, room, sponsorship, year], [1, 2, 5]);
  return { studentNumber: student };
}

function monday(date) {
  const value = new Date(date);
  if (Number.isNaN(value.getTime())) fail("INVALID_SHEET");
  const day = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return day.toISOString().slice(0, 10);
}

function weeklyGrowth(spreadsheet) {
  const byWeek = new Map();
  const add = (date, field, amount) => {
    const week = monday(date);
    if (!byWeek.has(week)) byWeek.set(week, { week, principalCents: 0, repaymentsCents: 0 });
    byWeek.get(week)[field] += cents(Number(amount));
  };
  rows(spreadsheet, "Loans").forEach(({ values }) => {
    if (values[9]) add(values[9], "principalCents", values[3]);
  });
  rows(spreadsheet, "Repayments").forEach(({ values }) => add(values[2], "repaymentsCents", values[3]));
  const weeks = [...byWeek.keys()].sort();
  if (!weeks.length) return [];
  const result = [];
  for (let date = new Date(weeks[0] + "T00:00:00Z"); date.toISOString().slice(0, 10) <= weeks[weeks.length - 1]; date.setUTCDate(date.getUTCDate() + 7)) {
    const week = date.toISOString().slice(0, 10);
    const values = byWeek.get(week) || { principalCents: 0, repaymentsCents: 0 };
    result.push({ week, principal: values.principalCents / 100, repayments: values.repaymentsCents / 100 });
  }
  return result;
}

function verifySetup() {
  const config = PropertiesService.getScriptProperties();
  const audience = config.getProperty("GOOGLE_CLIENT_ID");
  const sheetId = config.getProperty("SPREADSHEET_ID");
  if (!audience || !sheetId) fail("NOT_CONFIGURED");
  const spreadsheet = SpreadsheetApp.openById(sheetId);
  Object.keys(SCHEMA).forEach((name) => sheetFor(spreadsheet, name));
  const response = UrlFetchApp.fetch(CERT_URL, { muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) fail("IDENTITY_PROVIDER_UNAVAILABLE");
  console.log("Configuration and spreadsheet headers verified.");
}

module.exports = { doPost, verifyIdentity, verifySetup };
