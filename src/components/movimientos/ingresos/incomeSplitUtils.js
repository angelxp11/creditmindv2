export const calculateAccountSplit = (total, secondAccountId, primaryPercent) => {
  if (!Number.isSafeInteger(total) || total <= 0) {
    throw new Error("INVALID_INCOME_AMOUNT");
  }
  if (!secondAccountId) {
    return { primaryAmount: total, secondaryAmount: 0 };
  }
  if (!Number.isInteger(primaryPercent) || primaryPercent < 1 || primaryPercent > 99) {
    throw new Error("INVALID_INCOME_SPLIT");
  }

  const primaryAmount = Math.round(total * primaryPercent / 100);
  const secondaryAmount = total - primaryAmount;
  if (primaryAmount <= 0 || secondaryAmount <= 0) {
    throw new Error("INCOME_SPLIT_AMOUNT_TOO_SMALL");
  }
  return { primaryAmount, secondaryAmount };
};

export const calculateIncomeSplit = (total, savingsAccountId, savingsPercent) => {
  calculateAccountSplit(total, "", 100);
  if (!savingsAccountId) {
    return { mainAmount: total, savingsAmount: 0 };
  }
  if (!Number.isInteger(savingsPercent) || savingsPercent < 1 || savingsPercent > 99) {
    throw new Error("INVALID_INCOME_SPLIT");
  }
  const savingsAmount = Math.round(total * savingsPercent / 100);
  const mainAmount = total - savingsAmount;
  if (mainAmount <= 0 || savingsAmount <= 0) {
    throw new Error("INCOME_SPLIT_AMOUNT_TOO_SMALL");
  }
  return { mainAmount, savingsAmount };
};
