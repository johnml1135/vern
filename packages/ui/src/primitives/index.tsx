import { type ReactNode, useId } from "react";

// The shared control kit. Every control reads the `--vern-*` tokens from theme.css, which map to the host theme.
// Swap this folder (and theme.css) to move to another host. No vscode or node imports here.

export function Codicon({ name, label }: { name: string; label?: string }) {
  return label ? (
    <span className={`codicon codicon-${name}`} role="img" aria-label={label} />
  ) : (
    <span className={`codicon codicon-${name}`} aria-hidden="true" />
  );
}

export interface ButtonProps {
  variant?: "primary" | "secondary";
  icon?: string;
  disabled?: boolean;
  title?: string;
  onClick?: () => void;
  children: ReactNode;
}

/** Primary (default) or secondary text button, with an optional leading codicon. */
export function Button({
  variant = "primary",
  icon,
  disabled,
  title,
  onClick,
  children,
}: ButtonProps) {
  return (
    <button
      type="button"
      className="vern-btn"
      data-variant={variant}
      disabled={disabled}
      title={title}
      onClick={onClick}
    >
      {icon ? <Codicon name={icon} /> : null}
      {children}
    </button>
  );
}

export interface IconButtonProps {
  icon: string;
  /** Required: an icon alone has no name. Also the tooltip. */
  label: string;
  /** Present for a toggle: sets aria-pressed. */
  pressed?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}

export function IconButton({ icon, label, pressed, disabled, onClick }: IconButtonProps) {
  return (
    <button
      type="button"
      className="vern-btn"
      data-variant="icon"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      <Codicon name={icon} />
    </button>
  );
}

export interface FieldToggle {
  /** Visible text, for example `Aa` or `.*`. */
  text: string;
  /** The accessible name and tooltip, for example `Match case`. */
  label: string;
  pressed: boolean;
  onToggle: (pressed: boolean) => void;
}

export interface TextFieldProps {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  /** Toggle buttons inside the field, like VS Code's search box. */
  toggles?: readonly FieldToggle[];
  onEnter?: () => void;
}

export function TextField({
  value,
  onChange,
  label,
  placeholder,
  toggles,
  onEnter,
}: TextFieldProps) {
  return (
    <div className="vern-field">
      <input
        className="vern-field-input"
        type="text"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onEnter?.();
        }}
      />
      {toggles?.map((t) => (
        <button
          key={t.label}
          type="button"
          className="vern-field-toggle"
          aria-label={t.label}
          title={t.label}
          aria-pressed={t.pressed}
          onClick={() => t.onToggle(!t.pressed)}
        >
          {t.text}
        </button>
      ))}
    </div>
  );
}

export type Tone = "ok" | "guessed" | "warn" | "none";

/** A small read-only pill. `tone` colours its border. */
export function Chip({ children, tone = "none" }: { children: ReactNode; tone?: Tone }) {
  return (
    <span className="vern-pill" data-tone={tone}>
      {children}
    </span>
  );
}

/** A pill you can switch on and off (filters). */
export function ToggleChip({
  children,
  pressed,
  onToggle,
}: {
  children: ReactNode;
  pressed: boolean;
  onToggle: (pressed: boolean) => void;
}) {
  return (
    <button
      type="button"
      className="vern-pill"
      aria-pressed={pressed}
      onClick={() => onToggle(!pressed)}
    >
      {children}
    </button>
  );
}

export function Badge({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span className="vern-badge" title={title}>
      {children}
    </span>
  );
}

export function SectionHeader({
  children,
  actions,
  level = 3,
}: {
  children: ReactNode;
  /** Icon buttons at the end of the line. */
  actions?: ReactNode;
  level?: 2 | 3 | 4;
}) {
  const H = `h${level}` as "h2" | "h3" | "h4";
  return (
    <H className="vern-section-header">
      {children}
      {actions ? <span className="vern-section-header-actions">{actions}</span> : null}
    </H>
  );
}

export interface TreeRowProps {
  label: ReactNode;
  /** Muted text after the label. */
  description?: ReactNode;
  /** Nesting depth; each level indents 8px. */
  depth?: number;
  /** Set for a row that can expand; omit for a leaf. */
  expanded?: boolean;
  selected?: boolean;
  /** A codicon name shown before the label. */
  icon?: string;
  onClick?: () => void;
  /** Toggles expansion; the twistie calls it too. */
  onToggle?: () => void;
  /** Hover actions and the like, after the description. */
  children?: ReactNode;
}

/** A 22px list row: indent, twistie, icon, label and muted description. */
export function TreeRow({
  label,
  description,
  depth = 0,
  expanded,
  selected,
  icon,
  onClick,
  onToggle,
  children,
}: TreeRowProps) {
  const open = onToggle ?? onClick;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a tree row holds nested buttons, so it cannot be a button
    <div
      role="treeitem"
      tabIndex={0}
      aria-selected={selected ?? false}
      aria-expanded={expanded}
      aria-level={depth + 1}
      className="vern-tree-row"
      style={{ "--vern-depth": depth } as React.CSSProperties}
      onClick={() => {
        onClick?.();
        if (!onClick) onToggle?.();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open?.();
        } else if (e.key === "ArrowRight" && expanded === false) onToggle?.();
        else if (e.key === "ArrowLeft" && expanded === true) onToggle?.();
      }}
    >
      <span className="vern-tree-twistie">
        {expanded === undefined ? null : (
          <Codicon name={expanded ? "chevron-down" : "chevron-right"} />
        )}
      </span>
      {icon ? <Codicon name={icon} /> : null}
      <span className="vern-tree-label">{label}</span>
      {description ? <span className="vern-tree-description">{description}</span> : null}
      {children}
    </div>
  );
}

export interface TabItem {
  id: string;
  label: ReactNode;
}

/** A tab strip. Render the panel yourself with `role="tabpanel"` and `aria-labelledby={tabId(...)}`. */
export function Tabs({
  tabs,
  selected,
  onSelect,
  label,
}: {
  tabs: readonly TabItem[];
  selected: string;
  onSelect: (id: string) => void;
  label: string;
}) {
  const base = useId();
  return (
    <div className="vern-tabs" role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button
          key={t.id}
          id={`${base}-${t.id}`}
          type="button"
          role="tab"
          className="vern-tab"
          aria-selected={t.id === selected}
          onClick={() => onSelect(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** An icon, one line and an optional link-styled action. */
export function EmptyState({
  icon,
  children,
  action,
}: {
  icon: string;
  children: ReactNode;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="vern-empty">
      <Codicon name={icon} />
      <p style={{ margin: 0 }}>{children}</p>
      {action ? (
        <button type="button" className="vern-link" onClick={action.onClick}>
          {action.label}
        </button>
      ) : null}
    </div>
  );
}
