const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const headers = {
  Borrowers: ["student_number", "google_subject", "google_email", "full_name", "phone", "room_number", "sponsorship_status", "year_of_study"],
  Loans: ["loan_id", "student_number", "applied_at_utc", "principal_zmw", "term_weeks", "rate_percent", "interest_zmw", "total_due_zmw", "status", "approved_at_utc", "approved_by_subject", "due_at_utc", "rejected_at_utc", "rejected_by_subject", "amount_paid_zmw", "balance_zmw"],
  Repayments: ["payment_id", "loan_id", "paid_at_utc", "amount_zmw", "recorded_by_subject"],
  Collateral: ["loan_id", "collateral_name", "collateral_type", "estimated_value_zmw", "image_number", "object_path", "file_name", "mime_type", "size_bytes"],
  Admins: ["google_subject", "google_email", "display_name", "active"]
};

class Sheet {
  constructor(name) {
    this.data = [[...headers[name]]];
    this.minimumLastRow = 0;
    this.maxRows = 1000;
    this.formats = new Map();
  }
  getLastRow() {
    return Math.max(this.data.length, this.minimumLastRow);
  }
  getMaxRows() {
    return this.maxRows;
  }
  insertRowsAfter(row, count) {
    assert.equal(row, this.maxRows);
    this.maxRows += count;
  }
  getRange(row, col, height = 1, width = 1) {
    return {
      getValue: () => (this.data[row - 1] || [])[col - 1] ?? "",
      getValues: () => Array.from({ length: height }, (_, r) =>
        Array.from({ length: width }, (_, c) => (this.data[row + r - 1] || [])[col + c - 1] ?? "")),
      setNumberFormat: (format) => { this.formats.set(`${row}:${col}`, format); },
      setValues: (values) => {
        for (let r = 0; r < height; r++) {
          this.data[row + r - 1] ||= [];
          for (let c = 0; c < width; c++) {
            const value = values[r][c];
            const isNumericText = typeof value === "string" && /^\d+$/.test(value);
            this.data[row + r - 1][col + c - 1] =
              isNumericText && this.formats.get(`${row + r}:${col + c}`) !== "@" ? Number(value) : value;
          }
        }
      }
    };
  }
}

