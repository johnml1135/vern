import {
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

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
  text?: string;
  /** Optional codicon name, rendered instead of `text` when present. */
  icon?: string;
  /** The accessible name and tooltip, for example `Match case`. */
  label: string;
  pressed: boolean;
  onToggle: (pressed: boolean) => void;
}

export interface TextFieldProps
  extends Omit<
    InputHTMLAttributes<HTMLInputElement>,
    "value" | "onChange" | "aria-label" | "className" | "children"
  > {
  value: string;
  onChange: (value: string) => void;
  /** The accessible name. */
  label: string;
  /** Toggle buttons inside the field, like VS Code's search box. */
  toggles?: readonly FieldToggle[];
  onEnter?: () => void;
  ref?: Ref<HTMLInputElement>;
}

/** A text input. Any other input prop (autoFocus, disabled, id, role, aria-*, onKeyDown) goes to the `<input>`. */
export function TextField({
  value,
  onChange,
  label,
  toggles,
  onEnter,
  onKeyDown,
  ref,
  type = "text",
  ...rest
}: TextFieldProps) {
  return (
    <div className="vern-field">
      <input
        {...rest}
        ref={ref}
        className="vern-field-input"
        type={type}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (e.key === "Enter" && !e.defaultPrevented) onEnter?.();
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
          {t.icon ? <Codicon name={t.icon} /> : t.text}
        </button>
      ))}
    </div>
  );
}

export interface ComboOption {
  id: string;
  label: ReactNode;
}

export interface ComboboxProps extends Omit<TextFieldProps, "onKeyDown" | "role" | "ref"> {
  options: readonly ComboOption[];
  onChoose: (option: ComboOption) => void;
}

/**
 * A text field with a popup list (ARIA combobox, list autocomplete). Typing or Down opens the list; Up and Down move the
 * active option, Enter chooses it, Escape and leaving the field close it. With no active option Enter calls `onEnter`.
 */
