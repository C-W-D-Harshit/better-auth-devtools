import type { DBAdapter } from "better-auth";
import type {
  DevtoolsOrganizationMembership,
  DevtoolsOrganizationTemplate,
} from "./types.js";

interface OrganizationRow {
  id: string;
  name: string;
  slug: string;
}

interface MemberRow {
  organizationId: string;
  role: string;
}

function findOrganizationBySlug(adapter: DBAdapter, slug: string) {
  return adapter.findOne<OrganizationRow>({
    model: "organization",
    where: [{ field: "slug", value: slug }],
  });
}

export async function joinTemplateOrganization(
  adapter: DBAdapter,
  userId: string,
  template: DevtoolsOrganizationTemplate,
) {
  const organization =
    (await findOrganizationBySlug(adapter, template.slug)) ??
    (await adapter.create<
      { name: string; slug: string; createdAt: Date },
      OrganizationRow
    >({
      model: "organization",
      data: {
        name: template.name ?? template.slug,
        slug: template.slug,
        createdAt: new Date(),
      },
    }));
  await adapter.create({
    model: "member",
    data: {
      organizationId: organization.id,
      userId,
      role: template.role ?? "member",
      createdAt: new Date(),
    },
  });
}

export async function templateOrganizationId(
  adapter: DBAdapter,
  template: DevtoolsOrganizationTemplate | undefined,
) {
  if (!template) return undefined;
  return (await findOrganizationBySlug(adapter, template.slug))?.id;
}

export async function listMemberships(
  adapter: DBAdapter,
  userId: string,
): Promise<DevtoolsOrganizationMembership[]> {
  const members = await adapter.findMany<MemberRow>({
    model: "member",
    where: [{ field: "userId", value: userId }],
    limit: 50,
  });
  if (members.length === 0) return [];
  const organizations = await adapter.findMany<OrganizationRow>({
    model: "organization",
    where: [
      {
        field: "id",
        operator: "in",
        value: members.map((member) => member.organizationId),
      },
    ],
  });
  const byId = new Map(organizations.map((org) => [org.id, org]));
  return members.flatMap((member) => {
    const organization = byId.get(member.organizationId);
    return organization
      ? [
          {
            id: organization.id,
            name: organization.name,
            slug: organization.slug,
            role: member.role,
          },
        ]
      : [];
  });
}

export function leaveAllOrganizations(adapter: DBAdapter, userId: string) {
  return adapter.deleteMany({
    model: "member",
    where: [{ field: "userId", value: userId }],
  });
}