function setup() {
  const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicKey = { ...pair.publicKey.export({ format: "jwk" }), kid: "test-key", alg: "RS256", use: "sig" };
  const sheets = Object.fromEntries(Object.keys(headers).map((name) => [name, new Sheet(name)]));
  let selectedRow = 2;
  let promptValue = "";
  let confirmRepayment = true;
  let beforeConfirm = null;
  const alerts = [];
  const ui = {
    ButtonSet: { YES_NO: "YES_NO", OK_CANCEL: "OK_CANCEL" }, Button: { YES: "YES", OK: "OK" },
    prompt: () => ({ getSelectedButton: () => "OK", getResponseText: () => promptValue }),
    alert: (...args) => {
      alerts.push(args);
      if (args[0] === "Confirm repayment") {
        if (beforeConfirm) beforeConfirm();
        return confirmRepayment ? "YES" : "NO";
      }
      return "YES";
    },
    createMenu: () => ({ addItem() { return this; }, addToUi() {} })
  };
  sheets.Loans.getName = () => "Loans";
  sheets.Loans.getActiveRange = () => ({ getRow: () => selectedRow, getNumRows: () => 1 });
  const spreadsheet = { getSheetByName: (name) => sheets[name], getActiveSheet: () => sheets.Loans };
  sheets.Admins.data.push(["100", "admin@example.test", "Admin", true]);
  sheets.Borrowers.data.push(["S1", "200", "one@example.test", "One", "123", "A", "Self", "Year 1"]);
  sheets.Borrowers.data.push(["S2", "300", "two@example.test", "Two", "456", "B", "Self", "Year 2"]);
  let certs = { keys: [publicKey] };
  let supabaseUsers = {};
  const context = {
    ContentService: {
      MimeType: { JSON: "json" },
      createTextOutput: (text) => ({ setMimeType() { return text; } })
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => ({ GOOGLE_CLIENT_ID: "client-id", SPREADSHEET_ID: "sheet-id", SUPABASE_URL: "https://rzjoepbiqciwlrrdosdy.supabase.co", SUPABASE_PUBLISHABLE_KEY: "public-key" })[key] }) },
    SpreadsheetApp: { openById: () => spreadsheet, getActiveSpreadsheet: () => spreadsheet, getUi: () => ui, flush() {} },
    UrlFetchApp: { fetch: (url, options) => {
      if (url.endsWith("/auth/v1/user")) {
        assert.equal(options.headers.apikey, "public-key");
        const user = supabaseUsers[options.headers.Authorization];
        return { getResponseCode: () => user ? 200 : 401, getContentText: () => JSON.stringify(user) };
      }
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(certs) };
    } },
    LockService: {
      getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }),
      getDocumentLock: () => ({ tryLock: () => true, releaseLock() {} })
    },
    Session: { getActiveUser: () => ({ getEmail: () => "admin@example.test" }) },
    Utilities: { getUuid: () => crypto.randomUUID() },
    console
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../dist/Backend.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../dist/Code.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../sheets/LoanDecisions.js"), "utf8"), context);
  function token(subject, overrides = {}, headerOverrides = {}) {
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const header = encode({ alg: "RS256", kid: "test-key", ...headerOverrides });
    const payload = encode({ iss: "https://accounts.google.com", aud: "client-id", exp: Math.floor(Date.now() / 1000) + 3600, sub: subject, ...overrides });
    const signature = crypto.sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), pair.privateKey).toString("base64url");
    return `${header}.${payload}.${signature}`;
  }
  function call(credential, action, data = {}) {
    let request = { credential, action, ...data };
    if (action === "applyAuthenticated" && data.identityProvider === "supabase" && request.workflowVersion === undefined) {
      const userId = (supabaseUsers[request.credential] || supabaseUsers["Bearer " + request.credential] || {}).id || "00000000-0000-4000-8000-000000000000";
      request = {
        ...request,
        workflowVersion: 4,
        collateral: request.collateral || {
          name: "Test collateral", type: "Equipment", estimatedValue: 1000,
          photos: [{
            path: `${userId}/${request.requestId}/1-00000000-0000-4000-8000-000000000000.jpg`,
            fileName: "collateral.jpg", mimeType: "image/jpeg", sizeBytes: 1024
          }]
        }
      };
    }
    return JSON.parse(context.doPost({ postData: { contents: JSON.stringify(request) } }));
  }
  supabaseUsers["Bearer application-user"] = { id: crypto.randomUUID(), aud: "authenticated", email_confirmed_at: "2026-01-01" };
  function apply(data) {
    return call("application-user", "applyAuthenticated", { identityProvider: "supabase", googleEmail: "student@example.test", ...data });
  }
  function decide(row, action) {
    selectedRow = row;
    alerts.length = 0;
    context[action === "approve" ? "confirmSelectedLoan" : "declineSelectedLoan"]();
    return alerts;
  }
  function repay(row, amount, options = {}) {
    selectedRow = row;
    promptValue = amount;
    confirmRepayment = options.confirm !== false;
    beforeConfirm = options.beforeConfirm || null;
    alerts.length = 0;
    context.recordSelectedRepayment();
    return alerts;
  }
  return { sheets, token, call, apply, decide, repay, verifySetup: () => context.verifySetup(), setCerts: (value) => { certs = value; },
    addSupabaseUser: (credential, id, confirmed = true) => { supabaseUsers["Bearer " + credential] = { id, aud: "authenticated", email_confirmed_at: confirmed ? "2026-01-01" : null }; } };
}