export function Combobox({
  options,
  onChoose,
  onChange,
  onEnter,
  onBlur,
  ...field
}: ComboboxProps) {
  const base = useId();
  const listId = `${base}-list`;
  const optId = (i: number) => `${base}-opt-${i}`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const shown = open && options.length > 0;
  const activeIndex = shown && active >= 0 && active < options.length ? active : -1;
  const choose = (o: ComboOption) => {
    onChoose(o);
    setOpen(false);
    setActive(-1);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const n = options.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (n === 0) return;
      e.preventDefault();
      const down = e.key === "ArrowDown";
      setOpen(true);
      // The cycle has n + 1 stops: no active option (-1) and each option.
      setActive(
        !shown
          ? down
            ? 0
            : n - 1
          : ((((activeIndex + 1 + (down ? 1 : -1)) % (n + 1)) + n + 1) % (n + 1)) - 1,
      );
    } else if (e.key === "Enter" && activeIndex >= 0) {
      e.preventDefault();
      const o = options[activeIndex];
      if (o) choose(o);
    } else if (e.key === "Escape" && shown) {
      e.preventDefault();
      setOpen(false);
      setActive(-1);
    }
  };
  return (
    <div className="vern-combobox">
      <TextField
        {...field}
        role="combobox"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={shown}
        aria-controls={shown ? listId : undefined}
        aria-activedescendant={activeIndex >= 0 ? optId(activeIndex) : undefined}
        onChange={(v) => {
          onChange(v);
          setOpen(true);
          setActive(-1);
        }}
        onEnter={onEnter}
        onKeyDown={onKeyDown}
        onBlur={(e) => {
          onBlur?.(e);
          // Options keep focus in the input (their mousedown is prevented), so a blur is always leaving.
          setOpen(false);
          setActive(-1);
        }}
      />
      {shown ? (
        <div id={listId} role="listbox" aria-label={field.label} className="vern-listbox">
          {options.map((o, i) => (
            // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents: the input owns focus and keys (aria-activedescendant)
            <div
              key={o.id}
              id={optId(i)}
              role="option"
              aria-selected={i === activeIndex}
              className="vern-option"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(o)}
            >
              {o.label}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export type Tone = "ok" | "guessed" | "warn" | "none";

/** A small read-only pill. `tone` colours its border. */
export function Chip({
  children,
  tone = "none",
  title,
}: {
  children: ReactNode;
  tone?: Tone;
  title?: string;
}) {
  return (
    <span className="vern-pill" data-tone={tone} title={title}>
      {children}
    </span>
  );
}

/** A pill you can switch on and off (filters). */
export function ToggleChip({
  children,
  pressed,
  onToggle,
  title,
}: {
  children: ReactNode;
  pressed: boolean;
  onToggle: (pressed: boolean) => void;
  title?: string;
}) {
  return (
    <button
      type="button"
      className="vern-pill"
      title={title}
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
  /** Tooltip for the whole row: the full text when the label or description is cut off. */
  title?: string;
  /** 1-based position among all the rows of the set; for a windowed list that draws only some of them. */
  posInSet?: number;
  /** How many rows the whole set has; give it with `posInSet`. */
  setSize?: number;
  /** A codicon name shown before the label. */
  icon?: string;
  onClick?: () => void;
  /** Toggles expansion; the twistie calls it too. */
  onToggle?: () => void;
  /** Hover actions and the like, after the description. */
  children?: ReactNode;
}

/**
 * The `role="tree"` parent for TreeRows. Keeps one row in the tab order (roving tabindex); arrow keys on a row move
 * between the visible rows. Render rows as direct or nested children, flat, with `depth` giving the level.
 */
export function Tree({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // One tab stop: the focused row if any, else the selected row, else the first.
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const items = treeItems(root);
    const keep =
      items.find((i) => i.getAttribute("tabindex") === "0") ??
      items.find((i) => i.getAttribute("aria-selected") === "true") ??
      items[0];
    for (const i of items) i.setAttribute("tabindex", i === keep ? "0" : "-1");
  });
  return (
    <div
      ref={ref}
      role="tree"
      aria-label={label}
      className="vern-tree"
      onFocus={(e) => {
        const row = (e.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
        if (!row || !ref.current) return;
        for (const i of treeItems(ref.current)) i.setAttribute("tabindex", i === row ? "0" : "-1");
      }}
    >
      {children}
    </div>
  );
}

function treeItems(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[role="treeitem"]'));
}

function moveTreeFocus(row: HTMLElement, to: (items: HTMLElement[], at: number) => number) {
  const root = row.closest<HTMLElement>('[role="tree"]');
  if (!root) return;
  const items = treeItems(root);
  const next = items[to(items, items.indexOf(row))];
  next?.focus();
}

const level = (el: HTMLElement) => Number(el.getAttribute("aria-level") ?? 1);

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

/** A 22px list row inside a `Tree`: indent, twistie, icon, label and muted description. */
export function TreeRow({
  label,
  description,
  depth = 0,
  expanded,
  selected,
  title,
  posInSet,
  setSize,
  icon,
  onClick,
  onToggle,
  children,
}: TreeRowProps) {
  const open = onToggle ?? onClick;
  return (
    <div
      role="treeitem"
      tabIndex={-1}
      aria-selected={selected ?? false}
      aria-expanded={expanded}
      aria-level={depth + 1}
      aria-posinset={posInSet}
      aria-setsize={setSize}
      title={title}
      className="vern-tree-row"
      style={{ "--vern-depth": depth } as React.CSSProperties}
      onClick={() => {
        onClick?.();
        if (!onClick) onToggle?.();
      }}
      onKeyDown={(e) => {
        const row = e.currentTarget;
        switch (e.key) {
          case "Enter":
          case " ":
            e.preventDefault();
            open?.();
            break;
          case "ArrowDown":
            e.preventDefault();
            moveTreeFocus(row, (items, at) => Math.min(at + 1, items.length - 1));
            break;
          case "ArrowUp":
            e.preventDefault();
            moveTreeFocus(row, (_items, at) => Math.max(at - 1, 0));
            break;
          case "Home":
            e.preventDefault();
            moveTreeFocus(row, () => 0);
            break;
          case "End":
            e.preventDefault();
            moveTreeFocus(row, (items) => items.length - 1);
            break;
          case "ArrowRight":
            e.preventDefault();
            if (expanded === false) onToggle?.();
            else if (expanded === true)
              moveTreeFocus(row, (items, at) => {
                const next = items[at + 1];
                return next && level(next) > level(row) ? at + 1 : at;
              });
            break;
          case "ArrowLeft":
            e.preventDefault();
            if (expanded === true) onToggle?.();
            else
              moveTreeFocus(row, (items, at) => {
                for (let i = at - 1; i >= 0; i--) {
                  const it = items[i];
                  if (it && level(it) < level(row)) return i;
                }
                return at;
              });
            break;
        }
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
      {children ? (
        // Nested buttons own their clicks and keys; the row must not also act on them.
        // biome-ignore lint/a11y/noStaticElementInteractions: only stops propagation
        <span className="vern-tree-actions" onClick={stop} onKeyDown={stop}>
          {children}
        </span>
      ) : null}
    </div>
  );
}

export interface TabItem {
  id: string;
  label: ReactNode;
}

/** The DOM id of a tab, for `aria-labelledby`. */
export const tabId = (idPrefix: string, id: string) => `${idPrefix}-tab-${id}`;
/** The DOM id of a tab's panel, the target of the tab's `aria-controls`. */
export const tabPanelId = (idPrefix: string, id: string) => `${idPrefix}-panel-${id}`;

/**
 * A tab strip with roving tabindex; Left, Right, Home and End select and focus a tab. Render the selected tab's content
 * in a `TabPanel` with the same `idPrefix` (use `useId()` for a unique one).
 */
export function Tabs({
  tabs,
  selected,
  onSelect,
  label,
  idPrefix,
}: {
  tabs: readonly TabItem[];
  selected: string;
  onSelect: (id: string) => void;
  label: string;
  idPrefix: string;
}) {
  const go = (e: KeyboardEvent<HTMLElement>, at: number) => {
    const n = tabs.length;
    let to: number;
    switch (e.key) {
      case "ArrowRight":
        to = (at + 1) % n;
        break;
      case "ArrowLeft":
        to = (at - 1 + n) % n;
        break;
      case "Home":
        to = 0;
        break;
      case "End":
        to = n - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    const t = tabs[to];
    if (!t) return;
    onSelect(t.id);
    const strip = e.currentTarget.parentElement;
    strip?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
  };
  return (
    <div className="vern-tabs" role="tablist" aria-label={label}>
      {tabs.map((t, i) => (
        <button
          key={t.id}
          id={tabId(idPrefix, t.id)}
          type="button"
          role="tab"
          className="vern-tab"
          tabIndex={t.id === selected ? 0 : -1}
          aria-selected={t.id === selected}
          aria-controls={tabPanelId(idPrefix, t.id)}
          onClick={() => onSelect(t.id)}
          onKeyDown={(e) => go(e, i)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** The panel of the selected tab. */
export function TabPanel({
  idPrefix,
  id,
  className,
  children,
}: {
  idPrefix: string;
  id: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      role="tabpanel"
      id={tabPanelId(idPrefix, id)}
      aria-labelledby={tabId(idPrefix, id)}
      {...(className ? { className } : {})}
    >
      {children}
    </div>
  );
}

/** A message: `role="alert"` for an error, `role="status"` otherwise. */
export function Alert({
  tone = "info",
  children,
}: {
  tone?: "info" | "error";
  children: ReactNode;
}) {
  return (
    <div className="vern-alert" data-tone={tone} role={tone === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

/** A determinate progress bar with an accessible name. */
export function Meter({ label, value, max }: { label: string; value: number; max: number }) {
  return (
    <progress
      className="vern-meter"
      aria-label={label}
      value={value}
      max={max}
      aria-valuenow={value}
      aria-valuemax={max}
      aria-valuemin={0}
    >
      {value}/{max}
    </progress>
  );
}

/** A bar of actions that stays at the bottom of its scrolling parent, for example for a selection. */
export function ActionBar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="vern-actionbar" role="toolbar" aria-label={label}>
      {children}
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
