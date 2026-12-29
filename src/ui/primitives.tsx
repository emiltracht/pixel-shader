import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useKeyLabel, usePrefs, type ActionId } from "../shortcuts";

export function cn(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}

/**
 * The size of one icon pixel, in CSS px: 1.5 on a retina screen (three
 * device pixels), 2 on a plain one, always whole device pixels. Every icon,
 * mode glyph and the logo are drawn at this one pixel size, so they all
 * read as the same pixel art. A slot at least twice an icon's size
 * (`size` for `cells` pixels across) shows it at a whole multiple.
 */
export function iconUnit(size = 0, cells = 8) {
  const dpr = typeof window === "undefined" ? 2 : window.devicePixelRatio || 1;
  const u = Math.max(1, Math.round(1.5 * dpr)) / dpr;
  return u * Math.max(1, Math.floor(size / (cells * u)));
}

/** Renders a '#'/'.' string grid as crisp SVG pixels, at the app's one icon pixel size. */
export function PixelIcon({ grid, size = 16, className }: { grid: string[]; size?: number; className?: string }) {
  const h = grid.length;
  const w = grid[0]?.length ?? 0;
  const u = iconUnit(size, Math.max(w, h));
  const rects: ReactNode[] = [];
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === "#") rects.push(<rect key={`${x},${y}`} x={x} y={y} width={1} height={1} />);
    }
  });
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      width={w * u}
      height={h * u}
      className={cn("shrink-0 fill-current", className)}
      shapeRendering="crispEdges"
      aria-hidden
    >
      {rects}
    </svg>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex min-w-[18px] items-center justify-center border border-edge-strong bg-raised px-1 font-mono text-micro leading-[18px] text-soft">
      {children}
    </kbd>
  );
}

/**
 * Hover tooltip with an optional shortcut. Rendered in a portal with fixed
 * positioning, so scrolling panels (overflow: auto) can't clip it. It is
 * placed on the preferred side, flipped if there's no room, and clamped to
 * the window. Appears after a short delay and never blocks pointer events.
 */