test("Supabase applications bind only authenticated accounts and isolate loan history", () => {
  const { call, sheets, addSupabaseUser, decide, repay } = setup();
  addSupabaseUser("one", crypto.randomUUID());
  addSupabaseUser("two", crypto.randomUUID());
  addSupabaseUser("unconfirmed", crypto.randomUUID(), false);
  const request = {
    identityProvider: "supabase", requestId: crypto.randomUUID(), studentNumber: "NEW-ACCOUNT",
    fullName: "Test Student", googleEmail: "student@example.test", phone: "123", roomNumber: "A",
    sponsorshipStatus: "Self", yearOfStudy: "Year 1", principal: 100, termWeeks: 2
  };
  assert.equal(call("unconfirmed", "applyAuthenticated", { ...request, requestId: crypto.randomUUID(), studentNumber: "NEW-UNCONFIRMED" }).ok, true);
  assert.equal(call("bad", "listLoans", request).error, "UNAUTHENTICATED");
  assert.equal(call("one", "applyAuthenticated", { ...request, studentNumber: "S1" }).error, "STUDENT_EXISTS");
  const result = call("one", "applyAuthenticated", request);
  assert.equal(result.data.status, "Pending");
  assert.equal(call("one", "applyAuthenticated", request).data.loanId, result.data.loanId);
  assert.equal(sheets.Loans.data.length, 3);
  assert.equal(call("one", "applyAuthenticated", { ...request, principal: 200 }).error, "REQUEST_CONFLICT");
  assert.equal(call("one", "applyAuthenticated", { ...request, requestId: crypto.randomUUID(), phone: "999" }).error, "PROFILE_MISMATCH");
  assert.equal(call("two", "applyAuthenticated", { ...request, requestId: crypto.randomUUID() }).error, "STUDENT_EXISTS");
  assert.equal(call("one", "listLoans", { identityProvider: "supabase" }).data.length, 1);
  assert.equal(call("two", "listLoans", { identityProvider: "supabase" }).data.length, 0);
  assert.equal(call("one", "weeklyGrowth", { identityProvider: "supabase" }).error, "FORBIDDEN");
  decide(3, "approve");
  repay(3, "5.00");
  const approved = call("one", "listLoans", { identityProvider: "supabase" }).data[0];
  assert.equal(approved.status, "Approved");
  assert.equal(approved.balance, 120);
  assert.equal(Date.parse(approved.dueAt) - Date.parse(approved.approvedAt), 14 * 86400000);
  assert.equal(call("one", "applyAuthenticated", request).data.status, "Approved");
  assert.equal(call("one", "applyAuthenticated", { ...request, requestId: crypto.randomUUID() }).error, "ACTIVE_LOAN");
  repay(3, "120.00");
  const second = call("one", "applyAuthenticated", { ...request, requestId: crypto.randomUUID() });
  assert.equal(second.ok, true);
  assert.equal(call("one", "listLoans", { identityProvider: "supabase" }).data.length, 2);
});

test("collateral uploads are private, bounded, and stable across application retries", () => {
  const { call, sheets, addSupabaseUser } = setup();
  const userId = crypto.randomUUID();
  addSupabaseUser("collateral-user", userId);
  const requestId = crypto.randomUUID();
  const photoId = crypto.randomUUID();
  const request = {
    identityProvider: "supabase", workflowVersion: 4, requestId, studentNumber: "COLLATERAL-1",
    fullName: "Collateral Student", googleEmail: "collateral@example.test", phone: "123", roomNumber: "A",
    sponsorshipStatus: "Self", yearOfStudy: "Year 1", principal: 100, termWeeks: 2,
    collateral: {
      name: "Laptop", type: "Electronics", estimatedValue: 2500,
      photos: [{
        path: `${userId}/${requestId}/1-${photoId}.jpg`,
        fileName: "laptop.jpg",
        mimeType: "image/jpeg",
        sizeBytes: 1024
      }, {
        path: `${userId}/${requestId}/2-${photoId}.png`,
        fileName: "serial.png",
        mimeType: "image/png",
        sizeBytes: 2048
      }]
    }
  };

  assert.equal(call("collateral-user", "applyAuthenticated", request).ok, true);
  assert.deepEqual(sheets.Collateral.data[1], [
    requestId, "Laptop", "Electronics", 2500, 1,
    `${userId}/${requestId}/1-${photoId}.jpg`, "laptop.jpg", "image/jpeg", 1024
  ]);
  assert.equal(call("collateral-user", "applyAuthenticated", request).ok, true);
  assert.equal(sheets.Collateral.data.length, 3);
  sheets.Collateral.data.pop();
  assert.equal(call("collateral-user", "applyAuthenticated", request).ok, true);
  assert.equal(sheets.Collateral.data.length, 3);

  const conflict = {
    ...request,
    collateral: { ...request.collateral, photos: request.collateral.photos.map((photo, index) => index === 0 ? { ...photo, sizeBytes: 4096 } : photo) }
  };
  assert.equal(call("collateral-user", "applyAuthenticated", conflict).error, "REQUEST_CONFLICT");

  const invalidPath = {
    ...request,
    requestId: crypto.randomUUID(),
    collateral: { ...request.collateral, photos: [{ ...request.collateral.photos[0], path: `someone-else/${requestId}/1-${photoId}.jpg` }] }
  };
  assert.equal(call("collateral-user", "applyAuthenticated", invalidPath).error, "INVALID_INPUT");
  assert.equal(sheets.Loans.data.length, 2);
  assert.equal(call("collateral-user", "applyAuthenticated", { ...request, requestId: crypto.randomUUID(), collateral: { ...request.collateral, photos: [] } }).error, "INVALID_INPUT");
});

