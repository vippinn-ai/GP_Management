import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import TaxReceiptPreview from "./TaxReceiptPreview";

function taxRows(section: Element) {
  return Array.from(section.querySelectorAll(".receipt-tax tbody tr"), row =>
    Array.from(row.children, cell => cell.textContent));
}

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
    const gst = [["SGST", "--", "--"], ["CGST", "--", "--"]];
    expect(sections.map(taxRows)).toEqual([gst, [["VAT", "--", "--"]], gst, gst]);
    expect(dom.querySelector(".receipt-total")?.textContent).toContain("470.00");
  }
  expect(copies[0].body.textContent).not.toMatch(/PAID|CASH/);
  expect(copies[1].body.textContent).toContain("PAID");
  expect(copies[1].body.textContent).toContain("CASH");
});

it("previews declared example rates and leaves the Other rates undeclared", () => {
  const initialUrl = window.location.href;
  window.history.replaceState(null, "", "?preview=tax-receipt&rates=example");
  try {
    const view = render(<TaxReceiptPreview />);
    const receipt = view.getByRole("article", {name: "Example tax receipt"});
    const sections = Array.from(receipt.querySelectorAll("section"));
    expect(sections.map(taxRows)).toEqual([
      [["SGST", "2.5%", "2.50"], ["CGST", "2.5%", "2.50"]],
      [["VAT", "6%", "6.00"]],
      [["SGST", "9%", "9.00"], ["CGST", "9%", "9.00"]],
      [["SGST", "--", "--"], ["CGST", "--", "--"]]
    ]);
    expect(receipt.querySelector("footer")?.textContent).toContain("₹29.00");
    expect(view.queryByTitle("CUSTOMER COPY")).toBeNull();
  } finally {
    window.history.replaceState(null, "", initialUrl);
  }
});
