import { ENDPOINTS } from "./endpoints.js";
import type {
  CreateUserResponse,
  DevtoolsErrorResponse,
  LoginResponse,
} from "./payloads.js";

interface PlaywrightResponse {
  ok(): boolean;
  status(): number;
  json(): Promise<unknown>;
}

/** Structural match for a Playwright `BrowserContext` or `Page`. */
export interface PlaywrightRequestOwner {
  request: {
    post(
      url: string,
      options: { data: unknown; headers: Record<string, string> },
    ): Promise<PlaywrightResponse>;
  };
}

export type SignInAsTarget<TTemplateKey extends string = string> =
  | { template: TTemplateKey }
  | { userId: string };

export interface SignInAsOptions {
  /** The app origin, such as `http://localhost:3000`. */
  baseURL: string;
  /** Defaults to `/api/auth`. */
  basePath?: string;
}

export class DevtoolsRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, body: Partial<DevtoolsErrorResponse>) {
    super(body.message ?? `Better Auth DevTools request failed (${status}).`);
    this.name = "DevtoolsRequestError";
    this.status = status;
    this.code = body.code ?? "HTTP_ERROR";
  }
}

/**
 * Signs a Playwright browser context in as a DevTools user. Pass a template
 * key to create a fresh managed user, or a `userId` to reuse one.
 */
export async function signInAs<TTemplateKey extends string = string>(
  owner: PlaywrightRequestOwner,
  target: SignInAsTarget<TTemplateKey>,
  { baseURL, basePath = "/api/auth" }: SignInAsOptions,
): Promise<LoginResponse> {
  const origin = new URL(baseURL).origin;
  const post = async <T>(path: string, data: unknown) => {
    const response = await owner.request.post(
      `${origin}${basePath.replace(/\/$/, "")}${path}`,
      { data, headers: { origin, "sec-fetch-site": "same-origin" } },
    );
    const body = await response.json().catch(() => ({}));
    if (!response.ok()) {
      throw new DevtoolsRequestError(
        response.status(),
        body as Partial<DevtoolsErrorResponse>,
      );
    }
    return body as T;
  };

  const userId =
    "userId" in target
      ? target.userId
      : (
          await post<CreateUserResponse>(ENDPOINTS.CREATE_USER, {
            template: target.template,
          })
        ).user.userId;
  return post<LoginResponse>(ENDPOINTS.LOGIN, { userId });
}
