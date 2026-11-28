export const ROUTE_PREFIX = "/better-auth-devtools";

export const ENDPOINTS = {
  CONFIG: `${ROUTE_PREFIX}/config`,
  LIST_USERS: `${ROUTE_PREFIX}/users`,
  SEARCH_USERS: `${ROUTE_PREFIX}/users/search`,
  SEARCH_ALL_USERS: `${ROUTE_PREFIX}/users/all`,
  CREATE_USER: `${ROUTE_PREFIX}/users`,
  DELETE_USER: `${ROUTE_PREFIX}/users/delete`,
  LOGIN: `${ROUTE_PREFIX}/login`,
  SESSION: `${ROUTE_PREFIX}/session`,
  UPDATE_SESSION: `${ROUTE_PREFIX}/update-session`,
  EXPIRE_SESSION: `${ROUTE_PREFIX}/session/expire`,
} as const;
