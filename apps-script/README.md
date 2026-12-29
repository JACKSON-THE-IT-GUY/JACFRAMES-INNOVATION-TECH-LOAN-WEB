# Loan backend

This backend is separate from the browser-only demo. It must not be used for
real borrower information until it has been deployed to a test project,
verified with real Google sign-in and the actual spreadsheet, and independently
reviewed for security and operational suitability.

## Build and test

From this directory, run `npm ci`, `npm test`, and `npm run build`. The generated
`dist/Code.js` and `dist/Backend.js` are the Apps Script sources, including
the RSA verification dependency. Do not copy only `src/backend.js` into Apps Script. The tests use
mock Apps Script services and generated signing keys; they do not prove a live
deployment works.

`src/late-charges.js` is a tested calculation component only: it is not wired
into the backend, spreadsheet, or website. It applies the first 1% charge at
the end of the three-day grace period and each subsequent charge 24 hours
later, with no daily rounding. Repayments at a charge instant are applied
first; paying the displayed rounded balance settles the loan. It fails instead
of producing a balance if the period exceeds 36,500 charge days or amounts exceed the
supported integer range. The existing app still does not apply late charges.

## Configuration and deployment

1. Keep the spreadsheet private and restrict Apps Script editor access.
2. In the Apps Script project, set script properties `SPREADSHEET_ID` and
   `GOOGLE_CLIENT_ID`. The client ID must be the same web client ID used by
   Google Identity Services on the website. Do not put an OAuth client secret
   in the website or this repository. For Supabase accounts also set
   `SUPABASE_URL` to `https://rzjoepbiqciwlrrdosdy.supabase.co` and
   `SUPABASE_PUBLISHABLE_KEY` to the project's public publishable key. Never
   use the Supabase secret or service-role key. The server verifies each
   Supabase access token with that project's Auth user endpoint.
3. Copy both generated files in `dist/` into the project. Test the bundle and
   authorization against a separate test spreadsheet before deployment. The
   workbook must have the exact column headers defined in `src/backend.js`;
   Loans columns O and P are formulas and are never written by this backend.
   Run `verifySetup` in the Apps Script editor to authorize spreadsheet and
   external-request access and check the headers before testing the web app.
4. Configure the OAuth client with the website's exact JavaScript origin. The
   Pages origin is `https://jackson-the-it-guy.github.io` (without a path).
   Configure any local test origin separately and complete the OAuth consent
   screen setup.
5. To bootstrap, obtain the initial administrator's Google subject from their
   verified sign-in and enter it as **plain text** in `Admins.google_subject`,
   with `active` set to TRUE. Subjects are identifiers, not email addresses;
   never store long subjects as spreadsheet numbers. An unlinked user can call
   `whoami` to see their own verified subject. Email is informational and is
   not used for authorization.
6. Deploy a web app executing as its owner, with access configured to permit
   the intended website users. Loan applications require a verified account;
   the former public `applyAnonymous` action is rejected. Authentication alone
   does not prevent abuse or verify a student's identity. Email confirmation
   is disabled for the Supabase test flow to avoid delivery delays. Do not use this
   workflow for real loans before independent security, abuse, and operational
   review.

The separate `frontend/connected.html` account view calls this backend after
the deployed web-app URL is placed in `frontend/js/config.js` as `backendUrl`.
The current URL points to a test deployment; real Google sign-in and end-to-end
authorization still need verification. The local Supabase changes are not
deployed automatically. Publish `connected.html` as the Pages homepage and
include `auth.html` and the associated CSS and JavaScript when deploying.
`frontend/index.html` remains a separate local demo: its records are never
uploaded or migrated. Supabase persists the browser session until sign-out;
users should sign out on shared devices.

In Supabase Authentication settings, disable **Confirm email** for immediate
email/password sign-in. Configure the site's root and `auth.html` as Supabase
redirect URLs. Password recovery still returns to `auth.html`. Google is restricted to configured test users
while its OAuth consent screen is in testing. Apple sign-in remains disabled
until its provider is configured. Supabase's default email service has delivery
restrictions; verify password recovery with appropriate test accounts before
relying on it.

## Request contract

Send a JSON request via HTTPS POST with `Content-Type: text/plain;charset=utf-8`
and `action`. Google-authenticated actions require `credential` (a current
Google ID token); Supabase requests use the access-token contract below.
All application actions require a verified credential. Responses are JSON
objects: `{ok:true,data:...}` or `{ok:false,error:"..."}`. Never log,
share, or persist the credential in the browser or a URL. An expired token must
be replaced using Google sign-in.

