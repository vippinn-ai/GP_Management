import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import TaxReceiptPreview from "./TaxReceiptPreview";

it("shows the actual issue and settlement copies from one mixed, zero-tax checkout", () => {
  const view = render(<TaxReceiptPreview />);
  const copies = ["CUSTOMER", "VENUE"].map(copy => {
    const frame = view.getByTitle(copy + " COPY");
    return new DOMParser().parseFromString(frame.getAttribute("srcdoc")!, "text/html");
  });
  for (const dom of copies) {
    const sections = Array.from(dom.querySelectorAll(".receipt-section"));
    expect(sections.map(section => section.querySelector("h2")?.textContent)).toEqual(["Food", "Alcohol", "Games", "Other"]);
    expect(sections.map(section => section.querySelector("tbody tr td:last-child")?.textContent)).toEqual(["80.00", "180.00", "160.00", "30.00"]);
    expect(sections.map(section => Array.from(section.querySelectorAll(".section-summary"), row => row.textContent).includes("Tax--"))).toEqual([true, true, true, true]);
    expect(dom.querySelector(".receipt-total")?.textContent).toContain("470.00");
  }
  expect(copies[0].body.textContent).not.toMatch(/PAID|CASH/);
  expect(copies[1].body.textContent).toContain("PAID");
  expect(copies[1].body.textContent).toContain("CASH");
});
