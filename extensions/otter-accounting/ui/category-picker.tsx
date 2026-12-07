import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@otter/ui/components/command";
import { Popover, PopoverPopup, PopoverTrigger } from "@otter/ui/components/popover";
import { CheckIcon } from "lucide-react";
import { useMemo, useState, type ReactElement } from "react";

import type { Category } from "../shared/api";
import { categoryTree } from "../shared/filters";

type Choice = { id: string | null; name: string; search: string; child: boolean };

/**
 * Picks a category from a searchable list, subcategories under their own. `none` adds a first
 * choice that clears it, under that name.
 */
export function CategoryPicker({
  categories,
  value,
  onPick,
  none,
  children,
}: {
  categories: readonly Category[];
  value: string | null | undefined;
  onPick: (id: string | null) => void;
  none?: string;
  children: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const choices = useMemo<Choice[]>(
    () => [
      ...(none ? [{ id: null, name: none, search: none, child: false }] : []),
      ...categoryTree(categories).flatMap((top) => [
        { id: top.id, name: top.name, search: top.name, child: false },
        ...top.children.map((c) => ({
          id: c.id,
          name: c.name,
          search: `${top.name} ${c.name}`,
          child: true,
        })),
      ]),
    ],
    [categories, none],
  );
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger render={children} />
      <PopoverPopup padding="none" align="start" className="w-64">
        <Command
          items={choices}
          itemToStringValue={(choice: Choice) => choice.search}
          value={query}
          onValueChange={setQuery}
        >
          <CommandInput placeholder="Category…" className="text-sm" autoFocus />
          <CommandEmpty>No categories found.</CommandEmpty>
          <CommandList className="max-h-72">
            {(choice: Choice) => (
              <CommandItem
                key={choice.id ?? "none"}
                value={choice}
                className={choice.child ? "pl-7" : "font-medium"}
                onClick={() => {
                  setOpen(false);
                  setQuery("");
                  onPick(choice.id);
                }}
              >
                <span className="flex-1 truncate">{choice.name}</span>
                {value !== undefined && choice.id === value ? <CheckIcon /> : null}
              </CommandItem>
            )}
          </CommandList>
        </Command>
      </PopoverPopup>
    </Popover>
  );
}
