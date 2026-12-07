import { NavGlyph } from "@otter/otter-web/extension-kit";
import { cn } from "@otter/ui/lib/utils";

const box = (x: number, y: number, width: number, height: number, r: number) =>
  `M${x + r} ${y}H${x + width - r}A${r} ${r} 0 0 1 ${x + width} ${y + r}V${y + height - r}A${r} ${r} 0 0 1 ${x + width - r} ${y + height}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + height - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
const disc = (cx: number, cy: number, r: number) =>
  `M${cx - r} ${cy}A${r} ${r} 0 1 0 ${cx + r} ${cy}A${r} ${r} 0 1 0 ${cx - r} ${cy}Z`;

// A banknote, on the kit's grid for the rail's glyphs (Navigation 1.4: a 60-unit contour). The
// Otterware kit has no Accounting symbol yet; this stands in for it.
const NOTE = box(140, 264, 746, 480, 132);
const COIN = disc(513, 504, 112);
const MARKS = `${disc(292, 504, 36)}${disc(734, 504, 36)}`;

/** Filled, the coin and marks cut out of it. */
export const ACCOUNTING = `${NOTE}${COIN}${MARKS}`;
const ACCOUNTING_UNSELECTED = [
  `${NOTE}${box(200, 324, 626, 360, 76)}`,
  `${COIN}${disc(513, 504, 54)}`,
  MARKS,
];

export const AccountingGlyph = (props: { selected?: boolean; className?: string }) => (
  <NavGlyph solid={ACCOUNTING} outline={ACCOUNTING_UNSELECTED} {...props} />
);

/** Otter Accounting's app icon: its glyph on the ivory tile the Otterware apps share. */
export function OtterAccountingIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 1024 1024" className={cn("size-4", className)} aria-hidden>
      <rect width="1024" height="1024" rx="230" fill="#f8f5ec" />
      <path fill="#2c2f31" fillRule="evenodd" d={ACCOUNTING} />
    </svg>
  );
}
