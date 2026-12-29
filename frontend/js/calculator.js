function roundToCents(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function formatZMW(amount) {
  const safe = roundToCents(Number(amount) || 0);
  const symbol = (typeof APP_CONFIG !== "undefined" && APP_CONFIG.currencySymbol) || "K";
  return symbol + safe.toLocaleString("en-ZM", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function calculateLoanTerms(principalInput, termWeeks, disbursementDateStr) {
  const rates = (typeof APP_CONFIG !== "undefined" && APP_CONFIG.weeklyRates) || {
    1: { days: 7, ratePercent: 12, multiplier: 0.12 },
    2: { days: 14, ratePercent: 25, multiplier: 0.25 },
    3: { days: 21, ratePercent: 30, multiplier: 0.30 },
    4: { days: 28, ratePercent: 40, multiplier: 0.40 }
  };

  const principal = roundToCents(Number(principalInput));
  const tier = rates[Number(termWeeks)];

  if (!Number.isFinite(principal) || principal <= 0 || !tier) {
    return null;
  }

  const interest = roundToCents(principal * tier.multiplier);
  const totalDue = roundToCents(principal + interest);

  let dueDateIso = "";
  if (disbursementDateStr) {
    const cleanDate = String(disbursementDateStr).slice(0, 10);
    const parts = cleanDate.split("-").map(Number);
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      const due = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + Number(tier.days)));
      dueDateIso = due.toISOString().slice(0, 10);
    }
  }

  return {
    principal,
    termWeeks: Number(termWeeks),
    durationDays: tier.days,
    ratePercent: tier.ratePercent,
    interest,
    totalDue,
    dueDateIso
  };
}