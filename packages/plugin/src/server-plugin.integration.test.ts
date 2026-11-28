import { afterEach, describe, expect, it, vi } from "vitest";
import { devtools } from "./server-plugin.js";
import { ENDPOINTS } from "./endpoints.js";
import type {
  CreateUserResponse,
  ListUsersResponse,
  SearchAllUsersResponse,
  SearchUsersResponse,
} from "./payloads.js";
import {
  createTestAuth,
  memorySecondaryStorage,
  type TestAuthOptions,
} from "./test-support/test-auth.js";

interface HostSession {
  session: { id: string };
  user: Record<string, unknown> & { id: string };
}

const roleOptions = {
  user: {
    additionalFields: {
      role: { type: "string", defaultValue: "viewer" },
    },
  },
  plugins: [
    devtools({
      enabled: true,
      templates: {
        admin: {
          label: "Admin",
          emailPattern: "admin@test.local",
          user: { role: "admin" },
        },
      },
      editableFields: [
        {
          key: "role",
          label: "Role",
          type: "select",
          options: ["admin", "viewer"],
        },
      ],
    }),
  ],
} satisfies TestAuthOptions;

afterEach(() => vi.unstubAllEnvs());

describe("devtools server plugin", () => {
  it("keeps host and panel sessions current with a cookie cache", async () => {
    const app = await createTestAuth({
      ...roleOptions,
      session: { cookieCache: { enabled: true } },
    });
    const { user } = await app.json<CreateUserResponse>(
      app.post(ENDPOINTS.CREATE_USER, { template: "admin" }),
    );
    await app.post(ENDPOINTS.LOGIN, { userId: user.userId });
    const firstHostSession = await app.json<HostSession>(
      app.get("/get-session"),
    );
    expect(firstHostSession.user.role).toBe("admin");

    await app.post(ENDPOINTS.LOGIN, { userId: user.userId });
    await expect(app.json(app.get("/get-session"))).resolves.toMatchObject({
      session: { id: firstHostSession.session.id },
    });

    await app.post(ENDPOINTS.UPDATE_SESSION, { patch: { role: "viewer" } });
    await expect(app.json(app.get("/get-session"))).resolves.toMatchObject({
      user: { role: "viewer" },
    });
    await expect(app.json(app.get(ENDPOINTS.SESSION))).resolves.toMatchObject({
      session: { fields: { role: "viewer" } },
    });

    await app.post(ENDPOINTS.DELETE_USER, { userId: user.userId });
    expect(await app.json(app.get("/get-session"))).toBeNull();
    await expect(app.json(app.get(ENDPOINTS.SESSION))).resolves.toEqual({
      session: null,
    });
    expect(
      [...app.cookies.keys()].some((name) => name.includes("session")),
    ).toBe(false);
  });

  it("discovers configuration without client-side setup", async () => {
    const app = await createTestAuth(roleOptions);
    const response = await app.get(ENDPOINTS.CONFIG);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      enabled: true,
      templates: [{ key: "admin", label: "Admin" }],
      editableFields: [{ key: "role", type: "select" }],
      capabilities: { createUsers: true, deleteUsers: true, editSession: true },
    });
  });

  it("creates, switches to, edits, and deletes a managed user", async () => {
    const app = await createTestAuth(roleOptions);
    const createResponse = await app.post(ENDPOINTS.CREATE_USER, {
      template: "admin",
    });
    expect(createResponse.status).toBe(200);
    const { user } = (await createResponse.json()) as CreateUserResponse;
    expect(user.email).toMatch(/^admin\+.+@test\.local$/);

    await expect(
      app.json(app.get(ENDPOINTS.LIST_USERS)),
    ).resolves.toMatchObject([{ userId: user.userId, templateKey: "admin" }]);

    const loginResponse = await app.post(ENDPOINTS.LOGIN, {
      userId: user.userId,
    });
    expect(loginResponse.status).toBe(200);
    expect(loginResponse.headers.get("set-cookie")).toContain(
      "better-auth.session_token",
    );
    const loginPayload = (await loginResponse.json()) as {
      session: { fields: { role: string; session: Record<string, unknown> } };
    };
    expect(loginPayload).toMatchObject({
      session: { fields: { role: "admin" } },
    });
    expect(loginPayload.session.fields.session).not.toHaveProperty("token");

    const updateResponse = await app.post(ENDPOINTS.UPDATE_SESSION, {
      patch: { role: "viewer" },
    });
    expect(updateResponse.status).toBe(200);
    await expect(updateResponse.json()).resolves.toMatchObject({
      session: { fields: { role: "viewer" } },
    });
    await expect(app.json(app.get(ENDPOINTS.SESSION))).resolves.toMatchObject({
      session: { fields: { role: "viewer" } },
    });

    const deleteResponse = await app.post(ENDPOINTS.DELETE_USER, {
      userId: user.userId,
    });
    expect(deleteResponse.status).toBe(200);
    await expect(deleteResponse.json()).resolves.toEqual({ success: true });
    await expect(app.json(app.get(ENDPOINTS.LIST_USERS))).resolves.toEqual([]);
  });

  it("creates users when the app validates new user info", async () => {
    const sources: unknown[] = [];
    const app = await createTestAuth({
      user: {
        validateUserInfo: ({ source }) => {
          sources.push(source);
        },
      },
      plugins: [devtools({ enabled: true })],
    });

    const response = await app.post(ENDPOINTS.CREATE_USER, {
      template: "user",
    });

    expect(response.status).toBe(200);
    for (const source of sources) {
      expect(source).toEqual({ method: "devtools", action: "create-user" });
    }
  });

  it("rejects invalid templates and unmanaged session switching", async () => {
    const app = await createTestAuth(roleOptions);
    const invalidTemplate = await app.post(ENDPOINTS.CREATE_USER, {
      template: "owner",
    });
    expect(invalidTemplate.status).toBe(400);
    await expect(invalidTemplate.json()).resolves.toMatchObject({
      code: "INVALID_TEMPLATE",
    });

    for (const template of ["constructor", "toString", "__proto__"]) {
      const inherited = await app.post(ENDPOINTS.CREATE_USER, { template });
      expect(inherited.status).toBe(400);
    }

    const unmanagedLogin = await app.post(ENDPOINTS.LOGIN, {
      userId: "not-managed",
    });
    expect(unmanagedLogin.status).toBe(403);
  });

  it("rejects wrong field types before they reach the adapter", async () => {
    const app = await createTestAuth(roleOptions);
    const response = await app.post(ENDPOINTS.UPDATE_SESSION, {
      patch: { role: 123 },
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "INVALID_PATCH",
    });
  });

  it("rejects cross-origin writes", async () => {
    const app = await createTestAuth(roleOptions);
    const response = await app.post(
      ENDPOINTS.CREATE_USER,
      { template: "admin" },
      {
        headers: {
          origin: "https://attacker.example",
          "sec-fetch-site": "cross-site",
        },
      },
    );

    expect(response.status).toBe(403);
  });

  it("rejects writes without a browser origin", async () => {
    const app = await createTestAuth(roleOptions);
    const response = await app.post(
      ENDPOINTS.CREATE_USER,
      { template: "admin" },
      { headers: { origin: null, "sec-fetch-site": "none" } },
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      code: "UNTRUSTED_ORIGIN",
    });
  });

  it("cannot be enabled in production", async () => {
    const app = await createTestAuth(roleOptions);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DEV_AUTH_ENABLED", "true");

    const response = await app.get(ENDPOINTS.CONFIG);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      code: "FEATURE_DISABLED",
    });
  });

  it("enforces its own development rate limit", async () => {
    const app = await createTestAuth({
      plugins: [devtools({ enabled: true, rateLimit: { max: 2, window: 60 } })],
    });

    expect((await app.get(ENDPOINTS.CONFIG)).status).toBe(200);
    expect((await app.get(ENDPOINTS.CONFIG)).status).toBe(200);
    const limited = await app.get(ENDPOINTS.CONFIG);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    await expect(limited.json()).resolves.toMatchObject({
      code: "RATE_LIMITED",
      retryAfter: 60,
    });
  });

  it("removes secondary-storage sessions when deleting a managed user", async () => {
    const { entries, storage } = memorySecondaryStorage();
    const app = await createTestAuth({
      secondaryStorage: storage,
      plugins: [devtools({ enabled: true })],
    });
    const { user } = await app.json<CreateUserResponse>(
      app.post(ENDPOINTS.CREATE_USER, { template: "user" }),
    );
    await app.post(ENDPOINTS.LOGIN, { userId: user.userId });
    const sessionCookies = new Map(app.cookies);
    expect(entries.size).toBeGreaterThan(0);

    const deleted = await app.post(ENDPOINTS.DELETE_USER, {
      userId: user.userId,
    });
    expect(deleted.status).toBe(200);

    for (const [name, value] of sessionCookies) app.cookies.set(name, value);
    await expect(app.json(app.get(ENDPOINTS.SESSION))).resolves.toEqual({
      session: null,
    });
  });

  it("honors explicit unverified template values while protecting generated identity", async () => {
    const app = await createTestAuth({
      plugins: [
        devtools({
          enabled: true,
          templates: {
            unverified: {
              label: "Unverified",
              user: {
                emailVerified: false,
                email: "spoof@example.com",
                id: "spoof-id",
                name: "Explicit name",
              },
            },
            ordinary: { label: "Ordinary" },
          },
        }),
      ],
    });

    const unverified = await app.json<CreateUserResponse>(
      app.post(ENDPOINTS.CREATE_USER, { template: "unverified" }),
    );
    expect(unverified.user.userId).not.toBe("spoof-id");
    expect(unverified.user.email).toMatch(/^unverified\+.+@test\.local$/);
    await expect(
      app.json(app.post(ENDPOINTS.LOGIN, { userId: unverified.user.userId })),
    ).resolves.toMatchObject({
      session: { fields: { emailVerified: false, name: "Explicit name" } },
    });

    const ordinary = await app.json<CreateUserResponse>(
      app.post(ENDPOINTS.CREATE_USER, { template: "ordinary" }),
    );
    await expect(
      app.json(app.post(ENDPOINTS.LOGIN, { userId: ordinary.user.userId })),
    ).resolves.toMatchObject({ session: { fields: { emailVerified: true } } });
  });

  it("paginates and searches managed users beyond the legacy 100-user list", async () => {
    const app = await createTestAuth({
      plugins: [devtools({ enabled: true, rateLimit: false })],
    });
    const created: CreateUserResponse["user"][] = [];
    for (let index = 0; index < 105; index++) {
      const { user } = await app.json<CreateUserResponse>(
        app.post(ENDPOINTS.CREATE_USER, { template: "user" }),
      );
      created.push(user);
    }
    const legacy = await app.json<ListUsersResponse>(
      app.get(ENDPOINTS.LIST_USERS),
    );
    expect(legacy).toHaveLength(100);

    const collect = async (query: string, limit: number) => {
      const found: string[] = [];
      let cursor: string | null = null;
      do {
        const params = new URLSearchParams({ limit: String(limit) });
        if (query) params.set("query", query);
        if (cursor) params.set("cursor", cursor);
        const response = await app.get(`${ENDPOINTS.SEARCH_USERS}?${params}`);
        expect(response.status).toBe(200);
        const page = (await response.json()) as SearchUsersResponse;
        expect(page.users.length).toBeLessThanOrEqual(limit);
        found.push(...page.users.map((user) => user.userId));
        cursor = page.hasMore ? page.nextCursor : null;
      } while (cursor);
      return found;
    };

    const found = await collect("", 25);
    expect(found).toHaveLength(105);
    expect(new Set(found).size).toBe(105);
    expect(found).toContain(created[0].userId);
    await expect(
      app.json(
        app.get(
          `${ENDPOINTS.SEARCH_USERS}?query=${encodeURIComponent(created[0].email.toUpperCase())}&limit=10`,
        ),
      ),
    ).resolves.toMatchObject({
      users: [{ userId: created[0].userId }],
      hasMore: false,
    });
    expect(await collect("USER", 17)).toEqual(found);
    expect((await app.get(`${ENDPOINTS.SEARCH_USERS}?limit=5000`)).status).toBe(
      400,
    );
  });

  it("preserves the not-found code when a user disappears during an edit", async () => {
    const app = await createTestAuth(roleOptions);
    const { user } = await app.json<CreateUserResponse>(
      app.post(ENDPOINTS.CREATE_USER, { template: "admin" }),
    );
    await app.post(ENDPOINTS.LOGIN, { userId: user.userId });
    vi.spyOn(
      (await app.auth.$context).internalAdapter,
      "updateUser",
    ).mockResolvedValueOnce(null as never);

    const response = await app.post(ENDPOINTS.UPDATE_SESSION, {
      patch: { role: "viewer" },
    });

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      code: "USER_NOT_FOUND",
    });
  });

  it("edits and deletes active versus inactive users with cached secondary-storage sessions", async () => {
    const app = await createTestAuth({
      ...roleOptions,
      session: { cookieCache: { enabled: true } },
      secondaryStorage: memorySecondaryStorage().storage,
    });
    const first = await app.json<CreateUserResponse>(
      app.post(ENDPOINTS.CREATE_USER, { template: "admin" }),
    );
    const second = await app.json<CreateUserResponse>(
      app.post(ENDPOINTS.CREATE_USER, { template: "admin" }),
    );
    await app.post(ENDPOINTS.LOGIN, { userId: first.user.userId });
    const before = await app.json<HostSession>(app.get("/get-session"));

    await app.post(ENDPOINTS.UPDATE_SESSION, { patch: { role: "viewer" } });
    await expect(app.json(app.get("/get-session"))).resolves.toMatchObject({
      user: { role: "viewer" },
    });

    await app.post(ENDPOINTS.DELETE_USER, { userId: second.user.userId });
    await expect(app.json(app.get("/get-session"))).resolves.toMatchObject({
      session: { id: before.session.id },
      user: { id: first.user.userId, role: "viewer" },
    });

    await app.post(ENDPOINTS.DELETE_USER, { userId: first.user.userId });
    expect(await app.json(app.get("/get-session"))).toBeNull();
    expect(
      [...app.cookies.keys()].some((name) => name.includes("session")),
    ).toBe(false);
  });

  it("reports a missing DevTools table before any request succeeds", async () => {
    const app = await createTestAuth(
      { plugins: [devtools({ enabled: true })] },
      { migrate: false },
    );

    const outcome = await app.get(ENDPOINTS.CONFIG).then(
      async (response) => ({
        status: response.status,
        body: await response.json(),
      }),
      (error: unknown) => ({ startupError: String(error) }),
    );

    if ("startupError" in outcome) {
      expect(outcome.startupError).toMatch(/devtoolsUser/);
    } else {
      expect(outcome).toMatchObject({
        status: 500,
        body: { code: "MIGRATION_REQUIRED" },
      });
    }
  });

  it("keeps custom application-data hooks and per-session edit restrictions", async () => {
    const profile = new Map<string, string>();
    let editable = true;
    const app = await createTestAuth({
      plugins: [
        devtools({
          enabled: true,
          editableFields: [
            { key: "profileNote", label: "Profile note", type: "string" },
          ],
          async getSessionView({ userId }) {
            return {
              userId,
              fields: { profileNote: profile.get(userId) ?? "" },
              editableFields: editable ? ["profileNote"] : [],
            };
          },
          async patchSession({ userId, patch }) {
            profile.set(userId, String(patch.profileNote));
            return {
              userId,
              fields: { profileNote: profile.get(userId) ?? "" },
              editableFields: ["profileNote"],
            };
          },
        }),
      ],
    });
    const { user } = await app.json<CreateUserResponse>(
      app.post(ENDPOINTS.CREATE_USER, { template: "user" }),
    );
    await app.post(ENDPOINTS.LOGIN, { userId: user.userId });
    await expect(app.json(app.get(ENDPOINTS.CONFIG))).resolves.toMatchObject({
      capabilities: { editTarget: "custom" },
    });

    const patch = await app.post(ENDPOINTS.UPDATE_SESSION, {
      patch: { profileNote: "Lives in app storage" },
    });
    expect(patch.status).toBe(200);
    expect(profile.get(user.userId)).toBe("Lives in app storage");
    const host = await app.json<HostSession>(app.get("/get-session"));
    expect(host.user).not.toHaveProperty("profileNote");

    editable = false;
    const denied = await app.post(ENDPOINTS.UPDATE_SESSION, {
      patch: { profileNote: "Should not write" },
    });
    expect(denied.status).toBe(400);
    await expect(denied.json()).resolves.toMatchObject({
      code: "INVALID_PATCH",
    });
    expect(profile.get(user.userId)).toBe("Lives in app storage");
  });

  it("expires the server session while the browser keeps its cookie", async () => {
    const app = await createTestAuth({
      session: { cookieCache: { enabled: true } },
      user: { additionalFields: { bio: { type: "string", required: false } } },
      plugins: [
        devtools({
          enabled: true,
          templates: {
            user: { label: "Long bio", user: { bio: "x".repeat(6_000) } },
          },
        }),
      ],
    });
    const { user } = await app.json<CreateUserResponse>(
      app.post(ENDPOINTS.CREATE_USER, { template: "user" }),
    );
    await app.post(ENDPOINTS.LOGIN, { userId: user.userId });
    expect(await app.json(app.get("/get-session"))).not.toBeNull();
    expect([...app.cookies.keys()]).toContain("better-auth.session_data.0");

    const expired = await app.post(ENDPOINTS.EXPIRE_SESSION, {});

    expect(expired.status).toBe(200);
    expect([...app.cookies.keys()]).toContain("better-auth.session_token");
    expect(await app.json(app.get("/get-session"))).toBeNull();
    const again = await app.post(ENDPOINTS.EXPIRE_SESSION, {});
    expect(again.status).toBe(401);
  });

  it("switches to unmanaged users only when switchToAnyUser is set", async () => {
    const managedOnly = await createTestAuth({
      emailAndPassword: { enabled: true },
      plugins: [devtools({ enabled: true })],
    });
    const closed = await managedOnly.json<{ user: { id: string } }>(
      managedOnly.auth.api.signUpEmail({
        body: {
          email: "real@example.com",
          password: "password1234",
          name: "Real",
        },
        asResponse: true,
      }),
    );
    expect((await managedOnly.get(ENDPOINTS.SEARCH_ALL_USERS)).status).toBe(
      403,
    );
    expect(
      (await managedOnly.post(ENDPOINTS.LOGIN, { userId: closed.user.id }))
        .status,
    ).toBe(403);

    const app = await createTestAuth({
      emailAndPassword: { enabled: true },
      plugins: [devtools({ enabled: true, switchToAnyUser: true })],
    });
    const real = await app.json<{ user: { id: string } }>(
      app.auth.api.signUpEmail({
        body: {
          email: "real@example.com",
          password: "password1234",
          name: "Real",
        },
        asResponse: true,
      }),
    );
    await app.post(ENDPOINTS.CREATE_USER, { template: "user" });
    await expect(app.json(app.get(ENDPOINTS.CONFIG))).resolves.toMatchObject({
      capabilities: { switchToAnyUser: true },
    });

    const search = await app.json<SearchAllUsersResponse>(
      app.get(`${ENDPOINTS.SEARCH_ALL_USERS}?query=REAL`),
    );
    expect(search).toEqual({
      users: [
        { userId: real.user.id, email: "real@example.com", label: "Real" },
      ],
      hasMore: false,
      nextCursor: null,
    });
    const login = await app.post(ENDPOINTS.LOGIN, { userId: real.user.id });
    expect(login.status).toBe(200);
    await expect(app.json(app.get("/get-session"))).resolves.toMatchObject({
      user: { email: "real@example.com" },
    });
    expect(
      (await app.post(ENDPOINTS.DELETE_USER, { userId: real.user.id })).status,
    ).toBe(403);
  });
});
