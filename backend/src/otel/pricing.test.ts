import { describe, it, expect } from "vitest";
import { estimateCost, isModelPriced } from "./pricing.js";

const M = { input: 1_000_000, output: 1_000_000 };

describe("estimateCost", () => {
  it("prices known models from the table (per 1M tokens)", () => {
    expect(estimateCost("gpt-4o", M)).toBeCloseTo(12.5);
    expect(estimateCost("gpt-4o-mini", M)).toBeCloseTo(0.75);
    expect(estimateCost("claude-3-5-sonnet-20241022", M)).toBeCloseTo(18);
  });

  it("keeps Claude 3 Haiku separate from the 3.5 and general Haiku rate", () => {
    for (const model of ["claude-3-haiku", "anthropic.claude-3-haiku-20240307-v1:0"]) {
      expect(estimateCost(model, { input: M.input })).toBeCloseTo(0.25);
      expect(estimateCost(model, { output: M.output })).toBeCloseTo(1.25);
    }
    expect(estimateCost("claude-3-5-haiku-20241022", M)).toBeCloseTo(4.8);
    expect(estimateCost("Claude-3.5-Haiku", M)).toBeCloseTo(4.8);
    expect(estimateCost("claude-haiku", M)).toBeCloseTo(4.8);
  });

  it("uses Haiku 4.5 input and output rates for dated and provider-prefixed spans", () => {
    expect(estimateCost("claude-haiku-4-5-20251001", { input: M.input })).toBeCloseTo(1);
    expect(estimateCost("anthropic/claude-haiku-4.5", { output: M.output })).toBeCloseTo(5);
  });

  it("returns 0 when there are no tokens to price", () => {
    expect(estimateCost("gpt-4o", { input: 0, output: 0 })).toBe(0);
    expect(estimateCost("gpt-4o", undefined)).toBe(0);
  });

  it("falls back to a default rate for unknown models", () => {
    expect(estimateCost("some-future-model", { input: 1_000_000, output: 0 })).toBeCloseTo(0.5);
    expect(isModelPriced("some-future-model")).toBe(false);
    expect(isModelPriced("gpt-4o")).toBe(true);
  });
});
