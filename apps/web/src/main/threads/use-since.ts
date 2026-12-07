import { useEffect, useMemo, useState } from "react";
import { rangeSince, type TriageRange } from "@otter/client/mail/triage";

const startOfToday = () => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
};

/** Where a filter's range starts: moves on at midnight, or when the window comes back after it
    (a computer asleep overnight), and holds still in between so the query stays the same. */
export function useSince(range: TriageRange): number | undefined {
  const [today, setToday] = useState(startOfToday);
  useEffect(() => {
    const check = () => setToday(startOfToday());
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const timer = setTimeout(check, tomorrow.getTime() - Date.now() + 1000);
    window.addEventListener("focus", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", check);
    };
  }, [today]);
  return useMemo(() => rangeSince(range, new Date(today)), [range, today]);
}
