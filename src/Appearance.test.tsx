import { fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AppearancePanel, SidebarAppearance, useAppearance } from "./Appearance";

function Screen({ user, org, compact = false }: { user?: string; org?: string; compact?: boolean }) {
  const appearance = useAppearance(user, org);
  return compact ? <SidebarAppearance {...appearance} /> : <AppearancePanel {...appearance} />;
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it("remembers a choice per user and venue, restores brand on logout and supports the sidebar", () => {
  const view = render(<Screen user="alice" org="north" />);
  const theme = () => document.documentElement.dataset.theme;
  fireEvent.click(view.getByRole("radio", { name: "Ocean" }));
  expect(theme()).toBe("ocean");
  view.rerender(<Screen />);
  expect(theme()).toBe("brand");
  view.rerender(<Screen user="bob" org="north" compact />);
  expect(theme()).toBe("brand");
  fireEvent.change(view.getByLabelText("Appearance"), { target: { value: "linen" } });
  expect(theme()).toBe("linen");
  view.rerender(<Screen user="alice" org="south" />);
  expect(theme()).toBe("brand");
  view.rerender(<Screen user="alice" org="north" />);
  expect(theme()).toBe("ocean");
  view.unmount();
  render(<Screen user="bob" org="north" />);
  expect(theme()).toBe("linen");
});

it("keeps the theme usable for the current session when saving preferences fails", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Quota exceeded"); });
  const view = render(<Screen user="alice" />);
  fireEvent.click(view.getByRole("radio", { name: "Slate" }));
  expect(document.documentElement.dataset.theme).toBe("slate");
  expect(view.getByRole("status")).toHaveTextContent("only to this session");
  view.rerender(<Screen user="bob" />);
  expect(document.documentElement.dataset.theme).toBe("brand");
});