export function Tip({
  label,
  keys: fixedKeys,
  action,
  side = "top",
  children,
  className,
  tap,
}: {
  label: ReactNode;
  /** A tap (touch or pen) toggles it, for explanations a finger can't hover. */
  tap?: boolean;
  keys?: string;
  /** Show the key bound to this action (follows the user's settings). */
  action?: ActionId;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const keys = fixedKeys ?? useKeyLabel(action);
  const timer = useRef<number>(0);
  const anchor = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor.current || !bubble.current) return;
    const a = anchor.current.getBoundingClientRect();
    const b = bubble.current.getBoundingClientRect();
    const gap = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const place = (sd: typeof side) => {
      switch (sd) {
        case "top": return { x: a.left + a.width / 2 - b.width / 2, y: a.top - gap - b.height };
        case "bottom": return { x: a.left + a.width / 2 - b.width / 2, y: a.bottom + gap };
        case "left": return { x: a.left - gap - b.width, y: a.top + a.height / 2 - b.height / 2 };
        case "right": return { x: a.right + gap, y: a.top + a.height / 2 - b.height / 2 };
      }
    };
    // 8px clear of the window's edges, so a bubble never sits flush against one.
    const fits = (p: { x: number; y: number }) => p.x >= 8 && p.y >= 8 && p.x + b.width <= vw - 8 && p.y + b.height <= vh - 8;
    const opposite = { top: "bottom", bottom: "top", left: "right", right: "left" } as const;
    let p = place(side);
    if (!fits(p)) {
      const alt = place(opposite[side]);
      if (fits(alt)) p = alt;
    }
    // Whole pixels, so the bubble's 1px border stays sharp.
    setPos({
      x: Math.round(Math.min(Math.max(8, p.x), vw - b.width - 8)),
      y: Math.round(Math.min(Math.max(8, p.y), vh - b.height - 8)),
    });
  }, [open, side, label]);

  useEffect(() => () => window.clearTimeout(timer.current), []);
  // While it shows, the control it explains is described by it.
  const tipId = useId();
  useEffect(() => {
    const el = anchor.current?.firstElementChild;
    if (!open || !el || el.hasAttribute("aria-describedby")) return;
    el.setAttribute("aria-describedby", tipId);
    return () => el.removeAttribute("aria-describedby");
  }, [open, tipId]);
  // Escape dismisses an open tooltip, without doing anything else.
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      setPos(null);
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [open]);

  return (
    <span
      ref={anchor}
      className={cn("relative inline-flex", className)}
      onPointerEnter={() => {
        window.clearTimeout(timer.current);
        // Settings can turn hover tips off; keyboard focus still shows them.
        if (!usePrefs.getState().tooltips) return;
        timer.current = window.setTimeout(() => setOpen(true), 380);
      }}
      onPointerLeave={() => {
        window.clearTimeout(timer.current);
        setOpen(false);
        setPos(null);
      }}
      onPointerDown={(e) => {
        window.clearTimeout(timer.current);
        if (tap && e.pointerType !== "mouse" && !open) return setOpen(true);
        setOpen(false);
        setPos(null);
      }}
      // Keyboard focus shows it too (not a click's focus).
      onFocus={(e) => e.target.matches(":focus-visible") && setOpen(true)}
      onBlur={() => {
        setOpen(false);
        setPos(null);
      }}
    >
      {children}
      {open &&
        createPortal(
          <span
            ref={bubble}
            id={tipId}
            role="tooltip"
            className="pointer-events-none fixed z-[100] flex w-max max-w-64 items-center gap-2 border border-edge-strong bg-void px-2 py-1 text-mini leading-snug text-fg shadow-float animate-pop"
            // Measured invisibly first, then shown at the computed spot.
            style={{ left: pos?.x ?? 0, top: pos?.y ?? 0, visibility: pos ? "visible" : "hidden" }}
          >
            <span>{label}</span>
            {keys && <Kbd>{keys}</Kbd>}
          </span>,
          document.body,
        )}
    </span>
  );
}

/**
 * The hint (`data-tip`) of anything inside `root`, shown in the same bubble
 * as Tip: for panels of many small controls, SVG among them, where wrapping
 * each in a Tip doesn't fit. Nothing on the page is rewritten.
 */
export function PanelTips({ root }: { root: React.RefObject<HTMLElement | null> }) {
  const [tip, setTip] = useState<{ text: string; el: Element } | null>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const box = root.current;
    if (!box) return;
    let cur: Element | null = null, timer = 0;
    const hide = () => {
      window.clearTimeout(timer);
      setTip(null);
      setPos(null);
    };
    const over = (e: PointerEvent) => {
      const t = (e.target as Element | null)?.closest?.("[data-tip]");
      const hit = t && box.contains(t) ? t : null;
      if (hit === cur) return;
      hide();
      cur = hit;
      if (!hit || !usePrefs.getState().tooltips) return;
      // Read when it shows (it may have changed), and not for something gone from the page by then.
      timer = window.setTimeout(() => {
        const text = hit.getAttribute("data-tip");
        if (hit.isConnected && text) setTip({ text, el: hit });
      }, 380);
    };
    const leave = () => (hide(), (cur = null));
    box.addEventListener("pointerover", over);
    box.addEventListener("pointerleave", leave);
    box.addEventListener("pointerdown", hide, true);
    box.addEventListener("wheel", hide, { passive: true });
    return () => {
      box.removeEventListener("pointerover", over);
      box.removeEventListener("pointerleave", leave);
      box.removeEventListener("pointerdown", hide, true);
      box.removeEventListener("wheel", hide);
      hide();
    };
  }, [root]);
  useLayoutEffect(() => {
    if (!tip || !bubble.current) return;
    const a = tip.el.getBoundingClientRect(), b = bubble.current.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight, gap = 8;
    // Above it, or below when there's no room; inside the window.
    let y = a.top - gap - b.height;
    if (y < 8) y = a.bottom + gap;
    const x = a.left + a.width / 2 - b.width / 2;
    setPos({ x: Math.round(Math.min(Math.max(8, x), vw - b.width - 8)), y: Math.round(Math.min(Math.max(8, y), vh - b.height - 8)) });
  }, [tip]);
  if (!tip) return null;
  return createPortal(
    <span
      ref={bubble}
      role="tooltip"
      className="pointer-events-none fixed z-[100] flex w-max max-w-64 items-center gap-2 border border-edge-strong bg-void px-2 py-1 text-mini leading-snug text-fg shadow-float animate-pop"
      style={{ left: pos?.x ?? 0, top: pos?.y ?? 0, visibility: pos ? "visible" : "hidden" }}
    >
      {tip.text}
    </span>,
    document.body,
  );
}

