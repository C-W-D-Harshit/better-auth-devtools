import type { DBAdapter } from "better-auth";
import type {
  DevtoolsOrganizationMembership,
  DevtoolsOrganizationTemplate,
} from "./types.js";

const PAGE_SIZE = 100;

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
    (await adapter
      .create<{ name: string; slug: string; createdAt: Date }, OrganizationRow>(
        {
          model: "organization",
          data: {
            name: template.name ?? template.slug,
            slug: template.slug,
            createdAt: new Date(),
          },
        },
      )
      .catch(async (error: unknown) => {
        const concurrent = await findOrganizationBySlug(adapter, template.slug);
        if (concurrent) return concurrent;
        throw error;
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
  userId: string,
  template: DevtoolsOrganizationTemplate | undefined,
) {
  if (!template) return undefined;
  const organization = await findOrganizationBySlug(adapter, template.slug);
  if (!organization) return undefined;
  const membership = await adapter.count({
    model: "member",
    where: [
      { field: "organizationId", value: organization.id },
      { field: "userId", value: userId },
    ],
  });
  return membership > 0 ? organization.id : undefined;
}

export async function listMemberships(
  adapter: DBAdapter,
  userId: string,
): Promise<DevtoolsOrganizationMembership[]> {
  const members: MemberRow[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await adapter.findMany<MemberRow>({
      model: "member",
      where: [{ field: "userId", value: userId }],
      limit: PAGE_SIZE,
      offset,
    });
    members.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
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
    limit: members.length,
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
