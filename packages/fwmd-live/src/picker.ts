// A small searchable list opened over the editor (a combobox with a listbox), for the link and interlinear pickers.
// Plain DOM like the quick-fix menu; keyboard: type to search, arrows to move, Enter to choose, Escape to close.
import type { EditorView } from "@codemirror/view";

export interface PickerItem {
  key: string;
  label: string;
  detail?: string;
  /** Extra rows drawn under the label, one table row each (an interlinear model's rows). */
  rows?: { label: string; cells: string[] }[];
}

export interface PickerOptions {
  title: string;
  placeholder: string;
  /** Shown when the search returns nothing. */
  empty: string;
  search(query: string): Promise<{ items: PickerItem[]; note?: string }>;
  choose(item: PickerItem): void;
  /** Search at once with this text in the box (the word under the caret). */
  initial?: string;
  /** Search on every keystroke; a picker over a fixed list of analyses has no use for typing. */
  typing?: boolean;
}

/** Opens the picker below the caret; returns a function that closes it. */
export function openPicker(view: EditorView, o: PickerOptions): () => void {
  const root = document.createElement("div");
  root.className = "cm-fw-picker";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", o.title);
  const head = document.createElement("div");
  head.className = "cm-fw-picker-title";
  head.textContent = o.title;
  const input = document.createElement("input");
  input.type = "text";
  input.value = o.initial ?? "";
  input.placeholder = o.placeholder;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-label", o.placeholder);
  const list = document.createElement("div");
  list.className = "cm-fw-picker-list";
  list.setAttribute("role", "listbox");
  list.id = `cm-fw-picker-${Math.random().toString(36).slice(2, 8)}`;
  input.setAttribute("aria-controls", list.id);
  const note = document.createElement("div");
  note.className = "cm-fw-picker-note";
  note.setAttribute("role", "status");
  if (o.typing === false) input.hidden = true;
  root.append(head, input, list, note);

  let items: PickerItem[] = [];
  let active = 0;
  let seq = 0;
  let closed = false;
  let place: () => void = () => undefined;

  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("mousedown", away, true);
    root.remove();
    view.focus();
  };
  const away = (e: Event) => {
    if (!root.contains(e.target as Node)) close();
  };
  const pick = (i: number) => {
    const it = items[i];
    if (!it) return;
    close();
    o.choose(it);
  };
  const paint = () => {
    list.replaceChildren();
    items.forEach((it, i) => {
      const row = document.createElement("div");
      row.className = `cm-fw-picker-item${i === active ? " cm-fw-picker-active" : ""}`;
      row.setAttribute("role", "option");
      row.dataset.key = it.key;
      row.id = `${list.id}-${i}`;
      row.setAttribute("aria-selected", String(i === active));
      const label = document.createElement("div");
      label.className = "cm-fw-picker-label";
      label.textContent = it.label;
      row.append(label);
      if (it.detail) {
        const d = document.createElement("span");
        d.className = "cm-fw-picker-detail";
        d.textContent = it.detail;
        label.append(" ", d);
      }
      if (it.rows) {
        const table = document.createElement("table");
        for (const r of it.rows) {
          const tr = document.createElement("tr");
          const th = document.createElement("th");
          th.scope = "row";
          th.textContent = r.label;
          tr.append(th);
          for (const c of r.cells) {
            const td = document.createElement("td");
            td.textContent = c;
            tr.append(td);
          }
          table.append(tr);
        }
        row.append(table);
      }
      row.addEventListener("mousedown", (e) => {
        e.preventDefault();
        pick(i);
      });
      list.append(row);
    });
    const cur = list.children[active];
    if (cur) input.setAttribute("aria-activedescendant", (cur as HTMLElement).id);
    else input.removeAttribute("aria-activedescendant");
    cur?.scrollIntoView?.({ block: "nearest" });
    place();
  };
  const run = async () => {
    const mine = ++seq;
    let reply: Awaited<ReturnType<PickerOptions["search"]>>;
    try {
      reply = await o.search(input.value);
    } catch (e) {
      if (mine === seq) note.textContent = e instanceof Error ? e.message : String(e);
      return;
    }
    if (mine !== seq || closed) return;
    items = reply.items;
    active = 0;
    note.textContent = items.length === 0 ? (reply.note ?? o.empty) : (reply.note ?? "");
    paint();
  };
  input.addEventListener("input", () => void run());
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length > 0)
        active = (active + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
      paint();
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(active);
    }
  });
  const coords = view.coordsAtPos(view.state.selection.main.head);
  root.style.left = `${Math.max(8, Math.min(coords?.left ?? 20, window.innerWidth - 380))}px`;
  root.style.top = `${(coords?.bottom ?? 40) + 6}px`;
  document.body.append(root);
  // The rows arrive later and change the height, so the room is checked again as they are painted (see `paint`).
  place = () => {
    const below = (coords?.bottom ?? 40) + 6;
    const h = root.getBoundingClientRect().height;
    const above = (coords?.top ?? 40) - h - 6;
    root.style.top = `${below + h > window.innerHeight - 8 && above >= 8 ? above : below}px`;
  };
  place();
  document.addEventListener("mousedown", away, true);
  // Without typing the list takes the keys itself.
  if (o.typing === false) {
    root.tabIndex = -1;
    root.focus();
  } else input.focus();
  void run();
  return close;
}
