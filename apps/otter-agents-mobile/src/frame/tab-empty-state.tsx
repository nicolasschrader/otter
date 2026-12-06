import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Icon } from "@otter/ui-native/components/icon";
import type { ComponentProps } from "react";
import { View } from "react-native";

const BODY_TOP = 190;
const ICON_SIZE = 44;

/** Aligns tab empty-state headings despite different space for filters and symbols. */
export function TabEmptyState({
  headerHeight,
  icon,
  ...body
}: ComponentProps<typeof EmptyState> & { headerHeight: number }) {
  return (
    <View style={{ paddingTop: BODY_TOP - headerHeight - ICON_SIZE, alignItems: "center" }}>
      <View style={{ height: ICON_SIZE }}>
        {icon ? (
          <Icon name={icon} size={ICON_SIZE} color="mutedForeground" style={{ marginTop: 8 }} />
        ) : null}
      </View>
      <EmptyState {...body} />
    </View>
  );
}