export function IconButton({
  label,
  keys,
  action,
  active,
  onClick,
  children,
  side = "bottom",
  className,
  disabled,
  tone = "default",
  framed,
}: {
  /** A visible frame, for buttons that stand on their own next to framed controls. */
  framed?: boolean;
  label: string;
  keys?: string;
  action?: ActionId;
  active?: boolean;
  onClick?: () => void;
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  className?: string;
  disabled?: boolean;
  tone?: "default" | "danger";
}) {
  const shortcut = useKeyLabel(action);
  return (
    <Tip label={label} keys={keys} action={action} side={side}>
      <button
        type="button"
        aria-label={label}
        aria-keyshortcuts={keys ?? shortcut}
        aria-pressed={active}
        disabled={disabled}
        onClick={onClick}
        className={cn(
          "relative inline-flex size-8 items-center justify-center border transition-colors disabled:opacity-50 disabled:hover:border-transparent pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5 pointer-coarse:before:content-['']",
          active
            ? "border-accent/50 bg-accent/8 text-accent"
            : tone === "danger"
              ? "border-transparent text-muted hover:border-danger/50 hover:text-danger"
              : framed
                ? "border-edge-strong text-soft hover:border-faint hover:text-fg"
                : "border-transparent text-muted hover:border-edge-strong hover:text-fg",
          className,
        )}
      >
        {children}
      </button>
    </Tip>
  );
}

