import { it, expect } from "vitest";
import { useReceiptPreview } from "./printerTransport";

it("avoids the blocked localhost printer probe for hosted Safari",()=>{
  const safari="AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Safari/605.1.15";
  expect(useReceiptPreview("https:",safari)).toBe(true);
  expect(useReceiptPreview("http:",safari)).toBe(false);
  expect(useReceiptPreview("https:","AppleWebKit/537.36 Chrome/143.0 Safari/537.36")).toBe(false);
  expect(useReceiptPreview("https:","Firefox/148")).toBe(false);
});