test("applications require an authenticated account and reject the old public endpoint", () => {
  const { call, sheets, addSupabaseUser } = setup();
  addSupabaseUser("unconfirmed", crypto.randomUUID(), false);
  const request = {
    requestId: crypto.randomUUID(), studentNumber: "NEW-ACCOUNT", fullName: "Test Student",
    googleEmail: "student@example.test", phone: "123", roomNumber: "A", sponsorshipStatus: "Self",
    yearOfStudy: "Year 1", principal: 100, termWeeks: 1
  };
  assert.equal(call("", "applyAnonymous", { ...request, workflowVersion: 3 }).error, "UNAUTHENTICATED");
  assert.equal(call("unconfirmed", "applyAuthenticated", { ...request, identityProvider: "supabase" }).ok, true);
  assert.equal(call("forged", "applyAuthenticated", { ...request, identityProvider: "supabase" }).error, "UNAUTHENTICATED");
  assert.equal(call("", "apply", request).error, "UNAUTHENTICATED");
  assert.equal(sheets.Borrowers.data.length, 4);
  assert.equal(sheets.Loans.data.length, 2);
});

test("an email match cannot claim an earlier guest application", () => {
  const { call, sheets, addSupabaseUser } = setup();
  addSupabaseUser("one", crypto.randomUUID());
  const guest = {
    requestId: crypto.randomUUID(), studentNumber: "GUEST-1", fullName: "Guest",
    googleEmail: "same@example.test", phone: "123", roomNumber: "A", sponsorshipStatus: "Self",
    yearOfStudy: "Year 1", principal: 100, termWeeks: 1
  };
  sheets.Borrowers.data.push(["GUEST-1", "application:old", guest.googleEmail, guest.fullName, guest.phone, guest.roomNumber, guest.sponsorshipStatus, guest.yearOfStudy]);
  assert.equal(call("one", "applyAuthenticated", { ...guest, identityProvider: "supabase", requestId: crypto.randomUUID() }).error, "STUDENT_EXISTS");
  assert.equal(call("one", "listLoans", { identityProvider: "supabase" }).data.length, 0);
});

test("setup verifies the spreadsheet schema", () => {
  const { verifySetup, sheets } = setup();
  assert.doesNotThrow(verifySetup);
  sheets.Loans.data[0][0] = "incorrect";
  assert.throws(verifySetup, /INVALID_SHEET/);
});

test("verifies signatures, issuer, audience, expiry and signing key", () => {
  const { call, token, setCerts } = setup();
  assert.equal(call(token("100"), "whoami").data.admin, true);
  const original = token("200").split(".");
  const forgedPayload = JSON.parse(Buffer.from(original[1], "base64url").toString());
  forgedPayload.sub = "100";
  const forged = [original[0], Buffer.from(JSON.stringify(forgedPayload)).toString("base64url"), original[2]].join(".");
  for (const bad of [
    forged,
    token("100", { aud: "wrong" }),
    token("100", { iss: "https://example.test" }),
    token("100", { exp: 1 }),
    token("100", {}, { alg: "none" }),
    token("100", {}, { kid: "unknown" }),
    token("100").replace(/.$/, "!")
  ]) assert.equal(call(bad, "whoami").error, "UNAUTHENTICATED");
  setCerts({ keys: [] });
  assert.equal(call(token("100"), "whoami").error, "UNAUTHENTICATED");
});

