import Database from "better-sqlite3";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { onTestFinished } from "vitest";

export const origin = "http://localhost:3000";
export const basePath = "/api/auth";

export type TestAuthOptions = Omit<
  BetterAuthOptions,
  "baseURL" | "secret" | "database"
>;
type SecondaryStorage = NonNullable<BetterAuthOptions["secondaryStorage"]>;

interface RequestOptions {
  body?: unknown;
  /** `null` removes a default header. */
  headers?: Record<string, string | null>;
}

export async function createTestAuth<const TOptions extends TestAuthOptions>(
  options: TOptions,
  { migrate = true } = {},
) {
  const database = new Database(":memory:");
  onTestFinished(() => {
    database.close();
  });
  const auth = betterAuth({
    baseURL: `${origin}${basePath}`,
    secret: "devtools-test-secret-that-is-long-enough",
    database,
    trustedOrigins: [origin],
    ...options,
  });
  if (migrate) await (await getMigrations(auth.options)).runMigrations();

  const cookies = new Map<string, string>();

  async function send(
    method: "GET" | "POST",
    path: string,
    { body, headers: overrides = {} }: RequestOptions = {},
  ) {
    const headers = new Headers({
      origin,
      "sec-fetch-site": "same-origin",
    });
    if (body !== undefined) headers.set("content-type", "application/json");
    if (cookies.size) {
      headers.set(
        "cookie",
        [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
      );
    }
    for (const [name, value] of Object.entries(overrides)) {
      if (value === null) headers.delete(name);
      else headers.set(name, value);
    }

    const response = await auth.handler(
      new Request(`${origin}${basePath}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    for (const header of response.headers.getSetCookie()) {
      const [pair] = header.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      if (/max-age=0/i.test(header)) cookies.delete(name);
      else cookies.set(name, pair.slice(separator + 1));
    }
    return response;
  }

  return {
    auth,
    cookies,
    get: (path: string, options?: Omit<RequestOptions, "body">) =>
      send("GET", path, options),
    post: (
      path: string,
      body: unknown,
      options?: Omit<RequestOptions, "body">,
    ) => send("POST", path, { ...options, body }),
    json: async <T>(response: Promise<Response> | Response) =>
      (await (await response).json()) as T,
  };
}

export function memorySecondaryStorage() {
  const entries = new Map<string, string>();
  const storage: SecondaryStorage = {
    get: (key) => entries.get(key) ?? null,
    set: (key, value) => {
      entries.set(key, value);
    },
    delete: (key) => {
      entries.delete(key);
    },
    getAndDelete: (key) => {
      const value = entries.get(key) ?? null;
      entries.delete(key);
      return value;
    },
    increment: (key) => {
      const next = Number(entries.get(key) ?? 0) + 1;
      entries.set(key, String(next));
      return next;
    },
  };
  return { entries, storage };
}
