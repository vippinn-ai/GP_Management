import { readFileSync } from "node:fs";
import { calculateSessionCharge } from "../src/pricing";
import {
  getSessionCheckoutLines,
  getCustomerTabCheckoutLines,
  getInventoryQuantityMap,
  buildBillPreview,
  getSellableInventoryOptions,
  buildComboApplication
} from "../src/utils";
import { applyLtpWinDiscounts } from "../src/ltp";
const input = JSON.parse(readFileSync(0, "utf8"));
if (input.op === "combo") {
  process.stdout.write(
    JSON.stringify(buildComboApplication(input.combo, getSellableInventoryOptions(input.inventory), input.choices))
  );
} else if (input.op === "catalog") {
  const options = getSellableInventoryOptions(input.items);
  process.stdout.write(
    JSON.stringify(
      options.map((x) => ({
        id: x.id,
        itemId: x.inventoryItemId,
        name: x.name,
        unitPaise: Math.round(x.price * 100),
        units: x.stockUnitsPerSale,
        variant: x.saleVariantId ?? null
      }))
    )
  );
} else {
  const lines = input.sessions.flatMap((s) =>
    getSessionCheckoutLines(s, calculateSessionCharge(s, input.pauses, s.endedAt ?? input.at))
  );
  lines.push(...getCustomerTabCheckoutLines(input.items, input.combos));
  const discounts = applyLtpWinDiscounts(lines, input.lineDiscounts ?? {}, input.sessions);
  const preview = buildBillPreview(lines, discounts, input.billDiscount, input.roundOff === true);
  // Convert only after existing pricing/discount calculation, summing exact integer deltas
  // to the canonical rounded grand total even for fractional timed play.
  let running = 0,
    prior = 0;
  const charges = preview.processedLines.map((x) => {
    running += x.total;
    const next = Math.round(running * 100);
    const net = next - prior;
    prior = next;
    const unit = Math.round(x.unitPrice * 100);
    return net === unit * x.quantity
      ? { description: x.description, quantity: x.quantity, unitPaise: unit, gameSource: x.id }
      : {
          description: x.description + (x.discountAmount > 0 ? " (after discount)" : ""),
          quantity: 1,
          unitPaise: net,
          gameSource: x.id
        };
  });
  if (prior !== Math.round(preview.total * 100))
    charges.push({
      description: "Bill discount / rounding",
      quantity: 1,
      unitPaise: Math.round(preview.total * 100) - prior,
      gameSource: "adjustment"
    });
  process.stdout.write(JSON.stringify({ charges, stock: getInventoryQuantityMap(lines), preview }));
}
