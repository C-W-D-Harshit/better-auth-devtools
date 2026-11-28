// @vitest-environment jsdom

import { act, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ENDPOINTS } from "./endpoints.js";
import { mountBetterAuthDevtools } from "./vanilla.js";

afterEach(() => vi.unstubAllGlobals());

it("mounts the panel in a shadow root and removes it on unmount", async () => {
  const fetchMock = vi.fn<typeof fetch>(async () =>
    Response.json({
      enabled: true,
      templates: [],
      editableFields: [],
      capabilities: {
        createUsers: true,
        deleteUsers: true,
        editSession: false,
      },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);

  let unmount = () => {};
  await act(async () => {
    unmount = mountBetterAuthDevtools({
      basePath: "/auth",
      triggerLabel: "Auth",
    });
  });
  const host = document.querySelector("[data-better-auth-devtools-host]");

  await waitFor(() =>
    expect(host?.shadowRoot?.querySelector("button")?.textContent).toBe("Auth"),
  );
  expect(fetchMock).toHaveBeenCalledWith(
    `/auth${ENDPOINTS.CONFIG}`,
    expect.anything(),
  );
  act(() => unmount());
  expect(document.querySelector("[data-better-auth-devtools-host]")).toBeNull();
});
