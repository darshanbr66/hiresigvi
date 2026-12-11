import { describe, expect, it } from "vitest";

import { applicationWindow, formatDate } from "./format";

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
