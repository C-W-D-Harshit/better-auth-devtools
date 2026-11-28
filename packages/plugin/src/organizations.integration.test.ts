import { organization } from "better-auth/plugins";
import { describe, expect, it } from "vitest";
import { ENDPOINTS } from "./endpoints.js";
import type { CreateUserResponse, SessionResponse } from "./payloads.js";
import { devtools } from "./server-plugin.js";
import { createTestAuth } from "./test-support/test-auth.js";

const organizationOptions = {
  plugins: [
    organization(),
    devtools({
      enabled: true,
      templates: {
        owner: {
          label: "Acme owner",
          organization: { slug: "acme", name: "Acme", role: "owner" },
        },
        member: { label: "Acme member", organization: { slug: "acme" } },
        solo: { label: "No organization" },
      },
    }),
  ],
};

describe("organization templates", () => {
  it("creates members of a shared organization and activates it on switch", async () => {
    const app = await createTestAuth(organizationOptions);
    await expect(app.json(app.get(ENDPOINTS.CONFIG))).resolves.toMatchObject({
      capabilities: { organizations: true },
    });

    const owner = await app.json<CreateUserResponse>(
      app.post(ENDPOINTS.CREATE_USER, { template: "owner" }),
    );
    const member = await app.json<CreateUserResponse>(
      app.post(ENDPOINTS.CREATE_USER, { template: "member" }),
    );

    await app.post(ENDPOINTS.LOGIN, { userId: member.user.userId });
    const memberSession = await app.json<SessionResponse>(
      app.get(ENDPOINTS.SESSION),
    );
    expect(memberSession.organizations).toEqual([
      expect.objectContaining({ slug: "acme", name: "Acme", role: "member" }),
    ]);
    expect(memberSession.activeOrganizationId).toBe(
      memberSession.organizations?.[0].id,
    );

    await app.post(ENDPOINTS.LOGIN, { userId: owner.user.userId });
    const ownerSession = await app.json<SessionResponse>(
      app.get(ENDPOINTS.SESSION),
    );
    expect(ownerSession.organizations).toEqual([
      {
        id: memberSession.activeOrganizationId,
        slug: "acme",
        name: "Acme",
        role: "owner",
      },
    ]);
    await expect(
      app.json(app.get("/organization/get-full-organization")),
    ).resolves.toMatchObject({ slug: "acme" });
  });

  it("lists every membership beyond the adapter's default page size", async () => {
    const app = await createTestAuth(organizationOptions);
    const { user } = await app.json<CreateUserResponse>(
      app.post(ENDPOINTS.CREATE_USER, { template: "solo" }),
    );
    const { adapter } = await app.auth.$context;
    for (let index = 0; index < 101; index++) {
      const org = await adapter.create<
        { name: string; slug: string; createdAt: Date },
        { id: string }
      >({
        model: "organization",
        data: {
          name: `Org ${index}`,
          slug: `org-${index}`,
          createdAt: new Date(),
        },
      });
      await adapter.create({
        model: "member",
        data: {
          organizationId: org.id,
          userId: user.userId,
          role: "member",
          createdAt: new Date(),
        },
      });
    }
    await app.post(ENDPOINTS.LOGIN, { userId: user.userId });

    const session = await app.json<SessionResponse>(app.get(ENDPOINTS.SESSION));

    expect(session.organizations).toHaveLength(101);
  });

  it("leaves organizations when a managed user is deleted", async () => {
    const app = await createTestAuth(organizationOptions);
    const { user } = await app.json<CreateUserResponse>(
      app.post(ENDPOINTS.CREATE_USER, { template: "owner" }),
    );
    const context = await app.auth.$context;

    await app.post(ENDPOINTS.DELETE_USER, { userId: user.userId });

    await expect(
      context.adapter.count({
        model: "member",
        where: [{ field: "userId", value: user.userId }],
      }),
    ).resolves.toBe(0);
  });

  it("refuses organization templates without the organization plugin", async () => {
    const app = await createTestAuth({
      plugins: [
        devtools({
          enabled: true,
          templates: {
            owner: { label: "Owner", organization: { slug: "acme" } },
          },
        }),
      ],
    });

    await expect(app.get(ENDPOINTS.CONFIG)).rejects.toThrow(
      /requires the organization plugin/,
    );
  });
});
