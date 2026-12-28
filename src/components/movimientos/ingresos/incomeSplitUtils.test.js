import { calculateAccountSplit, calculateIncomeSplit } from "./incomeSplitUtils";

describe("income split calculations", () => {
  it("keeps all of the income in its receiving account when no savings account is configured", () => {
    expect(calculateIncomeSplit(100000, "", 50)).toEqual({
      mainAmount: 100000,
      savingsAmount: 0,
    });
  });

  it("splits the gross income by the configured percentage", () => {
    expect(calculateIncomeSplit(100001, "savings-account", 50)).toEqual({
      mainAmount: 50000,
      savingsAmount: 50001,
    });
  });

  it("sends the configured percentage to the primary account and the remainder to the other account", () => {
    expect(calculateAccountSplit(100001, "second-account", 50)).toEqual({
      primaryAmount: 50001,
      secondaryAmount: 50000,
    });
  });

  it("rejects a split too small to leave an amount in both accounts", () => {
    expect(() => calculateAccountSplit(1, "second-account", 50))
      .toThrow("INCOME_SPLIT_AMOUNT_TOO_SMALL");
  });
});
