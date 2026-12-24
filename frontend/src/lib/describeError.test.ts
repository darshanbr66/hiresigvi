import { describe, expect, it } from "vitest";
import { ApiError } from "./apiClient";
import {
  MUTATION_TIMEOUT_MESSAGE,
  NETWORK_ERROR_CODE,
  NETWORK_MESSAGE,
  OFFLINE_ERROR_CODE,
  OFFLINE_MESSAGE,
  SERVER_MESSAGE,
  TIMEOUT_ERROR_CODE,
  TIMEOUT_MESSAGE,
  friendlyMessage,
} from "./apiErrors";
import {
  DEFAULT_ERROR_MESSAGE,
  describeError,
  describeErrorWithWait,
  fieldErrorsFrom,
  otherIssuesMessage,
} from "./describeError";

/** An ApiError as apiClient builds one: message chosen by friendlyMessage. */
function apiError(status: number, code: string, message = "", details: { field: string; message: string }[] = []) {
  return new ApiError(friendlyMessage({ status, code, message, details }), status, code, details, null, {
    serverMessage: message,
  });
}

describe("describeError", () => {
  it("keeps a business message the server wrote for users", () => {
    const error = apiError(409, "user_active", "Only a deactivated account can be deleted.");
    expect(describeError(error, "Could not delete.")).toBe("Deactivate this account before deleting it.");
    expect(describeError(apiError(422, "job_closed", "This job is closed."), "x")).toBe("This job is closed.");
  });

  it("describes field validation in plain words", () => {
    const error = apiError(422, "validation_error", "Request validation failed.", [
      { field: "full_name", message: "String should have at least 1 character" },
    ]);
    expect(describeError(error, "Could not save.")).toBe("Full name: This field is required.");
  });

  it("summarises several field problems", () => {
    const error = apiError(422, "validation_error", "Request validation failed.", [
      { field: "email", message: "value is not a valid email address" },
      { field: "title", message: "Field required" },
    ]);
    expect(describeError(error)).toBe("Please check the form. Email: Enter a valid email address. (and 1 more)");
  });

  it("describes connection failures without blaming the user", () => {
    expect(describeError(new ApiError(NETWORK_MESSAGE, 0, NETWORK_ERROR_CODE), "Could not save.")).toBe(NETWORK_MESSAGE);
    expect(describeError(new ApiError(OFFLINE_MESSAGE, 0, OFFLINE_ERROR_CODE), "Could not save.")).toBe(OFFLINE_MESSAGE);
  });

  it("keeps the timeout wording, including the 'may have gone through' one for changes", () => {
    expect(describeError(new ApiError(TIMEOUT_MESSAGE, 0, TIMEOUT_ERROR_CODE), "x")).toBe(TIMEOUT_MESSAGE);
    expect(describeError(new ApiError(MUTATION_TIMEOUT_MESSAGE, 0, TIMEOUT_ERROR_CODE), "x")).toBe(
      MUTATION_TIMEOUT_MESSAGE,
    );
  });

  it("prefers the caller's specific wording over the generic server failure", () => {
    const error = apiError(500, "internal_error", "An unexpected error occurred.");
    expect(error.message).toBe(SERVER_MESSAGE);
    expect(describeError(error, "Could not save the job.")).toBe("Could not save the job.");
    expect(describeError(error)).toBe(SERVER_MESSAGE);
  });

  it("keeps a 503 the API wrote for users (maintenance)", () => {
    const error = apiError(503, "maintenance_mode", "ZPHIREX is down for maintenance until 10:00.");
    expect(describeError(error, "Could not save.")).toBe("ZPHIREX is down for maintenance until 10:00.");
  });

  it("describes HTTP refusals: session, permission, not found, rate limit", () => {
    expect(describeError(apiError(401, "unauthorized", "Not authenticated"))).toBe(
      "Your session has expired. Please sign in again.",
    );
    expect(describeError(apiError(403, "http_error", "Forbidden"))).toBe("You don't have permission to do this.");
    expect(describeError(apiError(404, "http_error", "Not Found"))).toMatch(/couldn't find that/);
    expect(describeError(apiError(429, "rate_limited", ""))).toBe(
      "Too many attempts. Please wait a moment and try again.",
    );
  });

  it("never shows technical detail from the server", () => {
    for (const leak of [
      'Traceback (most recent call last): File "app/services/x.py"',
      "sqlalchemy.exc.IntegrityError: duplicate key value violates unique constraint",
      "asyncpg.exceptions.UndefinedColumnError",
      "<class 'KeyError'>",
    ]) {
      const shown = describeError(apiError(409, "conflict", leak), "Could not save.");
      expect(shown).not.toContain(leak);
      expect(shown).not.toMatch(/traceback|sqlalchemy|asyncpg|\.py|<class/i);
    }
  });

  it("never shows the text of an error thrown by browser code", () => {
    const fault = new TypeError("Cannot read properties of undefined (reading 'id')");
    expect(describeError(fault, "Could not save the job.")).toBe("Could not save the job.");
    expect(describeError(fault)).toBe(DEFAULT_ERROR_MESSAGE);
    expect(describeError("a string", "Fallback.")).toBe("Fallback.");
    expect(describeError(undefined)).toBe(DEFAULT_ERROR_MESSAGE);
  });
});

describe("fieldErrorsFrom", () => {
  const FIELDS = { title: "title", "employment_details.salary_min": "salaryMin" } as const;

  it("maps the server's field issues to the form's controls, first issue per field", () => {
    const error = apiError(422, "validation_error", "Request validation failed.", [
      { field: "title", message: "Field required" },
      { field: "title", message: "String should have at most 200 characters" },
      { field: "employment_details.salary_min", message: "Input should be greater than or equal to 0" },
      { field: "department_id", message: "Input should be a valid UUID" },
    ]);
    const { fieldErrors, others } = fieldErrorsFrom(error, FIELDS);

    expect(fieldErrors).toEqual({ title: "This field is required.", salaryMin: "Enter 0 or more." });
    // A field the form doesn't show stays for a form-level message.
    expect(others).toEqual([{ field: "department_id", message: "Choose a valid option." }]);
  });

  it("returns nothing for errors that aren't validation errors", () => {
    expect(fieldErrorsFrom(apiError(409, "conflict", "Taken."), FIELDS)).toEqual({ fieldErrors: {}, others: [] });
    expect(fieldErrorsFrom(new Error("x"), FIELDS)).toEqual({ fieldErrors: {}, others: [] });
  });
});

describe("otherIssuesMessage", () => {
  it("words the issues no control shows, or nothing", () => {
    expect(otherIssuesMessage([])).toBeNull();
    expect(
      otherIssuesMessage([
        { field: "department_id", message: "Choose a valid option." },
        { field: "(request)", message: "Something is missing." },
      ]),
    ).toBe("Department id: Choose a valid option. Something is missing.");
  });
});

describe("describeErrorWithWait", () => {
  it("adds when to try again for a rate limit that said how long", () => {
    const error = new ApiError("Too many administrative changes in a short time.", 429, "admin_rate_limited", [], null, {
      retryAfterSeconds: 40,
    });
    expect(describeErrorWithWait(error, "Could not save.")).toBe(
      "Too many administrative changes in a short time. You can try again in 40 seconds.",
    );
  });

  it("is describeError for everything else", () => {
    const untimed = new ApiError("Too many attempts.", 429, "otp_locked");
    expect(describeErrorWithWait(untimed)).toBe("Too many attempts.");
    expect(describeErrorWithWait(new Error("x"), "Could not save.")).toBe("Could not save.");
  });
});

describe("withoutRetryWait", () => {
  it("drops only the trailing rate-limit wait sentence", async () => {
    const { withoutRetryWait, retryWaitText } = await import("./apiErrors");
    for (const seconds of [1, 53, 90, 7200]) {
      expect(withoutRetryWait(`Too many changes. ${retryWaitText(seconds)}`)).toBe("Too many changes.");
    }
    expect(withoutRetryWait("Could not save the job.")).toBe("Could not save the job.");
    expect(withoutRetryWait("You can try again in 5 seconds. Then refresh.")).toBe(
      "You can try again in 5 seconds. Then refresh.",
    );
  });
});