* `whoami`: returns the verified subject, admin flag and own borrower profile.
* `listLoans`: returns all loans for admins; otherwise only the linked student's.
* `linkBorrower`: admin-only; fields `studentNumber`, `subject`, `email`,
  `fullName`, `phone`, `roomNumber`, `sponsorshipStatus`, `yearOfStudy`.
  Duplicate student numbers and Google subjects are rejected.
* `apply`: linked borrower only; fields `principal`, `termWeeks`, `requestId`.
  The server calculates the rate and starts the application as Pending.
* `applyAnonymous`: rejected with `UNAUTHENTICATED`, including for older
  clients. Previously recorded anonymous loans remain in the spreadsheet.
* `weeklyGrowth`: admin-only; returns Monday-start UTC weeks of approved
  principal and recorded repayments, including intervening zero-activity weeks.
  These figures are activity, not profit.

Supabase requests instead send `identityProvider: "supabase"` and an access
token as `credential`. `whoami` returns only that account's borrower, and
`listLoans` returns only that borrower's loans. `applyAuthenticated` accepts
`studentNumber`, `fullName`, `googleEmail`, `phone`, `roomNumber`,
`sponsorshipStatus`, `yearOfStudy`, `principal`, `termWeeks`, and `requestId`,
and requires `collateral` metadata for one to three successfully uploaded
private photos;
a new student is bound to the authenticated Supabase subject, never to the supplied
email. The loan is pending until a spreadsheet editor decides it; submitting
does not transfer money. Existing
student numbers, including earlier guest applications, cannot be claimed.
Returning applicants must use their existing profile details; contact an
administrator to update them. Supabase accounts never receive Google admin
privileges. A borrower cannot create a new application while any confirmed
loan still has an unpaid balance; the previous request remains safely
retryable with its original `requestId`. This workflow and email delivery require end-to-end testing before
deployment.

For `apply` and `applyAuthenticated`, generate a lowercase UUIDv4 `requestId` once per
operation and reuse it for retries, including after an uncertain network
outcome. A reused ID with different details is rejected. Approvals and
rejections cannot be applied twice.

## Spreadsheet decisions

Add `sheets/LoanDecisions.js` to the spreadsheet-bound Apps Script project and
reload the spreadsheet. Select one pending loan row on the Loans sheet and use
**Loan decisions > Confirm selected loan** or **Decline selected loan**.
The first use requires authorization. Confirmation sets a UTC due instant
exactly 7, 14, 21, or 28 days later; declining sets no due instant. Only
spreadsheet editors should have access. Decisions record the editor email as
`sheet-editor:<email>` in the existing decision-actor column; if Google does not
provide an email, the decision is refused. Existing approved loans are unchanged.
The frontend has no admin controls.

To record money already received, select a confirmed loan row and use
**Loan decisions > Record repayment for selected loan**. Enter the full or
partial amount and confirm it. Each payment is recorded in Repayments with a
reference and editor email; Loans formulas calculate the paid amount and
balance. The action does not transfer money. If the result is uncertain, check
the reference on Repayments before retrying. The API no longer records
repayments, so all scripted repayments use the spreadsheet's document lock.

Amounts are positive ZMW numbers with at most two decimal places. Backend writes
use a script lock; spreadsheet decisions and repayments use a document lock in
the bound project. These locks are independent. The backend no longer exposes
decision or repayment actions. Manual edits do not participate in either lock;
avoid editing records while the service is running, and keep backups and an
audit procedure.
New records are appended after the last populated ID, not after formula-only
rows. Borrower phone numbers are written as text to preserve leading zeroes;
existing numbers must be verified against their original source.
In the test workbook, Loans column Q derives payment status from the balance
and payments; column I retains the approval decision. Overdue status is
calculated separately by the website, not by the payment-status column.
Add a `Collateral` sheet with headers `loan_id`, `collateral_name`,
`collateral_type`, `estimated_value_zmw`, `image_number`, `object_path`,
`file_name`, `mime_type`, and `size_bytes`. It records one row per private
photo. The sheet must be restricted to spreadsheet editors; the application
stores object paths rather than public URLs.

## Collateral image storage

Run `supabase/collateral-storage.sql` in the Supabase SQL editor before
deploying the upload UI. This creates the private `collateral-photos` bucket,
sets a 2 MB per-file limit, permits JPEG/PNG/WebP images, and restricts insert,
read, and delete operations to files under the signed-in user's UUID folder.
The publishable key is safe for browser use, but the service-role key must never
be added to frontend code.

The connected application uploads one to three photos under the application's
request ID before recording the application. If the response is uncertain, the
same request ID and stored object paths are reused. Administrators can review
the matching private objects in Supabase Storage; object paths are recorded in
the `Collateral` sheet. Run `verifySetup` after adding the sheet.
