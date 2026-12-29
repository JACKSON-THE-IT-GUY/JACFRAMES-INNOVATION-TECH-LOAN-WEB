const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateLateBalance } = require("../src/late-charges");

const day = 86400000;
const due = Date.UTC(2026, 0, 1);
const calculate = (asOfMs, payments = [], totalCents = 10000) =>
  calculateLateBalance({ totalCents, dueAtMs: due, payments, asOfMs });

test("charges begin immediately after grace and compound without daily rounding", () => {
  assert.equal(calculate(due + 3 * day - 1).balanceCents, 10000);
  assert.equal(calculate(due + 3 * day).balanceCents, 10100);
  const week = calculate(due + 9 * day);
  assert.equal(week.chargedDays, 7);
  assert.equal(week.balanceCents, 10721);
  assert.equal(week.lateChargesCents, 721);
});

test("repayments affect later charges in chronological order", () => {
  const result = calculate(due + 4 * day, [
    { atMs: due + 3 * day + 1000, amountCents: 5000 }
  ]);
  assert.equal(result.balanceCents, 5151);
  assert.equal(result.lateChargesCents, 151);
  assert.equal(result.paidCents, 5000);
});

test("a repayment at the charge instant is applied before the charge", () => {
  const result = calculate(due + 3 * day, [{ atMs: due + 3 * day, amountCents: 5000 }]);
  assert.equal(result.balanceCents, 5050);
});

test("paying the rounded balance settles fractional amounts and prevents further charges", () => {
  const result = calculate(due + 20 * day, [{ atMs: due + 9 * day + 1, amountCents: 10721 }]);
  assert.equal(result.balanceCents, 0);
  assert.equal(result.settled, true);
  assert.equal(result.chargedDays, 7);
});

test("rejects overpayment and invalid records, ignoring payments after the requested instant", () => {
  assert.throws(() => calculate(due, [{ atMs: due, amountCents: 10001 }]), /exceeds/);
  assert.throws(() => calculate(due, [{ atMs: due, amountCents: -1 }]), /Invalid repayment/);
  assert.equal(calculate(due, [{ atMs: due + day, amountCents: 10000 }]).balanceCents, 10000);
});