test("rejects ambiguous borrower mappings", () => {
  const { call, token, sheets } = setup();
  sheets.Borrowers.data.push(["S1", "400", "other@example.test", "Other", "123", "C", "Self", "Year 1"]);
  assert.equal(call(token("200"), "listLoans").error, "INVALID_SHEET");
});

test("authenticated applications remain pending and retries survive a later decision", () => {
  const { call, apply, sheets, token, decide, addSupabaseUser } = setup();
  const request = {
    requestId: crypto.randomUUID(), studentNumber: "NEW-1", fullName: "Test Student",
    phone: "123", roomNumber: "A", sponsorshipStatus: "Self", yearOfStudy: "Year 1",
    principal: 100, termWeeks: 2
  };
  const result = apply(request);
  assert.equal(result.ok, true);
  assert.equal(sheets.Borrowers.data[3][2], "student@example.test");
  assert.equal(result.data.totalDue, 125);
  const loan = sheets.Loans.data[1];
  assert.equal(result.data.status, "Pending");
  assert.equal(loan[8], "Pending");
  assert.equal(loan[11], "");
  assert.equal(apply(request).data.loanId, result.data.loanId);
  decide(2, "approve");
  assert.equal(apply(request).data.status, "Approved");
  assert.equal(Date.parse(loan[11]) - Date.parse(loan[9]), 14 * 86400000);
  assert.equal(sheets.Loans.data.length, 2);
  assert.equal(apply({ ...request, principal: 101 }).error, "REQUEST_CONFLICT");
  assert.equal(apply({ ...request, googleEmail: "different@example.test" }).error, "PROFILE_MISMATCH");
  assert.equal(apply({ ...request, requestId: crypto.randomUUID(), studentNumber: "S1" }).error, "STUDENT_EXISTS");
  addSupabaseUser("invalid-user", crypto.randomUUID());
  assert.equal(call("invalid-user", "applyAuthenticated", { ...request, identityProvider: "supabase", googleEmail: "student@example.test", requestId: crypto.randomUUID(), studentNumber: "NEW-2", fullName: "=IMPORTXML()" }).error, "INVALID_INPUT");
  assert.equal(call("", "listLoans").error, "UNAUTHENTICATED");
  assert.equal(call(token("200"), "listLoans").data.length, 0);
  assert.equal(call(token("100"), "weeklyGrowth").data[0].principal, 100);
});

test("authenticated applications reject missing or malformed email without writing", () => {
  const { apply, sheets } = setup();
  const request = {
    requestId: crypto.randomUUID(), studentNumber: "NEW-EMAIL", fullName: "Test Student",
    phone: "123", roomNumber: "A", sponsorshipStatus: "Self", yearOfStudy: "Year 1",
    principal: 100, termWeeks: 1
  };
  for (const googleEmail of ["", "invalid", "a@b", "=fake@example.test"]) {
    assert.equal(apply({ ...request, googleEmail }).error, "INVALID_INPUT");
  }
  assert.equal(sheets.Borrowers.data.length, 3);
  assert.equal(sheets.Loans.data.length, 1);
});

test("spreadsheet decisions reject duplicates and preserve declined application retries", () => {
  const { apply, sheets, decide } = setup();
  const request = {
    requestId: crypto.randomUUID(), studentNumber: "NEW-1", fullName: "Test Student",
    phone: "123", roomNumber: "A", sponsorshipStatus: "Self", yearOfStudy: "Year 1",
    principal: 100, termWeeks: 1
  };
  assert.equal(apply(request).data.status, "Pending");
  sheets.Loans.data.push([...sheets.Loans.data[1]]);
  assert.match(decide(2, "reject").at(-1)[0], /duplicated/);
  assert.equal(sheets.Loans.data[1][8], "Pending");
  sheets.Loans.data.pop();
  decide(2, "reject");
  assert.equal(sheets.Loans.data[1][8], "Rejected");
  assert.equal(sheets.Loans.data[1][11], "");
  assert.match(sheets.Loans.data[1][13], /^sheet-editor:/);
  assert.equal(apply(request).data.status, "Rejected");
  assert.match(decide(2, "approve").at(-1)[0], /Only an undecided/);
});

