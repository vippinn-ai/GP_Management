import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export function Modal(props: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  className?: string;
  closeLabel?: string;
  headerActions?: ReactNode;
}) {
  const [opener] = useState(() => (typeof document === "undefined" ? null : document.activeElement));
  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = card.current;
    if (node && !node.contains(document.activeElement)) node.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [opener]);

  function keepFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    event.stopPropagation();
    const node = event.currentTarget;
    const controls = Array.from(
      node.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href], summary, [tabindex]")
    ).filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length);
    const first = controls[0];
    const last = controls.at(-1);
    if (document.activeElement === node || document.activeElement === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }
  return (
    <div className="modal-backdrop" role="presentation" onClick={props.onClose}>
      <div
        className={`modal-card ${props.wide ? "is-wide" : ""} ${props.className ?? ""}`.trim()}
        ref={card}
        tabIndex={-1}
        onKeyDown={keepFocus}
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <h2>{props.title}</h2>
          {props.headerActions}
          <button className="ghost-button" type="button" onClick={props.onClose}>
            {props.closeLabel ?? "Close"}
          </button>
        </div>
        {props.children}
      </div>
    </div>
  );
}
