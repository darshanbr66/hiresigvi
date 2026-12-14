import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useClientPagination } from "./useClientPagination";

const numbers = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

describe("useClientPagination", () => {
  it("pages a loaded list, 10 per page by default", () => {
    const { result } = renderHook(() => useClientPagination(numbers(23)));
    expect(result.current.pageItems).toEqual(numbers(10));
    expect(result.current.pageCount).toBe(3);

    act(() => result.current.setPage(3));
    expect(result.current.pageItems).toEqual([21, 22, 23]);
    expect(result.current.offset).toBe(20);
  });

  it("shows the last page instead of an empty one when the list shrinks", () => {
    const { result, rerender } = renderHook(({ items }) => useClientPagination(items), {
      initialProps: { items: numbers(21) },
    });
    act(() => result.current.setPage(3));
    expect(result.current.pageItems).toEqual([21]);

    rerender({ items: numbers(20) });
    expect(result.current.page).toBe(2);
    expect(result.current.pageItems).toEqual(numbers(20).slice(10));
  });

  it("stays on page 1 for an empty list", () => {
    const { result } = renderHook(() => useClientPagination([] as number[]));
    expect(result.current.page).toBe(1);
    expect(result.current.pageItems).toEqual([]);
  });
});