export function Button({
  children,
  onClick,
  variant = "subtle",
  className,
  disabled,
  type = "button",
  title,
}: {
  children: ReactNode;
  onClick?: () => void;
  /** Tooltip. */
  title?: string;
  /** `solid`: the one action a view is for (Export), filled mint. */
  variant?: "primary" | "solid" | "subtle" | "ghost";
  className?: string;
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      title={title}
      className={cn(
        "relative inline-flex items-center justify-center gap-1.5 border font-medium whitespace-nowrap transition-colors disabled:opacity-50 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-1.5 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']",
        // Defaults only where the caller didn't size it: two classes for one property don't override by order.
        !/(^|\s)h-/.test(className ?? "") && "h-8",
        !/(^|\s)px-/.test(className ?? "") && "px-3",
        !/(^|\s)text-(micro|mini|small|base)/.test(className ?? "") && "text-small",
        variant === "primary" && "border-accent/60 bg-accent/12 text-accent hover:border-accent hover:bg-accent/20",
        variant === "solid" && "border-accent bg-accent text-accent-ink hover:border-[color-mix(in_srgb,var(--color-accent)_70%,white)] hover:bg-[color-mix(in_srgb,var(--color-accent)_70%,white)]",
        variant === "subtle" && "border-edge-strong text-soft hover:border-faint hover:text-fg",
        variant === "ghost" && "border-transparent text-muted hover:border-edge-strong hover:text-fg",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  className,
  size = "md",
  label,
  columns,
}: {
  value: T;
  options: { value: T; label: ReactNode; title?: string }[];
  onChange: (v: T) => void;
  className?: string;
  size?: "sm" | "md";
  /** What the choice is about, for screen readers. */
  label?: string;
  /** Options that don't fit on one row: this many side by side. */
  columns?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // The last one fills what's left of its row.
  const over = columns ? options.length % columns : 0;
  // A radio group the standard way: one tab stop on the chosen option, arrow keys move and choose.
  const move = (d: number) => {
    const i = options.findIndex((o) => o.value === value);
    const next = options[(i + d + options.length) % options.length];
    onChange(next.value);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
  };
  return (
    <div
      ref={ref}
      className={cn("border border-edge-strong", columns ? "grid gap-px bg-edge-strong" : "flex", className)}
      style={columns ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}
      role="radiogroup"
      aria-label={label}
      onKeyDown={(e) => {
        const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!d) return;
        e.preventDefault();
        e.stopPropagation();
        move(d);
      }}
    >
      {options.map((o, i) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          style={over && i === options.length - 1 ? { gridColumn: `span ${columns! - over + 1}` } : undefined}
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cn(
            // Five or more options share the width with less padding, so they fit the narrow panel.
            "flex-1 whitespace-nowrap transition-colors",
            !columns && "not-first:border-l not-first:border-edge-strong",
            options.length > 4 ? "px-1" : "px-2",
            size === "sm" ? "h-6 text-micro pointer-coarse:h-9" : "h-7 text-mini pointer-coarse:h-10",
            // The chosen one reads at a glance: a filled cell with a mint bar along its bottom.
            o.value === value ? cn("font-medium text-accent shadow-[inset_0_-2px_0_var(--color-accent)]", columns ? "bg-[color-mix(in_srgb,var(--color-accent)_15%,var(--color-void))]" : "bg-accent/15")
              : cn("text-muted hover:bg-elevated hover:text-fg", !!columns && "bg-void"),
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        // The hit area reaches past the drawn switch, more so for fingers.
        "relative h-5 w-9 shrink-0 border transition-colors before:absolute before:-inset-x-1.5 before:-inset-y-2 before:content-[''] pointer-coarse:before:-inset-3",
        // On is accent with the knob right, off is grey with the knob left: position tells them apart, not only colour.
        checked ? "border-accent bg-accent" : "border-edge-strong bg-raised",
      )}
    >
      <span
        className={cn(
          "absolute top-[3px] left-0 size-3 transition-transform",
          checked ? "translate-x-[19px] bg-accent-ink" : "translate-x-[3px] bg-muted",
        )}
      />
    </button>
  );
}

/** Small "?" that explains a control on hover, or on keyboard focus. */
export function Hint({ text }: { text: string }) {
  return (
    <Tip label={text} side="left" tap>
      <span tabIndex={0} role="img" aria-label={text} className="relative inline-flex size-[18px] cursor-help items-center justify-center border border-faint text-micro leading-none text-muted before:absolute before:-inset-2 before:content-[''] hover:border-soft hover:text-soft">
        ?
      </span>
    </Tip>
  );
}

/** A control's label that explains it on hover, underlined with dots instead of a "?". */
export function HintLabel({ label, hint, className }: { label: string; hint?: string; className?: string }) {
  // With a hint, the label takes focus (and a tap), so keyboards and fingers can read it too.
  // The pixel font is wide, so a long label takes a second line rather than being cut off.
  const text = (
    <span tabIndex={hint ? 0 : undefined} className={cn("line-clamp-2 text-mini leading-[14px] text-soft", hint && "cursor-help underline decoration-transparent decoration-dotted underline-offset-[3px] transition-colors hover:decoration-faint focus-visible:decoration-soft", className)}>
      {label}
    </span>
  );
  if (!hint) return text;
  return (
    <Tip label={hint} side="left" className="min-w-0" tap>
      {text}
    </Tip>
  );
}

/**
 * Slider with label, live value, type-in editing, keyboard steps and
 * double-click to reset. A small tick marks the default value. `inline` puts
 * label, track and value on one row.
 */
export function Slider({
  label,
  value,
  min,
  max,
  step,
  defaultValue,
  format,
  onChange,
  hint,
  accent,
  mid,
  adornment,
  inline,
}: {
  inline?: boolean;
  /** Shown beside the value, e.g. the keyframe ◆. */
  adornment?: ReactNode;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** The value at the slider's halfway point: a curved slider with more room at the low end. */
  mid?: number;
  defaultValue?: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
  hint?: string;
  accent?: string;
}) {
  const track = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [dragging, setDragging] = useState(false);

  const quantize = (v: number) => {
    const q = Math.round((v - min) / step) * step + min;
    const decimals = (String(step).split(".")[1] ?? "").length;
    return Math.min(max, Math.max(min, Number(q.toFixed(decimals))));
  };
  // Curved: position = value^(1/k), with k chosen so `mid` sits halfway.
  const tm = mid !== undefined ? (mid - min) / (max - min || 1) : 0.5;
  const k = tm > 0 && tm < 1 ? Math.log(tm) / Math.log(0.5) : 1;
  const fromPointer = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return quantize(min + t ** k * (max - min));
  };
  const frac = (v: number) => ((Math.min(max, Math.max(min, v)) - min) / (max - min || 1)) ** (1 / k);
  const color = accent ?? "var(--color-accent)";

  const readout = editing ? (
    <input
      autoFocus
      aria-label={`${label}: type a value`}
      className="no-spinner h-4 w-16 bg-void px-1 text-right font-mono text-mini text-fg outline outline-accent"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const v = parseFloat(draft);
        if (Number.isFinite(v)) onChange(quantize(v));
        setEditing(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setEditing(false);
        e.stopPropagation();
      }}
    />
  ) : (
    <button
      type="button"
      aria-label={`${label}: ${format(value)}. Type a value`}
      className="px-1 font-mono text-mini text-muted tabular-nums whitespace-nowrap hover:bg-raised hover:text-fg"
      onClick={() => {
        setDraft(String(value));
        setEditing(true);
      }}
      title="Click to type a value"
    >
      {format(value)}
    </button>
  );
  const bar = (
    <div
      ref={track}
      role="slider"
      tabIndex={0}
      aria-label={label}
      // The hover explanation, read out with the control too.
      aria-describedby={hint ? hintId : undefined}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={format(value)}
      // Dragged with a finger without the page scrolling or zooming under it.
      className="relative flex h-7 min-w-0 cursor-ew-resize touch-none items-center outline-none focus-visible:outline-1 focus-visible:outline-offset-0 pointer-coarse:h-10"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
        onChange(fromPointer(e.clientX));
      }}
      onPointerMove={(e) => {
        if (dragging) onChange(fromPointer(e.clientX));
      }}
      onPointerUp={() => setDragging(false)}
      onPointerCancel={() => setDragging(false)}
      onDoubleClick={() => defaultValue !== undefined && onChange(defaultValue)}
      onKeyDown={(e) => {
        const big = e.shiftKey ? 10 : 1;
        if (e.key === "ArrowRight" || e.key === "ArrowUp") onChange(quantize(value + step * big));
        else if (e.key === "ArrowLeft" || e.key === "ArrowDown") onChange(quantize(value - step * big));
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {/* A hairline track, the filled part in the zone's colour, and a square thumb. */}
      <div className="absolute inset-x-0 h-px bg-edge-strong" />
      <div className="absolute left-0 h-px" style={{ width: `${frac(value) * 100}%`, background: color }} />
      {defaultValue !== undefined && (
        <div
          className="absolute h-[7px] w-px bg-faint"
          style={{ left: `${frac(defaultValue) * 100}%` }}
          title="Default (double-click to reset)"
        />
      )}
      <div
        className={cn(
          "absolute size-[11px] -translate-x-1/2 transition-transform",
          dragging ? "scale-125" : "group-hover/slider:scale-110",
        )}
        style={{ left: `${frac(value) * 100}%`, background: color }}
      />
    </div>
  );

  if (inline) {
    return (
      // The label column can be narrowed with --label (beside the direction dial).
      <div className="group/slider grid h-7 grid-cols-[var(--label,76px)_minmax(0,1fr)_76px] items-center gap-x-2.5 select-none pointer-coarse:h-10">
        <HintLabel label={label} hint={hint} />
        {hint && <span id={hintId} className="sr-only">{hint}</span>}
        {bar}
        {/* A fixed column, so every track ends in the same place; the key ◆ leads it, clear of the track. */}
        <span className="flex items-center justify-end gap-0.5">
          {adornment && <span className="mr-auto flex items-center">{adornment}</span>}
          {readout}
        </span>
      </div>
    );
  }
  return (
    <div className="group/slider select-none">
      <div className="mb-1 flex h-4 items-center gap-1.5">
        <span className="text-mini text-soft">{label}</span>
        {hint && <Hint text={hint} />}
        {hint && <span id={hintId} className="sr-only">{hint}</span>}
        <span className="flex-1" />
        {adornment}
        {readout}
      </div>
      {bar}
    </div>
  );
}

/** Direction picker: a dial, or a row of the four directions with the angle to type. 0° = right, 90° = up. */
export function AngleDial({
  label,
  value,
  onChange,
  hint,
  defaultValue,
  adornment,
  compact,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  hint?: string;
  defaultValue?: number;
  adornment?: ReactNode;
  /** Only the dial: its label and value are shown elsewhere. Without it, a row like a slider: label, the four directions, the angle. */
  compact?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const angleFrom = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    let a = (Math.atan2(-dy, dx) * 180) / Math.PI;
    if (a < 0) a += 360;
    // Snap to 15° unless Alt is held.
    return e.altKey ? Math.round(a) : (Math.round(a / 15) * 15) % 360;
  };
  const rad = (value * Math.PI) / 180;
  const presets: [number, string][] = [[180, "←"], [90, "↑"], [0, "→"], [270, "↓"]];
  const dial = (
    <div
      ref={ref}
      className={cn("relative shrink-0 cursor-grab border border-edge-strong active:cursor-grabbing", "size-[52px] bg-void")}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag(true);
        onChange(angleFrom(e));
      }}
      onPointerMove={(e) => drag && onChange(angleFrom(e))}
      onPointerUp={() => setDrag(false)}
      onDoubleClick={() => defaultValue !== undefined && onChange(defaultValue)}
      role="slider"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={359}
      aria-valuenow={value}
      aria-valuetext={`${Math.round(value)} degrees`}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowUp") onChange((value + 15) % 360);
        else if (e.key === "ArrowRight" || e.key === "ArrowDown") onChange((value + 345) % 360);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <svg viewBox="-22 -22 44 44" className="absolute inset-0 size-full">
        <rect x="-1.5" y="-1.5" width="3" height="3" className="fill-faint" />
        <line x1="0" y1="0" x2={Math.cos(rad) * 15} y2={-Math.sin(rad) * 15} stroke="var(--color-accent)" strokeWidth="1.5" />
        <rect x={Math.cos(rad) * 15 - 3} y={-Math.sin(rad) * 15 - 3} width="6" height="6" fill="var(--color-accent)" />
      </svg>
    </div>
  );
  if (compact) {
    return (
      <Tip label={hint ?? label} side="left">
        {dial}
      </Tip>
    );
  }
  // One row like a slider's: label, the four straight directions, value. Any other angle is typed in.
  const preset = presets.find(([a]) => Math.round(value) % 360 === a)?.[0] ?? -1;
  return (
    <div className="group/slider grid h-7 grid-cols-[var(--label,76px)_minmax(0,1fr)_76px] items-center gap-x-2.5 select-none pointer-coarse:h-10">
      <HintLabel label={label} hint={hint} />
      <Segmented label={label} value={preset} options={presets.map(([a, l]) => ({ value: a, label: l }))} onChange={onChange} className="min-w-0 [&>button]:min-w-0 [&>button]:px-0" />
      <span className="flex items-center justify-end gap-0.5">
        {adornment && <span className="mr-auto flex items-center">{adornment}</span>}
        {editing ? (
          <input
            autoFocus
            aria-label={`${label}: type an angle`}
            className="no-spinner h-4 w-12 bg-void px-1 text-right font-mono text-mini text-fg outline outline-accent"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              const v = parseFloat(draft);
              if (Number.isFinite(v)) onChange(((Math.round(v) % 360) + 360) % 360);
              setEditing(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setEditing(false);
              e.stopPropagation();
            }}
          />
        ) : (
          <button
            type="button"
            aria-label={`${label}: ${Math.round(value)}°. Type an angle`}
            title="Click to type an angle"
            onClick={() => {
              setDraft(String(Math.round(value)));
              setEditing(true);
            }}
            onDoubleClick={() => defaultValue !== undefined && onChange(defaultValue)}
            className="px-1 font-mono text-mini text-muted tabular-nums whitespace-nowrap hover:bg-raised hover:text-fg"
          >
            {Math.round(value)}°
          </button>
        )}
      </span>
    </div>
  );
}

