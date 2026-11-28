import type { DevtoolsPanelFieldConfig } from "../types.js";

export type SessionChange =
  | "switch"
  | "edit"
  | "delete"
  | "sign-out"
  | "organization";

export interface BetterAuthDevtoolsProps {
  enabled?: boolean;
  basePath?: string;
  templates?: string[];
  editableFields?: DevtoolsPanelFieldConfig[];
  defaultOpen?: boolean;
  position?: "bottom-right" | "bottom-left" | "top-right" | "top-left";
  triggerLabel?: string;
  /** Reload the host after auth changes. Defaults to true. When false, supply onSessionChange. */
  reloadOnSessionChange?: boolean;
  /** Refresh the host auth client when reloadOnSessionChange is false. */
  onSessionChange?: (action: SessionChange) => void | Promise<void>;
  /** Override the tab-scoped open-state key for apps sharing one auth path. */
  persistenceKey?: string;
}
