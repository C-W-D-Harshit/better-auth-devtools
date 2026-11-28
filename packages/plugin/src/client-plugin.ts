import type { BetterAuthClientPlugin } from "better-auth/client";
import { ENDPOINTS } from "./endpoints.js";
import type {
  CreateUserRequest,
  CreateUserResponse,
  DeleteUserRequest,
  DeleteUserResponse,
  DevtoolsPublicConfig,
  DevtoolsErrorResponse,
  ExpireSessionResponse,
  ListUsersResponse,
  LoginRequest,
  LoginResponse,
  SearchAllUsersResponse,
  SearchUsersRequest,
  SearchUsersResponse,
  SessionResponse,
  UpdateSessionRequest,
  UpdateSessionResponse,
} from "./payloads.js";
import type { devtoolsPlugin } from "./server-plugin.js";
import type {
  DevtoolsPluginConfig,
  InferDevtoolsEditableKey,
  InferDevtoolsSessionFields,
  InferDevtoolsTemplateKey,
} from "./types.js";

type DevtoolsFetchError = DevtoolsErrorResponse & {
  status: number;
  statusText: string;
};

type DevtoolsFetchResult<T> = Promise<
  | {
      data: T;
      error: null;
    }
  | {
      data: null;
      error: DevtoolsFetchError;
    }
>;

export interface DevtoolsClientActions<
  TTemplateKey extends string = string,
  TFields extends Record<string, unknown> = Record<string, unknown>,
  TEditableKey extends keyof TFields & string = keyof TFields & string,
> {
  getDevtoolsConfig: () => DevtoolsFetchResult<DevtoolsPublicConfig>;
  listDevtoolsUsers: () => DevtoolsFetchResult<ListUsersResponse>;
  searchDevtoolsUsers: (
    query?: SearchUsersRequest,
  ) => DevtoolsFetchResult<SearchUsersResponse>;
  searchAllDevtoolsUsers: (
    query?: SearchUsersRequest,
  ) => DevtoolsFetchResult<SearchAllUsersResponse>;
  createDevtoolsUser: (
    data: CreateUserRequest<TTemplateKey>,
  ) => DevtoolsFetchResult<CreateUserResponse>;
  deleteDevtoolsUser: (
    data: DeleteUserRequest,
  ) => DevtoolsFetchResult<DeleteUserResponse>;
  loginAsDevtoolsUser: (
    data: LoginRequest,
  ) => DevtoolsFetchResult<LoginResponse<TFields, TEditableKey>>;
  getDevtoolsSession: () => DevtoolsFetchResult<
    SessionResponse<TFields, TEditableKey>
  >;
  updateDevtoolsSession: (
    data: UpdateSessionRequest<TFields, TEditableKey>,
  ) => DevtoolsFetchResult<UpdateSessionResponse<TFields, TEditableKey>>;
  expireDevtoolsSession: () => DevtoolsFetchResult<ExpireSessionResponse>;
}

export interface DevtoolsClientPlugin<
  TTemplateKey extends string = string,
  TFields extends Record<string, unknown> = Record<string, unknown>,
  TEditableKey extends keyof TFields & string = keyof TFields & string,
> extends BetterAuthClientPlugin {
  getActions?: (
    $fetch: <TData, TError = DevtoolsFetchError>(
      path: string,
      options?: Record<string, unknown>,
    ) => Promise<TData>,
  ) => DevtoolsClientActions<TTemplateKey, TFields, TEditableKey>;
  $InferServerPlugin: ReturnType<typeof devtoolsPlugin>;
}

function withSearchParams(path: string, query: SearchUsersRequest) {
  const params = new URLSearchParams();
  if (query.query) params.set("query", query.query);
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  return params.size ? `${path}?${params}` : path;
}

/**
 * Recommended client-side Better Auth integration for the devtools.
 * Use this in your auth client, and in Next.js App Router pass `panelProps`
 * from a server layout into a separate client wrapper instead of importing a
 * DB-backed devtools config module into a client component.
 */
