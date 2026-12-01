// Match currency()'s decimal display rounding, including values such as 10.075.
// These values explain a bill; they never replace its stored financial amounts.
const paiseFormat = new Intl.NumberFormat("en-US", {
  useGrouping: false,
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});
export const displayedPaise = (rupees: number) => Number(paiseFormat.format(rupees).replace(".", ""));
export function billPriceDisclosure(total: number, roundOffAmount: number) {
  const totalPaise = displayedPaise(total),
    beforeRoundPaise = displayedPaise(total - roundOffAmount);
  return { totalPaise, beforeRoundPaise, roundOffPaise: totalPaise - beforeRoundPaise };
}