test("loan writes ignore formula-only rows and preserve borrower phone numbers", () => {
  const { call, apply, sheets, token } = setup();
  sheets.Loans.minimumLastRow = 1000;
  const request = {
    requestId: crypto.randomUUID(), studentNumber: "NEW-1", fullName: "Test Student",
    phone: "0960000111", roomNumber: "A", sponsorshipStatus: "Self", yearOfStudy: "Year 1",
    principal: 250, termWeeks: 1
  };
  assert.equal(apply(request).ok, true);
  assert.equal(sheets.Loans.data[1][0], request.requestId);
  assert.equal(sheets.Borrowers.data[3][4], request.phone);
  assert.equal(apply(request).ok, true);
  assert.equal(sheets.Loans.data[1][0], request.requestId);

  const profile = { studentNumber: "S3", subject: "400", email: "three@example.test", fullName: "Three", phone: "0977000111", roomNumber: "C", sponsorshipStatus: "Self", yearOfStudy: "Year 1" };
  assert.equal(call(token("100"), "linkBorrower", profile).ok, true);
  assert.equal(sheets.Borrowers.data[4][4], profile.phone);
});

test("loan writes preserve existing sparse rows and grow a full sheet", () => {
  const { apply, sheets } = setup();
  sheets.Loans.maxRows = 1001;
  sheets.Loans.data[1000] = ["existing-loan", "S1", "2026-01-01T00:00:00Z", 100, 1, 12, 12, 112, "Pending"];
  const request = {
    requestId: crypto.randomUUID(), studentNumber: "NEW-1", fullName: "Test Student",
    phone: "123", roomNumber: "A", sponsorshipStatus: "Self", yearOfStudy: "Year 1",
    principal: 250, termWeeks: 1
  };
  assert.equal(apply(request).ok, true);
  assert.equal(sheets.Loans.data[1000][0], "existing-loan");
  assert.equal(sheets.Loans.data[1001][0], request.requestId);
  assert.equal(sheets.Loans.maxRows, 1002);
});

test("loan writes refuse to overwrite a row with missing ID but other data", () => {
  const { apply, sheets } = setup();
  sheets.Loans.data.push(["", "unexpected data"]);
  const result = apply({
    requestId: crypto.randomUUID(), studentNumber: "NEW-1", fullName: "Test Student",
    phone: "123", roomNumber: "A", sponsorshipStatus: "Self", yearOfStudy: "Year 1",
    principal: 250, termWeeks: 1
  });
  assert.equal(result.error, "INVALID_SHEET");
  assert.equal(sheets.Loans.data[1][1], "unexpected data");
  assert.equal(sheets.Borrowers.data.length, 3);
});

test("borrower isolation, approvals, exact due timestamp, and spreadsheet repayments", () => {
  const { call, token, sheets, decide, repay } = setup();
  const admin = token("100");
  const first = token("200");
  const second = token("300");
  const outsider = token("400");
  const application = { principal: 100, termWeeks: 2, requestId: crypto.randomUUID() };
  const created = call(first, "apply", application);
  assert.equal(created.ok, true);
  const id = created.data.loanId;
  assert.equal(call(first, "apply", application).data.loanId, id);
  assert.equal(call(first, "apply", { ...application, principal: 101 }).error, "REQUEST_CONFLICT");
  assert.equal(sheets.Loans.data.length, 2);
  assert.equal(call(second, "listLoans").data.length, 0);
  assert.equal(call(outsider, "listLoans").error, "FORBIDDEN");
  assert.equal(call(first, "approve", { loanId: id }).error, "UNKNOWN_ACTION");
  assert.equal(call(admin, "repay", { loanId: id, amount: 1, requestId: crypto.randomUUID() }).error, "UNKNOWN_ACTION");
  assert.match(repay(2, "1").at(-1)[0], /only be recorded for confirmed loans/);
  decide(2, "approve");
  assert.match(decide(2, "approve").at(-1)[0], /Only an undecided/);
  const loan = call(first, "listLoans").data[0];
  assert.equal(Date.parse(loan.dueAt) - Date.parse(loan.approvedAt), 14 * 86400000);
  assert.equal(loan.totalDue, 125);
  assert.match(repay(2, "125.01").at(-1)[0], /exceeds/);
  assert.match(repay(2, "25", { confirm: false }).at(-1)[0], /Confirm repayment/);
  assert.equal(sheets.Repayments.data.length, 1);
  assert.match(repay(2, "25").at(-1)[0], /Repayment recorded/);
  assert.equal(sheets.Repayments.data[1][1], id);
  assert.equal(sheets.Repayments.data[1][3], 25);
  assert.equal(sheets.Repayments.data[1][4], "sheet-editor:admin@example.test");
  assert.equal(sheets.Repayments.data.length, 2);
  assert.equal(call(first, "listLoans").data[0].balance, 100);
  assert.match(repay(2, "100").at(-1)[0], /Repayment recorded/);
  assert.equal(call(first, "listLoans").data[0].status, "Paid");
  assert.match(repay(2, "1").at(-1)[0], /already fully paid/);
  assert.equal(sheets.Loans.data[1].length, 14);
});

