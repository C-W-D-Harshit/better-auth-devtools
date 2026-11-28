import type { BetterAuthPlugin, DBAdapter } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  formCsrfMiddleware,
  getSessionFromCtx,
  originCheckMiddleware,
} from "better-auth/api";
import {
  createSessionStore,
  deleteSessionCookie,
  expireCookie,
  setSessionCookie,
} from "better-auth/cookies";
import * as z from "zod";
import { ENDPOINTS } from "./endpoints.js";
import { ErrorCode } from "./errors.js";
import { isDevtoolsEnabled } from "./guards.js";
import {
  joinTemplateOrganization,
  leaveAllOrganizations,
  listMemberships,
  templateOrganizationId,
} from "./organizations.js";
import type {
  DevtoolsOptions,
  DevtoolsSessionPatch,
  DevtoolsSessionView,
  EditableFieldConfig,
  ManagedTestUserRecord,
  ManagedTestUserTemplate,
} from "./types.js";
import { filterAllowedPatchKeys, isValidTemplateKey } from "./validation.js";

const DEFAULT_TEMPLATES = {
  user: { label: "Test User" },
} as const satisfies Record<string, ManagedTestUserTemplate>;

const SENSITIVE_USER_KEYS = new Set([
  "token",
  "password",
  "secret",
  "authorization",
  "cookie",
  "apikey",
  "privatekey",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "clientsecret",
]);

const createUserBody = z.object({ template: z.string().min(1) });
const deleteUserBody = z.object({ userId: z.string().min(1) });
const loginBody = z.object({ userId: z.string().min(1) });
const updateSessionBody = z.object({
  patch: z.record(z.string(), z.unknown()),
});
const searchAllUsersQuery = z.object({
  query: z.string().max(100).optional(),
  cursor: z.string().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});
