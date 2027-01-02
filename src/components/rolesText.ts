import { fmtNumber } from "../lib/intl";

export const inDays = (n: number) => (n === 1 ? "in 1 day" : `in ${n} days`);
export const cents = (usd: number) => `$${fmtNumber(usd, "en-US", { minimumFractionDigits: 2, maximumFractionDigits: usd < 0.1 ? 3 : 2 })}`;
