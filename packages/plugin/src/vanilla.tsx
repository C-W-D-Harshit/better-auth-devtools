import { createRoot } from "react-dom/client";
import { DevtoolsPanel } from "./react/devtools-panel.js";
import type { BetterAuthDevtoolsProps } from "./react/props.js";

export interface MountBetterAuthDevtoolsOptions extends BetterAuthDevtoolsProps {
  /** Defaults to `document.body`. */
  target?: Element;
}

/**
 * Mounts the DevTools panel in a shadow root. React is bundled, so any
 * framework can call this. Returns a function that removes the panel.
 */
export function mountBetterAuthDevtools({
  target = document.body,
  ...props
}: MountBetterAuthDevtoolsOptions = {}) {
  const host = document.createElement("div");
  host.setAttribute("data-better-auth-devtools-host", "");
  target.append(host);
  const root = createRoot(host.attachShadow({ mode: "open" }));
  root.render(<DevtoolsPanel {...props} />);
  return () => {
    root.unmount();
    host.remove();
  };
}

export type { BetterAuthDevtoolsProps };