const searchUsersQuery = z.object({
  query: z.string().max(100).optional(),
  cursor: z.string().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

function missingMigration(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    code?: unknown;
    message?: unknown;
    cause?: unknown;
  };
  if (candidate.code === "P2021") return true;
  if (
    candidate.code === "42P01" &&
    /devtools.?user/i.test(String(candidate.message))
  )
    return true;
  if (/no such table:.*devtools.?user/i.test(String(candidate.message)))
    return true;
  return candidate.cause !== error && missingMigration(candidate.cause);
}

function freshSession(ctx: Parameters<typeof getSessionFromCtx>[0]) {
  // An earlier Better Auth hook may have populated this request from cookie cache.
  ctx.context.session = null;
  return getSessionFromCtx(ctx, { disableCookieCache: true });
}

type HttpErrorStatus =
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "TOO_MANY_REQUESTS"
  | "INTERNAL_SERVER_ERROR";

function fail(
  status: HttpErrorStatus,
  code: (typeof ErrorCode)[keyof typeof ErrorCode],
  message: string,
): never {
  throw new APIError(status, { code, message });
}

const trustedRequestMiddleware = createAuthMiddleware(async (ctx) => {
  const requestOrigin = ctx.request?.headers.get("origin");
  if (!requestOrigin) {
    fail(
      "FORBIDDEN",
      ErrorCode.UNTRUSTED_ORIGIN,
      "DevTools writes require a trusted browser origin.",
    );
  }
  if (
    !ctx.context.isTrustedOrigin(requestOrigin, { allowRelativePaths: false })
  ) {
    fail(
      "FORBIDDEN",
      ErrorCode.UNTRUSTED_ORIGIN,
      "The request origin is not trusted.",
    );
  }
});

function toManagedTestUserRecord(
  record: Record<string, unknown>,
): ManagedTestUserRecord {
  return {
    id: String(record.id),
    userId: String(record.userId),
    templateKey: String(record.templateKey),
    label: String(record.label),
    email: String(record.email),
    createdAt:
      record.createdAt instanceof Date
        ? record.createdAt.toISOString()
        : String(record.createdAt),
  };
}

function createEmail(templateKey: string, template: ManagedTestUserTemplate) {
  const random = globalThis.crypto.randomUUID().slice(0, 8);
  const suffix = `${Date.now().toString(36)}-${random}`;
  const safeKey = templateKey.toLowerCase().replace(/[^a-z0-9._-]/g, "-");

  if (!template.emailPattern) {
    return `${safeKey}+${suffix}@test.local`;
  }
  if (template.emailPattern.includes("{{n}}")) {
    return template.emailPattern.replaceAll("{{n}}", suffix);
  }

  const at = template.emailPattern.lastIndexOf("@");
  return at > 0
    ? `${template.emailPattern.slice(0, at)}+${suffix}${template.emailPattern.slice(at)}`
    : `${template.emailPattern}+${suffix}`;
}

async function searchPage(
  adapter: DBAdapter,
  {
    model,
    fields,
    query,
    cursor,
    limit,
  }: {
    model: string;
    fields: string[];
    query?: string;
    cursor?: string;
    limit: number;
  },
) {
  const cursorWhere = cursor
    ? [{ field: "id", operator: "gt" as const, value: cursor }]
    : [];
  const search = query?.trim();
  const records = await adapter.findMany<Record<string, unknown>>({
    model,
    where: search
      ? [
          ...cursorWhere,
          ...fields.map((field) => ({
            field,
            operator: "contains" as const,
            value: search,
            mode: "insensitive" as const,
            connector: "OR" as const,
          })),
        ]
      : cursorWhere,
    limit: limit + 1,
    sortBy: { field: "id", direction: "asc" },
  });
  const hasMore = records.length > limit;
  const page = records.slice(0, limit);
  return {
    records: page,
    hasMore,
    nextCursor: hasMore ? String(page.at(-1)!.id) : null,
  };
}

function defaultSessionView<
  TFields extends Record<string, unknown>,
  TEditableKey extends keyof TFields & string,
>(
  user: Record<string, unknown>,
  session: Record<string, unknown>,
  editableFields: EditableFieldConfig<TEditableKey>[],
): DevtoolsSessionView<TFields, TEditableKey> {
  const safeUser = Object.fromEntries(
    Object.entries(user).filter(
      ([key]) =>
        !SENSITIVE_USER_KEYS.has(
          key.replaceAll(/[^a-z0-9]/gi, "").toLowerCase(),
        ),
    ),
  );
  const safeSession = Object.fromEntries(
    [
      "id",
      "userId",
      "expiresAt",
      "createdAt",
      "updatedAt",
      "ipAddress",
      "userAgent",
      "activeOrganizationId",
    ].flatMap((key) => (key in session ? [[key, session[key]]] : [])),
  );

  return {
    userId: String(user.id),
    email: typeof user.email === "string" ? user.email : undefined,
    label: typeof user.name === "string" ? user.name : undefined,
    fields: {
      ...safeUser,
      session: safeSession,
    } as unknown as TFields,
    editableFields: editableFields.map((field) => field.key),
  };
}

function isValidFieldValue(field: EditableFieldConfig, value: unknown) {
  if (field.validate && !field.validate(value)) {
    return false;
  }

  switch (field.type ?? "string") {
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "select":
      return (
        typeof value === "string" && Boolean(field.options?.includes(value))
      );
    default:
      return typeof value === "string";
  }
}

export const devtools = <
  TTemplates extends Record<string, ManagedTestUserTemplate> =
    typeof DEFAULT_TEMPLATES,
  TFields extends Record<string, unknown> = Record<string, unknown>,
  TEditableKey extends keyof TFields & string = keyof TFields & string,
>(
  config: DevtoolsOptions<TTemplates, TFields, TEditableKey> = {},
) => {
  const templates = (config.templates ?? DEFAULT_TEMPLATES) as TTemplates;
  const editableFields = config.editableFields ?? [];
  const configuredRateLimit =
    config.rateLimit === false ? null : config.rateLimit;
  const rateLimitMax = configuredRateLimit?.max ?? 60;
  const rateLimitWindowMs = (configuredRateLimit?.window ?? 60) * 1_000;
  let rateLimitState = { count: 0, resetAt: 0 };

  if (rateLimitMax < 1 || rateLimitWindowMs < 1_000) {
    throw new Error(
      "Better Auth DevTools rateLimit requires max >= 1 and window >= 1 second.",
    );
  }

  const devtoolsRequestMiddleware = createAuthMiddleware(async () => {
    if (!isDevtoolsEnabled(config.enabled)) {
      fail(
        "FORBIDDEN",
        ErrorCode.FEATURE_DISABLED,
        "Better Auth DevTools is unavailable in this environment.",
      );
    }

    if (config.rateLimit === false) return;
    const now = Date.now();
    if (now >= rateLimitState.resetAt) {
      rateLimitState = { count: 0, resetAt: now + rateLimitWindowMs };
    }
    rateLimitState.count += 1;
    if (rateLimitState.count > rateLimitMax) {
      const retryAfter = Math.max(
        1,
        Math.ceil((rateLimitState.resetAt - now) / 1_000),
      );
      throw new APIError(
        "TOO_MANY_REQUESTS",
        {
          code: ErrorCode.RATE_LIMITED,
          message:
            "Too many DevTools requests. Wait for the current rate-limit window.",
          retryAfter,
        },
        { "Retry-After": String(retryAfter) },
      );
    }
  });
  const editableKeys = new Set<string>();
  for (const field of editableFields) {
    if (editableKeys.has(field.key)) {
      throw new Error(`Duplicate Better Auth DevTools field: ${field.key}`);
    }
    if (
      field.type === "select" &&
      (!field.options || field.options.length === 0)
    ) {
      throw new Error(
        `Better Auth DevTools select field "${field.key}" requires options.`,
      );
    }
    editableKeys.add(field.key);
  }
  const writeMiddleware = [
    devtoolsRequestMiddleware,
    trustedRequestMiddleware,
    originCheckMiddleware,
    formCsrfMiddleware,
  ];
  const organizationTemplates = Object.entries(templates).filter(
    ([, template]) => template.organization,
  );

  return {
    id: "better-auth-devtools",

    init(context) {
      if (
        organizationTemplates.length > 0 &&
        !context.hasPlugin("organization")
      ) {
        throw new Error(
          `Better Auth DevTools template "${organizationTemplates[0][0]}" sets organization, which requires the organization plugin.`,
        );
      }
    },

    schema: {
      devtoolsUser: {
        fields: {
          userId: {
            type: "string",
            required: true,
            unique: true,
            references: {
              model: "user",
              field: "id",
              onDelete: "cascade",
            },
          },
          templateKey: { type: "string", required: true },
          label: { type: "string", required: true },
          email: { type: "string", required: true, unique: true },
          createdAt: { type: "date", required: true },
          updatedAt: { type: "date", required: true },
        },
        modelName: "devtoolsUser",
      },
    },

    endpoints: {
      getDevtoolsConfig: createAuthEndpoint(
        ENDPOINTS.CONFIG,
        { method: "GET", use: [devtoolsRequestMiddleware] },
        async (ctx) => {
          try {
            await ctx.context.adapter.count({ model: "devtoolsUser" });
          } catch (error) {
            if (missingMigration(error)) {
              fail(
                "INTERNAL_SERVER_ERROR",
                ErrorCode.MIGRATION_REQUIRED,
                "The DevTools user table is missing. Run the Better Auth migration.",
              );
            }
            ctx.context.logger.error(
              "Better Auth DevTools configuration check failed",
              error,
            );
            fail(
              "INTERNAL_SERVER_ERROR",
              ErrorCode.INVALID_CONFIG,
              "Could not check the DevTools configuration. Check the server log.",
            );
          }

          return ctx.json({
            enabled: true as const,
            templates: Object.entries(templates).map(([key, template]) => ({
              key,
              label: template.label,
            })),
            editableFields: editableFields.map((field) => ({
              key: field.key,
              label: field.label,
              type: field.type,
              options: field.options,
            })),
            capabilities: {
              createUsers: true as const,
              deleteUsers: true as const,
              editSession: editableFields.length > 0,
              editTarget: config.patchSession
                ? ("custom" as const)
                : ("user" as const),
              organizations: ctx.context.hasPlugin("organization"),
              switchToAnyUser: config.switchToAnyUser === true,
              expireSession: true as const,
            },
          });
        },
      ),

      listDevtoolsUsers: createAuthEndpoint(
        ENDPOINTS.LIST_USERS,
        { method: "GET", use: [devtoolsRequestMiddleware] },
        async (ctx) => {
          const users = await ctx.context.adapter.findMany({
            model: "devtoolsUser",
            limit: 100,
            sortBy: { field: "createdAt", direction: "desc" },
          });

          return ctx.json(
            (users as Record<string, unknown>[]).map(toManagedTestUserRecord),
          );
        },
      ),

      searchDevtoolsUsers: createAuthEndpoint(
        ENDPOINTS.SEARCH_USERS,
        {
          method: "GET",
          query: searchUsersQuery,
          use: [devtoolsRequestMiddleware],
        },
        async (ctx) => {
          const { records, hasMore, nextCursor } = await searchPage(
            ctx.context.adapter,
            {
              model: "devtoolsUser",
              fields: ["label", "email", "templateKey"],
              ...ctx.query,
            },
          );
          return ctx.json({
            users: records.map(toManagedTestUserRecord),
            hasMore,
            nextCursor,
          });
        },
      ),

      searchAllDevtoolsUsers: createAuthEndpoint(
        ENDPOINTS.SEARCH_ALL_USERS,
        {
          method: "GET",
          query: searchAllUsersQuery,
          use: [devtoolsRequestMiddleware],
        },
        async (ctx) => {
          if (!config.switchToAnyUser) {
            fail(
              "FORBIDDEN",
              ErrorCode.UNMANAGED_USER,
              "Set switchToAnyUser: true to list every user.",
            );
          }
          const { records, hasMore, nextCursor } = await searchPage(
            ctx.context.adapter,
            { model: "user", fields: ["name", "email"], ...ctx.query },
          );
          return ctx.json({
            users: records.map((user) => ({
              userId: String(user.id),
              email: String(user.email),
              label: typeof user.name === "string" ? user.name : "",
            })),
            hasMore,
            nextCursor,
          });
        },
      ),

      createDevtoolsUser: createAuthEndpoint(
        ENDPOINTS.CREATE_USER,
        {
          method: "POST",
          body: createUserBody,
          use: writeMiddleware,
        },
        async (ctx) => {
          const templateKey = ctx.body.template;
          if (!isValidTemplateKey(templateKey, templates)) {
            fail(
              "BAD_REQUEST",
              ErrorCode.INVALID_TEMPLATE,
              "Choose one of the configured test-user templates.",
            );
          }

          const template = templates[templateKey];
          const email = createEmail(templateKey, template);
          let createdUserId: string | undefined;
          const removeUser = async (userId: string) => {
            if (ctx.context.hasPlugin("organization")) {
              await leaveAllOrganizations(ctx.context.adapter, userId);
            }
            await ctx.context.internalAdapter.deleteUser(userId);
          };

          try {
            const result = config.createManagedUser
              ? await config.createManagedUser({
                  templateKey,
                  template: template as TTemplates[keyof TTemplates & string],
                  email,
                })
              : await ctx.context.internalAdapter.createUser(
                  {
                    ...Object.fromEntries(
                      Object.entries(template.user ?? {}).filter(
                        ([key]) =>
                          ![
                            "id",
                            "userId",
                            "email",
                            "createdAt",
                            "updatedAt",
                            "templateKey",
                          ].includes(key),
                      ),
                    ),
                    emailVerified:
                      typeof template.user?.emailVerified === "boolean"
                        ? template.user.emailVerified
                        : true,
                    name:
                      typeof template.user?.name === "string"
                        ? template.user.name
                        : template.label,
                    email,
                  },
                  { method: "devtools" },
                );

            const userId: string =
              "userId" in result ? result.userId : result.id;
            createdUserId = userId;
            if (template.organization) {
              await joinTemplateOrganization(
                ctx.context.adapter,
                userId,
                template.organization,
              );
            }
            const resultEmail =
              typeof result.email === "string" ? result.email : email;
            const resultLabel =
              "label" in result && typeof result.label === "string"
                ? result.label
                : template.label;
            const now = new Date();
            const record = await ctx.context.adapter.create({
              model: "devtoolsUser",
              data: {
                userId,
                templateKey,
                label: resultLabel,
                email: resultEmail,
                createdAt: now,
                updatedAt: now,
              },
            });

            return ctx.json({
              user: toManagedTestUserRecord(record as Record<string, unknown>),
            });
          } catch (error) {
            if (createdUserId) {
              await removeUser(createdUserId).catch((cleanupError: unknown) =>
                ctx.context.logger.error(
                  "Better Auth DevTools failed to roll back a managed user",
                  cleanupError,
                ),
              );
            }
            ctx.context.logger.error(
              "Better Auth DevTools failed to create a managed user",
              error,
            );
            fail(
              "INTERNAL_SERVER_ERROR",
              ErrorCode.CREATION_FAILED,
              "Could not create the test user. Check the server log.",
            );
          }
        },
      ),

      deleteDevtoolsUser: createAuthEndpoint(
        ENDPOINTS.DELETE_USER,
        {
          method: "POST",
          body: deleteUserBody,
          use: writeMiddleware,
        },
        async (ctx) => {
          const managed = await ctx.context.adapter.findOne({
            model: "devtoolsUser",
            where: [{ field: "userId", value: ctx.body.userId }],
          });
          if (!managed) {
            fail(
              "FORBIDDEN",
              ErrorCode.UNMANAGED_USER,
              "Only DevTools-managed users can be deleted.",
            );
          }

          const managedUser = toManagedTestUserRecord(
            managed as Record<string, unknown>,
          );
          await config.beforeDeleteManagedUser?.({
            userId: ctx.body.userId,
            managedUser,
          });
          const current = await freshSession(ctx);
          const deletingCurrent = current?.user.id === ctx.body.userId;
          if (ctx.context.hasPlugin("organization")) {
            await leaveAllOrganizations(ctx.context.adapter, ctx.body.userId);
          }
          await ctx.context.internalAdapter.deleteUser(ctx.body.userId);
          await ctx.context.internalAdapter.deleteUserSessions(ctx.body.userId);
          await ctx.context.adapter.deleteMany({
            model: "devtoolsUser",
            where: [{ field: "userId", value: ctx.body.userId }],
          });
          if (deletingCurrent) deleteSessionCookie(ctx);

          return ctx.json({ success: true as const });
        },
      ),

      devtoolsLogin: createAuthEndpoint(
        ENDPOINTS.LOGIN,
        {
          method: "POST",
          body: loginBody,
          use: writeMiddleware,
        },
        async (ctx) => {
          const userId = ctx.body.userId;
          const managed = await ctx.context.adapter.findOne<
            Record<string, unknown>
          >({
            model: "devtoolsUser",
            where: [{ field: "userId", value: userId }],
          });
          if (!managed && !config.switchToAnyUser) {
            fail(
              "FORBIDDEN",
              ErrorCode.UNMANAGED_USER,
              "Only DevTools-managed users can be switched to.",
            );
          }
          const managedUser = managed ? toManagedTestUserRecord(managed) : null;

          try {
            const user = await ctx.context.internalAdapter.findUserById(userId);
            if (!user) {
              fail(
                "NOT_FOUND",
                ErrorCode.USER_NOT_FOUND,
                "The managed test user no longer exists.",
              );
            }

            const current = await freshSession(ctx);
            const activeOrganizationId =
              managedUser && ctx.context.hasPlugin("organization")
                ? await templateOrganizationId(
                    ctx.context.adapter,
                    userId,
                    templates[managedUser.templateKey]?.organization,
                  )
                : undefined;
            const session =
              current?.user.id === userId
                ? current.session
                : await ctx.context.internalAdapter.createSession(
                    userId,
                    false,
                    activeOrganizationId ? { activeOrganizationId } : undefined,
                  );
            await setSessionCookie(ctx, { session, user });
            const sessionView = config.getSessionView
              ? await config.getSessionView({ userId, sessionId: session.id })
              : defaultSessionView(
                  user as Record<string, unknown>,
                  session as Record<string, unknown>,
                  editableFields,
                );

            return ctx.json({
              session: sessionView,
              managedUser: managedUser ?? undefined,
            });
          } catch (error) {
            if (error instanceof APIError) {
              throw error;
            }
            ctx.context.logger.error(
              "Better Auth DevTools failed to switch sessions",
              error,
            );
            fail(
              "INTERNAL_SERVER_ERROR",
              ErrorCode.SESSION_CREATION_FAILED,
              "Could not switch sessions. Check the server log.",
            );
          }
        },
      ),

      getDevtoolsSession: createAuthEndpoint(
        ENDPOINTS.SESSION,
        { method: "GET", use: [devtoolsRequestMiddleware] },
        async (ctx) => {
          const current = await freshSession(ctx);
          if (!current) {
            return ctx.json({ session: null });
          }

          try {
            const sessionView = config.getSessionView
              ? await config.getSessionView({
                  userId: current.user.id,
                  sessionId: current.session.id,
                })
              : defaultSessionView(
                  current.user as Record<string, unknown>,
                  current.session as Record<string, unknown>,
                  editableFields,
                );

            const managed = await ctx.context.adapter.findOne<
              Record<string, unknown>
            >({
              model: "devtoolsUser",
              where: [{ field: "userId", value: current.user.id }],
            });
            const organizations = ctx.context.hasPlugin("organization")
              ? {
                  organizations: await listMemberships(
                    ctx.context.adapter,
                    current.user.id,
                  ),
                  activeOrganizationId:
                    typeof current.session.activeOrganizationId === "string"
                      ? current.session.activeOrganizationId
                      : null,
                }
              : {};
            return ctx.json({
              session: sessionView,
              managedUser: managed ? toManagedTestUserRecord(managed) : null,
              ...organizations,
            });
          } catch (error) {
            ctx.context.logger.error(
              "Better Auth DevTools failed to read the current session",
              error,
            );
            fail(
              "INTERNAL_SERVER_ERROR",
              ErrorCode.INVALID_CONFIG,
              "Could not inspect the session. Check the server log.",
            );
          }
        },
      ),

      expireDevtoolsSession: createAuthEndpoint(
        ENDPOINTS.EXPIRE_SESSION,
        { method: "POST", use: writeMiddleware },
        async (ctx) => {
          const current = await freshSession(ctx);
          if (!current) {
            fail(
              "UNAUTHORIZED",
              ErrorCode.NO_ACTIVE_SESSION,
              "There is no session to expire.",
            );
          }
          await ctx.context.internalAdapter.updateSession(
            current.session.token,
            { expiresAt: new Date(Date.now() - 1_000) },
          );
          const { sessionData } = ctx.context.authCookies;
          expireCookie(ctx, sessionData);
          const sessionStore = createSessionStore(
            sessionData.name,
            sessionData.attributes,
            ctx,
          );
          sessionStore.setCookies(sessionStore.clean());
          return ctx.json({ success: true as const });
        },
      ),

      updateDevtoolsSession: createAuthEndpoint(
        ENDPOINTS.UPDATE_SESSION,
        {
          method: "POST",
          body: updateSessionBody,
          use: writeMiddleware,
        },
        async (ctx) => {
          if (editableFields.length === 0) {
            fail(
              "BAD_REQUEST",
              ErrorCode.INVALID_PATCH,
              "No editable fields are configured.",
            );
          }

          const { allowed, disallowed } = filterAllowedPatchKeys(
            ctx.body.patch,
            editableFields,
          );
          if (disallowed.length > 0 || Object.keys(allowed).length === 0) {
            fail(
              "BAD_REQUEST",
              ErrorCode.INVALID_PATCH,
              "The patch contains unsupported fields.",
            );
          }

          for (const field of editableFields) {
            if (
              field.key in allowed &&
              !isValidFieldValue(field, allowed[field.key])
            ) {
              fail(
                "BAD_REQUEST",
                ErrorCode.INVALID_PATCH,
                `Invalid value for ${field.label}.`,
              );
            }
          }

          const current = await freshSession(ctx);
          if (!current) {
            fail(
              "UNAUTHORIZED",
              ErrorCode.NO_ACTIVE_SESSION,
              "Sign in before editing session data.",
            );
          }

          if (config.getSessionView) {
            const view = await config.getSessionView({
              userId: current.user.id,
              sessionId: current.session.id,
            });
            const allowedForSession = view.editableFields
              ? new Set(view.editableFields)
              : null;
            if (
              allowedForSession &&
              Object.keys(allowed).some(
                (key) => !allowedForSession.has(key as TEditableKey),
              )
            ) {
              fail(
                "BAD_REQUEST",
                ErrorCode.INVALID_PATCH,
                "This field is not editable for the current session.",
              );
            }
          }

          try {
            if (config.patchSession) {
              const sessionView = await config.patchSession({
                userId: current.user.id,
                sessionId: current.session.id,
                patch: allowed as DevtoolsSessionPatch<TFields, TEditableKey>,
              });
              return ctx.json({ session: sessionView });
            }

            const user = await ctx.context.internalAdapter.updateUser(
              current.user.id,
              allowed,
            );
            if (!user) {
              fail(
                "NOT_FOUND",
                ErrorCode.USER_NOT_FOUND,
                "The current user no longer exists.",
              );
            }
            await setSessionCookie(ctx, { session: current.session, user });
            const sessionView = config.getSessionView
              ? await config.getSessionView({
                  userId: current.user.id,
                  sessionId: current.session.id,
                })
              : defaultSessionView(
                  user as Record<string, unknown>,
                  current.session as Record<string, unknown>,
                  editableFields,
                );
            return ctx.json({ session: sessionView });
          } catch (error) {
            if (error instanceof APIError) throw error;
            ctx.context.logger.error(
              "Better Auth DevTools failed to update session data",
              error,
            );
            fail(
              "INTERNAL_SERVER_ERROR",
              ErrorCode.INVALID_PATCH,
              "Could not update the field. Check the server log.",
            );
          }
        },
      ),
    },
  } satisfies BetterAuthPlugin;
};

/** @deprecated Use `devtools()` for the zero-config API. */
export const devtoolsPlugin = devtools;
