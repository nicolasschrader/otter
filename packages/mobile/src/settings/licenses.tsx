import { Icon } from "@otter/ui-native/components/icon";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { FlashList } from "@shopify/flash-list";
import { useQuery } from "@tanstack/react-query";
import { openBrowserAsync } from "expo-web-browser";
import { useState } from "react";
import { Pressable, View } from "react-native";

export type License = {
  name: string;
  version: string | null;
  license: string;
  noticeText: string;
  sourceUrl: string | null;
};

/**
 * What the app is built on, with its licenses (Licenses.swift): a row each, its notice under it
 * when opened. `load` reads the app's generated list (about 1 MB) when the page opens.
 */
export function LicensesScreen({ load }: { load: () => Promise<License[]> }) {
  const theme = useTheme();
  const licenses = useQuery({ queryKey: ["licenses"], queryFn: load, staleTime: Infinity }).data;
  const [open, setOpen] = useState<string | null>(null);
  if (!licenses) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <Spinner />
      </View>
    );
  }
  return (
    <FlashList
      data={licenses}
      extraData={open}
      keyExtractor={(license) => `${license.name}@${license.version ?? ""}`}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingHorizontal: 20, paddingVertical: 12 }}
      renderItem={({ item }) => {
        const key = `${item.name}@${item.version ?? ""}`;
        const shown = open === key;
        return (
          <View style={{ paddingVertical: 12, gap: 8 }}>
            <Pressable
              onPress={() => setOpen(shown ? null : key)}
              accessibilityRole="button"
              accessibilityLabel={`${item.name}, ${item.license}`}
              accessibilityState={{ expanded: shown }}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "baseline",
                gap: 8,
                opacity: pressed ? 0.5 : 1,
              })}
            >
              <Text
                size="lg"
                weight="semibold"
                numberOfLines={shown ? undefined : 1}
                style={{ flex: 1 }}
              >
                {item.name}
              </Text>
              <Text size="body" color="mutedForeground">
                {item.license}
              </Text>
              <Icon
                name={shown ? "chevron.up" : "chevron.down"}
                size={11}
                weight="semibold"
                color="faintForeground"
              />
            </Pressable>
            {shown ? (
              <>
                {item.sourceUrl ? (
                  <Text
                    size="body"
                    color="primary"
                    accessibilityRole="link"
                    onPress={() => void openBrowserAsync(item.sourceUrl!)}
                  >
                    {item.sourceUrl.replace("https://", "")}
                  </Text>
                ) : null}
                <Text
                  size="xs"
                  selectable
                  style={{
                    fontFamily: theme.fonts.mono,
                    color: alpha(theme.colors.foreground, 0.8),
                  }}
                >
                  {item.noticeText}
                </Text>
              </>
            ) : null}
          </View>
        );
      }}
    />
  );
}
