import { dayText } from "@otter/client/agents/chat-time";
import {
  driveApi,
  type DriveArtifact,
  type DriveFolder,
} from "@otter/extension-otter-drive/shared/api";
import {
  KINDS,
  documentAccess,
  kindOf,
  previewQuery,
  streamQuery,
  type Kind,
} from "@otter/extension-otter-drive/shared/documents";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { SwipeRow } from "@otter/ui-native/components/swipe-row";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { Link, router, type Href } from "expo-router";
import { memo, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { HeldRow } from "../frame/held-row.tsx";
import { openedPage } from "./pages.ts";
import {
  linkMenuItems,
  rowActions,
  useDocumentActions,
  useFolderActions,
  useFolderList,
  useRun,
  type ActionGroups,
} from "./actions.tsx";

const KIND_ICONS: Record<Kind, IconName> = {
  documents: "doc.text",
  spreadsheets: "tablecells",
  pages: "globe",
  pdfs: "doc.richtext",
  images: "photo",
  videos: "film",
  other: "shippingbox",
};

const TILE = 44;

/** Where a document's row and menu lead: its screen, with the folder it was listed in. */
export const documentHref = (id: string, folderId: string | undefined): Href => ({
  pathname: "/drive/documents/[id]",
  params: { id, ...(folderId ? { folder: folderId } : {}) },
});

/** A row the Files app's way: a tile, a name and what it is; touch and hold for what to do with it. */
function Row({
  href,
  tile,
  title,
  trailing,
  lines,
  groups,
  swipe,
  warm,
}: {
  href: Href;
  tile: ReactNode;
  title: string;
  trailing?: ReactNode;
  lines: ReactNode;
  groups: ActionGroups;
  swipe?: Parameters<typeof SwipeRow>[0]["trailing"];
  /** As a finger lands on it: what opening it will need. */
  warm?: () => void;
}) {
  const theme = useTheme();
  return (
    <HeldRow open={() => router.push(href)} actions={rowActions(groups)}>
      <SwipeRow trailing={swipe}>
        <Link href={href} asChild>
          <Link.Trigger>
            <Pressable accessibilityRole="button" onPressIn={warm}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  paddingHorizontal: 16,
                  paddingVertical: 9,
                  backgroundColor: theme.colors.canvas,
                }}
              >
                <View
                  style={{
                    width: TILE,
                    height: TILE,
                    borderRadius: 10,
                    borderCurve: "continuous",
                    overflow: "hidden",
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: alpha(theme.colors.foreground, 0.06),
                  }}
                >
                  {tile}
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text size="base" weight="medium" numberOfLines={1} style={{ flex: 1 }}>
                      {title}
                    </Text>
                    {trailing}
                  </View>
                  {lines}
                </View>
              </View>
            </Pressable>
          </Link.Trigger>
          <Link.Preview style={{ backgroundColor: theme.colors.canvas }} />
          <Link.Menu>{linkMenuItems(groups)}</Link.Menu>
        </Link>
      </SwipeRow>
    </HeldRow>
  );
}

export const FolderRow = memo(function FolderRow({ folder }: { folder: DriveFolder }) {
  const groups = useFolderActions(folder);
  return (
    <Row
      href={{ pathname: "/drive/folders/[id]", params: { id: folder.id } }}
      tile={<Icon name="folder.fill" size={20} color="primary" />}
      title={folder.name}
      trailing={
        folder.shared ? <Icon name="person.2.fill" size={11} color="faintForeground" /> : null
      }
      lines={
        <Text size="body" color="mutedForeground" numberOfLines={1}>
          Folder
        </Text>
      }
      groups={groups}
    />
  );
});

/**
 * A thumbnail's place on disk, by the document's version rather than its URL: Drive's thumbnail
 * links expire within minutes, so each list hands out new ones for the same picture.
 */
const thumbnailKey = (a: DriveArtifact) =>
  `otter-drive:thumb:${a.id}:${a.current?.number ?? a.updatedAt}`;

/**
 * A document's picture: its thumbnail, else its kind's symbol. Drive serves thumbnails same-site
 * only: one that won't load comes through core instead, as the web's cards do.
 */
function Thumbnail({ artifact: a, size }: { artifact: DriveArtifact; size: number }) {
  const [direct, setDirect] = useState(true);
  const fetched = useQuery({
    queryKey: ["otter-drive", "thumbnail", a.id],
    queryFn: () => driveApi.thumbnail(a.id, a.folderId || undefined),
    enabled: a.thumbnailUrl !== null && !direct,
    retry: false,
    staleTime: 4 * 60_000,
  });
  const src = !a.thumbnailUrl ? null : direct ? a.thumbnailUrl : (fetched.data ?? null);
  if (!src) return <Icon name={KIND_ICONS[kindOf(a)]} size={size * 0.42} color="mutedForeground" />;
  return (
    <Image
      source={{ uri: src, cacheKey: thumbnailKey(a) }}
      recyclingKey={a.id}
      contentFit="cover"
      contentPosition="top"
      transition={0}
      onError={() => setDirect(false)}
      style={{ width: size, height: size }}
    />
  );
}

export const DocumentRow = memo(function DocumentRow({
  artifact: a,
  folderId,
  now,
}: {
  artifact: DriveArtifact;
  folderId: string | undefined;
  now: number;
}) {
  const theme = useTheme();
  const run = useRun();
  const qc = useQueryClient();
  const groups = useDocumentActions(a, { folderId });
  const { canEdit } = documentAccess(a, useFolderList());
  const subtitle = a.description || a.current?.entryPath || "";
  const meta = [
    KINDS[kindOf(a)].one,
    a.shared ? "Shared" : null,
    a.versionCount > 1 ? `v${a.current?.number ?? a.versionCount}` : null,
    a.archived ? "Archived" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Row
      href={documentHref(a.id, folderId)}
      tile={<Thumbnail artifact={a} size={TILE} />}
      title={a.title}
      trailing={
        <Text size="sm" color="faintForeground" tabular>
          {dayText(Date.parse(a.updatedAt), now, null)}
        </Text>
      }
      lines={
        <>
          {subtitle ? (
            <Text size="body" color="mutedForeground" numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
          <Text size="sm" color="faintForeground" numberOfLines={1}>
            {meta}
          </Text>
        </>
      }
      groups={groups}
      warm={() => {
        const version = a.current?.number ?? null;
        if (kindOf(a) === "videos") void qc.prefetchQuery(streamQuery(a.id, folderId, version));
        else if (!openedPage(qc, a.id, version))
          void qc.prefetchQuery(previewQuery(a.id, folderId, version));
      }}
      swipe={
        canEdit
          ? {
              title: a.archived ? "Restore" : "Archive",
              icon: a.archived ? "arrow.uturn.backward" : "archivebox",
              tint: theme.colors.primary,
              onPerform: () =>
                void run(
                  () => driveApi.setArchived(a.id, folderId, !a.archived),
                  a.archived ? "Restored" : "Archived",
                ),
            }
          : undefined
      }
    />
  );
});
