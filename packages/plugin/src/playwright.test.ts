import { describe, expect, it } from "vitest";
import { ENDPOINTS } from "./endpoints.js";
import {
  DevtoolsRequestError,
  signInAs,
  type PlaywrightRequestOwner,
} from "./playwright.js";
import { devtools } from "./server-plugin.js";
import { basePath, createTestAuth, origin } from "./test-support/test-auth.js";

async function browserContext() {
  const app = await createTestAuth({
    plugins: [
      devtools({ enabled: true, templates: { admin: { label: "Admin" } } }),
    ],
  });
  const context: PlaywrightRequestOwner = {
    request: {
      post: async (url, { data, headers }) => {
        const response = await app.post(
          new URL(url).pathname.slice(basePath.length),
          data,
          { headers },
        );
        const body: unknown = await response.json();
        return {
          ok: () => response.ok,
          status: () => response.status,
          json: async () => body,
        };
      },
    },
  };
  return { app, context };
}

describe("signInAs", () => {
  it("creates a user from a template and signs the context in", async () => {
    const { app, context } = await browserContext();

    const result = await signInAs(
      context,
      { template: "admin" },
      { baseURL: `${origin}/dashboard` },
    );

    expect(result.managedUser?.templateKey).toBe("admin");
    await expect(app.json(app.get("/get-session"))).resolves.toMatchObject({
      user: { id: result.session.userId },
    });
  });

  it("reuses an existing user and reports server errors with their code", async () => {
    const { app, context } = await browserContext();
    const first = await signInAs(
      context,
      { template: "admin" },
      { baseURL: origin },
    );
    await app.post("/sign-out", {});

    const again = await signInAs(
      context,
      { userId: first.session.userId },
      { baseURL: origin },
    );
    expect(again.session.userId).toBe(first.session.userId);
    expect(
      await app.json<unknown[]>(app.get(ENDPOINTS.LIST_USERS)),
    ).toHaveLength(1);

    await expect(
      signInAs(context, { template: "missing" }, { baseURL: origin }),
    ).rejects.toMatchObject({
      name: DevtoolsRequestError.name,
      status: 400,
      code: "INVALID_TEMPLATE",
    });
  });
});
