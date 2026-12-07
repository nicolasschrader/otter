import { InboxIcon, ListFilterIcon } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@otter/ui/components/context-menu";
import {
  SidebarBody,
  SidebarRow,
  SidebarSection,
  SidebarSectionAction,
} from "@otter/ui/components/sidebar";
import { useCombinedCounts } from "@otter/client/mail/hooks";
import { ALL_PRESET, triageRules, type TriagePreset } from "@otter/client/mail/triage";
import type { MailAccount } from "@otter/client/mail/types";
import { PLACE } from "../place-menu";
import { usePresetEditor } from "./preset-editor";
import { useThreadPresets } from "./presets";
import { useSince } from "./use-since";

export function ThreadsSidebar({
  accounts,
  presetId,
  onSelect,
}: {
  accounts: MailAccount[];
  presetId: string;
  onSelect: (presetId: string) => void;
}) {
  const presets = useThreadPresets();
  const openEditor = usePresetEditor((s) => s.open);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SidebarBody>
        <SidebarSection
          title="Filters"
          action={<SidebarSectionAction label="New filter" onClick={() => openEditor()} />}
        >
          <PresetRow
            preset={ALL_PRESET}
            accounts={accounts}
            selected={presetId === ALL_PRESET.id}
            onSelect={onSelect}
          />
          {presets.map((preset) => (
            <ContextMenu key={preset.id}>
              <ContextMenuTrigger>
                <PresetRow
                  preset={preset}
                  accounts={accounts}
                  selected={presetId === preset.id}
                  onSelect={onSelect}
                />
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem onClick={() => openEditor(preset)}>Edit filter…</ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          ))}
        </SidebarSection>
      </SidebarBody>
    </div>
  );
}

function PresetRow({
  preset,
  accounts,
  selected,
  onSelect,
}: {
  preset: TriagePreset;
  accounts: MailAccount[];
  selected: boolean;
  onSelect: (presetId: string) => void;
}) {
  const since = useSince(preset.range);
  const counts = useCombinedCounts(
    triageRules(preset, accounts),
    `threads:${preset.id}`,
    true,
    since,
  );
  const Icon = preset.id === ALL_PRESET.id ? InboxIcon : ListFilterIcon;
  return (
    <SidebarRow
      icon={<Icon />}
      title={preset.name}
      selected={selected}
      badge={counts.data?.threads ?? 0}
      {...PLACE}
      onClick={() => onSelect(preset.id)}
    />
  );
}