/** Popover anchored below its trigger; closes on outside click / Escape. */
export function Popover({
  open,
  onClose,
  children,
  className,
  align = "left",
  at,
  label,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  align?: "left" | "right" | "center";
  /** Open at this point on screen instead (e.g. a right-click menu). */
  at?: { x: number; y: number };
  /** Its name for screen readers. */
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Focus goes into the box when it opens (unless something in it took it
  // already, like a search field), and back to what opened it when it closes.
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const el = ref.current;
    if (el && !el.contains(document.activeElement)) {
      const first = el.querySelector<HTMLElement>("[data-first]") ?? el.querySelector<HTMLElement>("input, button:not(:disabled), [tabindex='0'], a[href]");
      first?.focus({ preventScroll: true });
    }
    return () => {
      if (opener && document.contains(opener) && (!document.activeElement || document.activeElement === document.body || ref.current?.contains(document.activeElement)))
        opener.focus({ preventScroll: true });
    };
  }, [open]);
  // Arrow keys move between the box's buttons, as in a menu.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
    if (!items.length || (e.target as HTMLElement).closest("input, [role='slider'], [role='radiogroup']")) return;
    e.preventDefault();
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
  };
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const el = ref.current;
      if (el && !el.contains(e.target as Node) && !el.parentElement?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key);
    };
  }, [open, onClose]);
  // Nudge the box onto whole pixels: anchored to a button whose place depends
  // on text widths, it can land between pixels and blur its 1px border. It
  // also moves back inside the window when it would stick out of it.
  const [nudge, setNudge] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) return setNudge(null);
    const el = ref.current;
    if (!el) return;
    // Measured without the entrance animation's transform (this restarts it).
    el.style.animation = "none";
    el.style.transform = "";
    const r = el.getBoundingClientRect();
    el.style.animation = "";
    const fit = (lo: number, hi: number, max: number) => (lo < 8 ? 8 - lo : hi > max - 8 ? Math.max(8 - lo, max - 8 - hi) : 0);
    const x = r.left + fit(r.left, r.right, window.innerWidth);
    const y = r.top + fit(r.top, r.bottom, window.innerHeight);
    setNudge({ x: Math.round(x) - r.left, y: Math.round(y) - r.top });
  }, [open, at?.x, at?.y]);
  if (!open) return null;
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      onKeyDown={onKeyDown}
      // A transform, so the margin and translate classes stay as they are.
      style={{
        ...(at && { left: at.x, top: at.y }),
        ...(nudge && { transform: `translate(${nudge.x}px, ${nudge.y}px)` }),
      }}
      className={cn(
        "z-40 border border-edge-strong bg-void p-2 shadow-float animate-pop",
        at ? "fixed" : "absolute",
        !at && align === "left" && "left-0",
        !at && align === "right" && "right-0",
        !at && align === "center" && "left-1/2 -translate-x-1/2",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Measures an element; used to fit the canvas to the stage. */
export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}