export const devtoolsClientPlugin = <
  TTemplateKey extends string = string,
  TFields extends Record<string, unknown> = Record<string, unknown>,
  TEditableKey extends keyof TFields & string = keyof TFields & string,
>(): DevtoolsClientPlugin<TTemplateKey, TFields, TEditableKey> => {
  const plugin = {
    id: "better-auth-devtools",
    $InferServerPlugin: {} as ReturnType<typeof devtoolsPlugin>,
    getActions: ($fetch) => {
      return {
        getDevtoolsConfig: async () => {
          return $fetch<DevtoolsPublicConfig, DevtoolsFetchError>(
            ENDPOINTS.CONFIG,
          );
        },
        listDevtoolsUsers: async () => {
          return $fetch<ListUsersResponse, DevtoolsFetchError>(
            ENDPOINTS.LIST_USERS,
          );
        },
        searchDevtoolsUsers: async (query: SearchUsersRequest = {}) => {
          return $fetch<SearchUsersResponse, DevtoolsFetchError>(
            withSearchParams(ENDPOINTS.SEARCH_USERS, query),
          );
        },
        searchAllDevtoolsUsers: async (query: SearchUsersRequest = {}) => {
          return $fetch<SearchAllUsersResponse, DevtoolsFetchError>(
            withSearchParams(ENDPOINTS.SEARCH_ALL_USERS, query),
          );
        },
        createDevtoolsUser: async (data: CreateUserRequest<TTemplateKey>) => {
          return $fetch<CreateUserResponse, DevtoolsFetchError>(
            ENDPOINTS.CREATE_USER,
            {
              method: "POST",
              body: data,
            },
          );
        },
        deleteDevtoolsUser: async (data: DeleteUserRequest) => {
          return $fetch<DeleteUserResponse, DevtoolsFetchError>(
            ENDPOINTS.DELETE_USER,
            {
              method: "POST",
              body: data,
            },
          );
        },
        loginAsDevtoolsUser: async (data: LoginRequest) => {
          return $fetch<
            LoginResponse<TFields, TEditableKey>,
            DevtoolsFetchError
          >(ENDPOINTS.LOGIN, {
            method: "POST",
            body: data,
          });
        },
        getDevtoolsSession: async () => {
          return $fetch<
            SessionResponse<TFields, TEditableKey>,
            DevtoolsFetchError
          >(ENDPOINTS.SESSION);
        },
        updateDevtoolsSession: async (
          data: UpdateSessionRequest<TFields, TEditableKey>,
        ) => {
          return $fetch<
            UpdateSessionResponse<TFields, TEditableKey>,
            DevtoolsFetchError
          >(ENDPOINTS.UPDATE_SESSION, {
            method: "POST",
            body: data,
          });
        },
        expireDevtoolsSession: async () => {
          return $fetch<ExpireSessionResponse, DevtoolsFetchError>(
            ENDPOINTS.EXPIRE_SESSION,
            { method: "POST", body: {} },
          );
        },
      };
    },
    pathMethods: {
      [ENDPOINTS.CREATE_USER]: "POST",
      [ENDPOINTS.DELETE_USER]: "POST",
      [ENDPOINTS.LOGIN]: "POST",
      [ENDPOINTS.UPDATE_SESSION]: "POST",
      [ENDPOINTS.EXPIRE_SESSION]: "POST",
    },
  } satisfies BetterAuthClientPlugin;

  return plugin as DevtoolsClientPlugin<TTemplateKey, TFields, TEditableKey>;
};

/**
 * Use this when you want typed client actions derived from your devtools config type.
 * In Next.js App Router, pass a type-only import or shared type alias here instead of
 * importing a DB-backed runtime config module into client code.
 */
export const devtoolsClientPluginFor = <
  TConfig extends DevtoolsPluginConfig<any, any, any>,
>() =>
  devtoolsClientPlugin<
    InferDevtoolsTemplateKey<TConfig>,
    InferDevtoolsSessionFields<TConfig>,
    InferDevtoolsEditableKey<TConfig>
  >();

export type { DevtoolsFetchError, DevtoolsFetchResult };
