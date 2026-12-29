const DAY_MS = 86400000;
const GRACE_MS = 3 * DAY_MS;
const MAX_CHARGE_DAYS = 36500;

function roundedCents(numerator, denominator) {
  const result = (numerator * 2n + denominator) / (denominator * 2n);
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Balance exceeds the supported range.");
  return Number(result);
}

function calculateLateBalance({ totalCents, dueAtMs, payments, asOfMs }) {
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0 ||
      !Number.isSafeInteger(dueAtMs) || !Number.isSafeInteger(asOfMs) ||
      !Number.isSafeInteger(dueAtMs + GRACE_MS) || !Array.isArray(payments)) {
    throw new Error("Invalid loan balance input.");
  }
  const entries = payments.map((payment, index) => {
    if (!payment || !Number.isSafeInteger(payment.atMs) ||
        !Number.isSafeInteger(payment.amountCents) || payment.amountCents <= 0) {
      throw new Error("Invalid repayment.");
    }
    return { ...payment, index };
  }).filter((payment) => payment.atMs <= asOfMs)
    .sort((a, b) => a.atMs - b.atMs || a.index - b.index);

  const firstChargeAt = dueAtMs + GRACE_MS;
  let numerator = BigInt(totalCents);
  let denominator = 1n;
  let chargedDays = 0;
  let paidCents = 0;

  function accrue(untilMs, inclusive) {
    if (numerator === 0n) return;
    const elapsed = untilMs - firstChargeAt - (inclusive ? 0 : 1);
    const days = elapsed < 0 ? 0 : Math.floor(elapsed / DAY_MS) + 1;
    if (!Number.isSafeInteger(days) || days > MAX_CHARGE_DAYS) {
      throw new Error("Late-charge period exceeds the supported range.");
    }
    const additional = days - chargedDays;
    if (additional > 0) {
      numerator *= 101n ** BigInt(additional);
      denominator *= 100n ** BigInt(additional);
      chargedDays = days;
    }
  }

  for (const payment of entries) {
    accrue(payment.atMs, false);
    const currentBalance = roundedCents(numerator, denominator);
    if (payment.amountCents > currentBalance || currentBalance === 0) {
      throw new Error("Repayment exceeds the outstanding balance.");
    }
    if (!Number.isSafeInteger(paidCents + payment.amountCents)) {
      throw new Error("Repayments exceed the supported range.");
    }
    paidCents += payment.amountCents;
    numerator = payment.amountCents === currentBalance
      ? 0n : numerator - BigInt(payment.amountCents) * denominator;
  }
  accrue(asOfMs, true);
  const balanceCents = roundedCents(numerator, denominator);
  const lateChargesCents = balanceCents + paidCents - totalCents;
  if (!Number.isSafeInteger(lateChargesCents)) throw new Error("Late charges exceed the supported range.");
  return { balanceCents, paidCents, lateChargesCents, chargedDays, settled: numerator === 0n };
}

module.exports = { calculateLateBalance };