test("admin-only linking, invalid inputs, rejection, and formula preservation", () => {
  const { call, token, sheets, decide, repay } = setup();
  const admin = token("100");
  const first = token("200");
  const profile = { studentNumber: "S3", subject: "400", email: "three@example.test", fullName: "Three", phone: "123", roomNumber: "C", sponsorshipStatus: "Self", yearOfStudy: "Year 1" };
  assert.equal(call(first, "linkBorrower", profile).error, "FORBIDDEN");
  assert.equal(call(admin, "linkBorrower", { ...profile, fullName: "=IMPORTXML()" }).error, "INVALID_INPUT");
  assert.equal(call(admin, "linkBorrower", profile).ok, true);
  assert.equal(call(admin, "linkBorrower", profile).error, "ALREADY_LINKED");
  assert.equal(call(first, "apply", { principal: 1.001, termWeeks: 2 }).error, "INVALID_INPUT");
  const id = call(first, "apply", { principal: 10, termWeeks: 1, requestId: crypto.randomUUID() }).data.loanId;
  decide(2, "reject");
  assert.equal(sheets.Loans.data[1][8], "Rejected");
  assert.match(repay(2, "1").at(-1)[0], /only be recorded for confirmed loans/);
  assert.equal(sheets.Loans.data[1].length, 14);
  assert.equal(call(first, "weeklyGrowth").error, "FORBIDDEN");
});

test("repayment rejects invalid amounts and changing or malformed ledgers", () => {
  const { call, token, sheets, decide, repay } = setup();
  const id = call(token("200"), "apply", { principal: 100, termWeeks: 1, requestId: crypto.randomUUID() }).data.loanId;
  decide(2, "approve");
  for (const amount of ["0", "-1", "1.001", "K1", "1e2"]) {
    assert.match(repay(2, amount).at(-1)[0], /not recorded/);
  }
  assert.equal(sheets.Repayments.data.length, 1);
  assert.match(repay(2, "10", { beforeConfirm: () => {
    sheets.Repayments.data.push([crypto.randomUUID(), id, new Date().toISOString(), 1, "100"]);
  } }).at(-1)[0], /balance changed/);
  assert.equal(sheets.Repayments.data.length, 2);
  sheets.Repayments.data.push([...sheets.Repayments.data[1]]);
  assert.match(repay(2, "10").at(-1)[0], /duplicate IDs/);
  assert.equal(sheets.Repayments.data.length, 3);
});

test("weekly growth includes empty weeks and excludes rejected applications", () => {
  const { call, token, sheets } = setup();
  sheets.Loans.data.push(["id-1", "S1", "2026-01-01T00:00:00.000Z", 100, 1, 12, 12, 112, "Approved", "2026-01-06T00:00:00.000Z", "100", "2026-01-13T00:00:00.000Z", "", ""]);
  sheets.Loans.data.push(["id-2", "S1", "2026-01-01T00:00:00.000Z", 50, 1, 12, 6, 56, "Rejected", "", "", "", "2026-01-01T00:00:00.000Z", "100"]);
  sheets.Repayments.data.push(["p1", "id-1", "2026-01-21T00:00:00.000Z", 20, "100"]);
  assert.deepEqual(call(token("100"), "weeklyGrowth").data, [
    { week: "2026-01-05", principal: 100, repayments: 0 },
    { week: "2026-01-12", principal: 0, repayments: 0 },
    { week: "2026-01-19", principal: 0, repayments: 20 }
  ]);
});
