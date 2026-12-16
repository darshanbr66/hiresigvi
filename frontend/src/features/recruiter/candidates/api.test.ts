import { afterEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "../../../lib/apiClient";
import { listCandidates, listCandidatesPage } from "./api";

describe("candidates api", () => {
  afterEach(() => vi.restoreAllMocks());

  it("asks the server for one page, with the search when there is one", () => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue({ items: [], total: 0, page: 1, page_size: 10 });
    void listCandidatesPage({ page: 3, pageSize: 10, q: "data engineer & co" }, "tok");
    expect(get).toHaveBeenCalledWith(
      "/api/v1/recruiter/candidates?page=3&page_size=10&q=data+engineer+%26+co",
      "tok",
    );
    void listCandidatesPage({ page: 1, pageSize: 10, q: "" }, "tok");
    expect(get).toHaveBeenLastCalledWith("/api/v1/recruiter/candidates?page=1&page_size=10", "tok");
  });

  it("keeps the full list, unpaged, for the candidate pickers", () => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue([]);
    void listCandidates("tok");
    expect(get).toHaveBeenCalledWith("/api/v1/recruiter/candidates", "tok");
  });
});
