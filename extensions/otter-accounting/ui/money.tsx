import { cn } from "@otter/ui/lib/utils";

import { formatMoney } from "../shared/money";

/** An amount: money in is green and says "+", money out is plain. */
export function Money({
  minor,
  currency,
  signed = true,
  className,
}: {
  minor: number;
  currency: string;
  signed?: boolean;
  className?: string;
}) {
  return (
    <span className={cn("tabular-nums", signed && minor > 0 && "text-success", className)}>
      {formatMoney(minor, currency, signed && minor > 0)}
    </span>
  );
}
