import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon";

export interface ActionsMenuItem {
  label: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** A leading icon (decorative; the label stays the accessible name). */
  icon?: IconName;
  /** Draws a divider above this item — e.g. to set a destructive action apart. */
  separated?: boolean;
}

/**
 * A compact three-dot button that opens a menu of actions (WAI-ARIA menu button).
 *
 * The menu is portalled into `document.body` and positioned against the
 * viewport from the button's rect, so a scrolling container such as
 * `.table-scroll` can never clip it. Clicks never bubble to the element
 * around the button (a clickable table row, say). Escape, a click outside,
 * scrolling or resizing closes it; Arrow keys/Home/End move between items.
 * It opens below the button, or above it when there is no room below.
 */
export function ActionsMenu({
  label,
  items,
  buttonLabel = "⋯",
  buttonIcon = "more-vertical",
  buttonClassName = "btn btn-ghost btn-sm actions-menu-button",
}: {
  /** Accessible name of the button, e.g. `Actions for "Merit Scholarship"`. */
  label: string;
  items: ActionsMenuItem[];
  /** Visible button text, used only when `buttonIcon` is null; the
   * accessible name is always `label`. */
  buttonLabel?: string;
  /** The button's icon (a vertical ellipsis by default); null shows `buttonLabel`. */
  buttonIcon?: IconName | null;
  /** Classes for the button; the default is the compact icon button of a
   * table row. A toolbar menu passes a regular button's classes. */
  buttonClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; right: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  function close(returnFocus: boolean) {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const menuHeight = menuRef.current?.offsetHeight ?? 0;
    const fitsBelow = rect.bottom + 4 + menuHeight <= window.innerHeight - 8;
    const fitsAbove = rect.top - 4 - menuHeight >= 8;
    const top = !fitsBelow && fitsAbove ? rect.top - 4 - menuHeight : rect.bottom + 4;
    setPosition({ top, right: Math.max(8, window.innerWidth - rect.right) });
  }, [open]);

  // Focus the first item once the menu is positioned: until then it is
  // `visibility: hidden`, and a hidden element can't take focus.
  useEffect(() => {
    if (!open || !position) return;
    menuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")?.focus();
  }, [open, position]);

  useEffect(() => {
    if (!open) return;

    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) close(false);
    }
    function onViewportChange() {
      close(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
      // Measured afresh on the next open (never shown at a stale spot).
      setPosition(null);
    };
  }, [open]);

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const enabled = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)") ?? [],
    );
    const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
    const focusAt = (i: number) => enabled[(i + enabled.length) % enabled.length]?.focus();
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "Tab") {
      close(false);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      focusAt(index + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusAt(index - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusAt(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusAt(enabled.length - 1);
    }
  }

  function stop(event: MouseEvent) {
    event.stopPropagation();
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={buttonClassName}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((v) => !v);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        {buttonIcon ? <Icon name={buttonIcon} size={20} /> : <span aria-hidden="true">{buttonLabel}</span>}
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={label}
            className="actions-menu"
            style={position ? { top: position.top, right: position.right } : { visibility: "hidden" }}
            onKeyDown={onMenuKeyDown}
            onClick={stop}
          >
            {items.map((item) => (
              <Fragment key={item.label}>
                {item.separated && <div role="separator" className="actions-menu-separator" />}
                <button
                  type="button"
                  role="menuitem"
                  className={`actions-menu-item${item.danger ? " actions-menu-item-danger" : ""}`}
                  disabled={item.disabled}
                  onClick={() => {
                    close(false);
                    item.onSelect();
                  }}
                >
                  {item.icon && <Icon name={item.icon} size={16} />}
                  {item.label}
                </button>
              </Fragment>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
