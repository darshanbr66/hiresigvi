import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ActionsMenu } from "./ActionsMenu";

function setup() {
  const onDelete = vi.fn();
  const onRow = vi.fn();
  render(
    <div onClick={onRow}>
      <ActionsMenu
        label="Actions for Thing"
        items={[
          { label: "Rename", onSelect: vi.fn(), disabled: true },
          { label: "Delete", onSelect: onDelete, danger: true },
        ]}
      />
      <p>outside</p>
    </div>,
  );
  return { onDelete, onRow, button: screen.getByRole("button", { name: "Actions for Thing" }) };
}

describe("ActionsMenu", () => {
  it("opens a menu, focuses the first enabled item and runs the chosen action", () => {
    const { onDelete, onRow, button } = setup();
    expect(button).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(button);

    expect(button).toHaveAttribute("aria-expanded", "true");
    const item = screen.getByRole("menuitem", { name: "Delete" });
    expect(item).toHaveFocus();
    expect(screen.getByRole("menuitem", { name: "Rename" })).toBeDisabled();

    fireEvent.click(item);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    // Neither opening nor choosing reaches a clickable container (a table row).
    expect(onRow).not.toHaveBeenCalled();
  });

  it("closes on Escape, returning focus to the button, without running anything", () => {
    const { onDelete, button } = setup();
    fireEvent.click(button);

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("closes on a click outside", () => {
    const { onDelete, button } = setup();
    fireEvent.click(button);

    fireEvent.pointerDown(screen.getByText("outside"));

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(onDelete).not.toHaveBeenCalled();
  });
});
