import { describe, expect, it } from "vitest";

import { applicationWindow, awardLine, formatAmount, formatAmountCompact, formatDate } from "./format";

describe("formatAmountCompact", () => {
  it("shows INR amounts of a lakh or more in lakhs", () => {
    expect(formatAmountCompact("150000.00", "INR")).toBe("₹1.5 lakhs");
    expect(formatAmountCompact("120000.00", "INR")).toBe("₹1.2 lakhs");
    expect(formatAmountCompact("125000", "INR")).toBe("₹1.25 lakhs");
    expect(formatAmountCompact("100000", "INR")).toBe("₹1 lakh");
    expect(formatAmountCompact("200000", "INR")).toBe("₹2 lakhs");
  });

  it("uses crores from a crore up", () => {
    expect(formatAmountCompact("10000000", "INR")).toBe("₹1 crore");
    expect(formatAmountCompact("25000000", "INR")).toBe("₹2.5 crores");
  });

  it("keeps the exact Indian figure below a lakh", () => {
    expect(formatAmountCompact("50000.00", "INR")).toBe("₹50,000");
  });

  it("keeps other currencies exact and passes missing values through", () => {
    expect(formatAmountCompact("150000", "USD")).toBe(formatAmount("150000", "USD"));
    expect(formatAmountCompact(null, "INR")).toBeNull();
    expect(formatAmountCompact("150000", null)).toBeNull();
  });
});

describe("awardLine", () => {
  const s = { max_amount: "150000.00", currency: "INR", award_frequency: "ANNUALLY" as const };

  it("keeps the exact figure by default (recruiter pages)", () => {
    expect(awardLine(s)).toBe("Up to ₹1,50,000 per year");
  });

  it("reads in lakhs when compact (public pages)", () => {
    expect(awardLine(s, { compact: true })).toBe("Up to ₹1.5 lakhs per year");
  });
});

describe("applicationWindow", () => {
  const opens = "2026-01-05T00:00:00Z";
  const closes = "2026-02-20T00:00:00Z";

  it("shows both dates when both are set", () => {
    expect(applicationWindow(opens, closes)).toBe(`${formatDate(opens)} – ${formatDate(closes)}`);
  });

  it("explains a missing opening or closing date", () => {
    expect(applicationWindow(null, closes)).toBe(`Open now until ${formatDate(closes)}`);
    expect(applicationWindow(opens, null)).toBe(`From ${formatDate(opens)}, no closing date`);
  });

  it("calls a scholarship with no dates continuously open", () => {
    expect(applicationWindow(null, null)).toBe("Open continuously, no fixed dates");
  });
});
