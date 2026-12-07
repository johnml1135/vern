import { VscodeBadge } from "@vscode-elements/react-elements";
import type { ReactNode } from "react";

// Wrappers around vscode-elements. Swap this folder to move to another component library.

export function Badge({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span title={title}>
      <VscodeBadge>{children}</VscodeBadge>
    </span>
  );
}
