import { useNow } from "@otter/client/agents/chat-shelves";
import { dayText } from "@otter/client/agents/chat-time";
import { host } from "@otter/client/host";
import {
  driveApi,
  type DriveArtifact,
  type DrivePreview,
} from "@otter/extension-otter-drive/shared/api";
import {
  KINDS,
  kindOf,
  listed,
  previewQuery,
  type Kind,
} from "@otter/extension-otter-drive/shared/documents";
import { errorText } from "@otter/extension-otter-drive/shared/hooks";
import { parseDelimited } from "@otter/extension-otter-drive/shared/table";
import { Button } from "@otter/ui-native/components/button";
import { Chip } from "@otter/ui-native/components/chip";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Icon } from "@otter/ui-native/components/icon";
import { Markdown } from "@otter/ui-native/components/markdown";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { FlashList } from "@shopify/flash-list";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { Stack, router, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SourceText } from "../chat/file-screen.tsx";
import { toolbarMenuItems, openShare, useDocumentActions } from "./actions.tsx";
import { KIND_ICONS, Thumbnail } from "./rows.tsx";

/** A document (the web's `DocumentView`): its version as Drive previews it, and what to do with it. */
export function DocumentScreen() {
  const { id, folder } = useLocalSearchParams<{ id: string; folder?: string }>();
  const qc = useQueryClient();
  const artifact = useQuery({
    queryKey: ["otter-drive", "artifact", id],
    queryFn: () => driveApi.artifact(id, folder),
    placeholderData: () => listed(qc, id),
    retry: false,
  });
  const a = artifact.data;
  const versions = useQuery({
    queryKey: ["otter-drive", "versions", id],
    queryFn: () => driveApi.versions(id, folder),
    enabled: (a?.versionCount ?? 0) > 1,
    retry: false,
  });
  const [version, setVersion] = useState<number | null>(null);
  const current = a?.current?.number ?? null;
  const preview = useQuery({
    ...previewQuery(id, folder, version ?? current),
    enabled: a !== undefined,
  });

  const reload = async () => {
    await qc.resetQueries({ queryKey: ["otter-drive", "preview", id] });
    await Promise.all(
      ["artifact", "versions"].map((key) =>
        qc.invalidateQueries({ queryKey: ["otter-drive", key, id] }),
      ),
    );
    await qc.invalidateQueries({ queryKey: ["otter-drive", "artifacts"] });
  };
  const promote = async (number: number) => {
    try {
      await driveApi.promoteVersion(id, folder, number);
      setVersion(null);
      await reload();
      host().notice({ tone: "success", title: `Version ${number} is current again` });
    } catch (error) {
      host().notice({ tone: "error", title: errorText(error) });
    }
  };
  const canEdit = a !== undefined && a.role !== "viewer" && a.role !== null;
  // Drive's link to a page or video lasts minutes: one older than that is asked for again.
  const openPreview = async () => {
    const data = preview.isStale ? (await preview.refetch()).data : preview.data;
    if (data && "url" in data)
      await WebBrowser.openBrowserAsync(data.url).catch(() =>
        host().notice({ tone: "error", title: "Couldn't open it. Try Open in Otter Drive." }),
      );
  };

  return (
    <>
      <Stack.Screen options={{ title: a?.title ?? "" }} />
      {a ? (
        <>
          <Stack.Title asChild>
            <DocumentTitle a={a} version={version} />
          </Stack.Title>
          <DocumentToolbar
            a={a}
            folderId={folder}
            version={version}
            versions={versions.data ?? []}
            choose={(n) => setVersion(n === current ? null : n)}
            promote={
              canEdit && !a.archived && version !== null ? () => void promote(version) : undefined
            }
          />
        </>
      ) : null}
      {artifact.isError || preview.isError ? (
        <Centered>
          <EmptyState
            icon="doc.questionmark"
            title="Couldn't open this document"
            description={errorText(artifact.error ?? preview.error)}
            actions={
              <Button
                title="Retry"
                variant="secondary"
                onPress={() => void Promise.all([artifact.refetch(), preview.refetch()])}
              />
            }
          />
        </Centered>
      ) : a && preview.data ? (
        <Preview
          a={a}
          preview={preview.data}
          version={version ?? current}
          open={() => void openPreview()}
        />
      ) : (
        <Centered>
          <Spinner />
        </Centered>
      )}
    </>
  );
}

/** Its title, and under it when it changed and by whom, as `.navigationSubtitle`. */
function DocumentTitle({ a, version }: { a: DriveArtifact; version: number | null }) {
  const now = useNow(60_000);
  const line = version
    ? `Version ${version} · not the current one`
    : [
        dayText(Date.parse(a.updatedAt), now, null),
        a.current?.createdBy,
        a.versionCount > 1 ? `v${a.current?.number ?? a.versionCount}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
  return (
    <View style={{ alignItems: "center", maxWidth: 200 }} accessible accessibilityRole="header">
      <Text size="md" weight="semibold" numberOfLines={1}>
        {a.title}
      </Text>
      <Text size="xs" color={version ? "warningForeground" : "mutedForeground"} numberOfLines={1}>
        {line}
      </Text>
    </View>
  );
}

function DocumentToolbar({
  a,
  folderId,
  version,
  versions,
  choose,
  promote,
}: {
  a: DriveArtifact;
  folderId: string | undefined;
  version: number | null;
  versions: { number: number; label: string }[];
  choose: (version: number) => void;
  promote?: () => void;
}) {
  const groups = useDocumentActions(a, { folderId, version, onGone: () => router.back() });
  const shown = version ?? a.current?.number;
  return (
    <Stack.Toolbar placement="right">
      <Stack.Toolbar.Button
        icon="person.badge.plus"
        accessibilityLabel="Share"
        onPress={() =>
          openShare({ type: "artifact", id: a.id, name: a.title, folderId, url: a.url })
        }
      />
      <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="Document actions">
        {versions.length > 1 ? (
          <Stack.Toolbar.Menu inline>
            <Stack.Toolbar.Menu icon="clock.arrow.circlepath" title="Versions">
              {versions.map((v) => (
                <Stack.Toolbar.MenuAction
                  key={v.number}
                  isOn={v.number === shown}
                  subtitle={v.number === a.current?.number ? "Current" : undefined}
                  onPress={() => choose(v.number)}
                >
                  {`v${v.number} · ${v.label}`}
                </Stack.Toolbar.MenuAction>
              ))}
            </Stack.Toolbar.Menu>
            {promote ? (
              <Stack.Toolbar.MenuAction icon="arrow.uturn.backward.circle" onPress={promote}>
                Make this version current
              </Stack.Toolbar.MenuAction>
            ) : null}
          </Stack.Toolbar.Menu>
        ) : null}
        {toolbarMenuItems(groups.map((g) => g.filter((x) => x.id !== "share")))}
      </Stack.Toolbar.Menu>
    </Stack.Toolbar>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ flexGrow: 1, justifyContent: "center", alignItems: "center" }}
    >
      {children}
    </ScrollView>
  );
}

function Truncated() {
  const theme = useTheme();
  return (
    <View style={{ backgroundColor: theme.colors.card, paddingHorizontal: 16, paddingVertical: 8 }}>
      <Text size="body" color="mutedForeground">
        Only the beginning is shown here. Open it in Otter Drive for the rest.
      </Text>
    </View>
  );
}

const openLink = (href: string) => {
  if (/^https?:/i.test(href)) void WebBrowser.openBrowserAsync(href);
};

function Preview({
  a,
  preview,
  version,
  open,
}: {
  a: DriveArtifact;
  preview: DrivePreview;
  /** The version shown: an image is kept on disk by it, as its link changes each time it's asked for. */
  version: number | null;
  open: () => void;
}) {
  switch (preview.kind) {
    case "markdown":
      return (
        <View style={{ flex: 1 }}>
          {preview.truncated ? <Truncated /> : null}
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 12, paddingBottom: 40 }}
          >
            <Markdown markdown={preview.text} selectable onLink={openLink} />
          </ScrollView>
        </View>
      );
    case "text":
      return (
        <View style={{ flex: 1 }}>
          {preview.truncated ? <Truncated /> : null}
          <SourceText text={preview.text} wrap line={null} />
        </View>
      );
    case "table":
      return (
        <DelimitedTable
          text={preview.text}
          delimiter={preview.delimiter ?? ","}
          truncated={preview.truncated}
        />
      );
    case "workbook":
      return <Workbook sheets={preview.sheets} truncated={preview.truncated} />;
    case "image":
      return (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          maximumZoomScale={4}
          centerContent
          contentContainerStyle={{ flexGrow: 1 }}
        >
          <Image
            source={{ uri: preview.url, cacheKey: `otter-drive:image:${a.id}:${version}` }}
            contentFit="contain"
            accessibilityLabel={a.title}
            style={{ flex: 1, minHeight: 300 }}
          />
        </ScrollView>
      );
    case "video":
    case "frame":
      return <Opener a={a} video={preview.kind === "video"} open={open} />;
  }
}

/** A page, a site, a PDF or a video: its picture, opened in the app's browser, which draws them as Drive serves them. */
const OPEN: Partial<Record<Kind, string>> = {
  pages: "Open page",
  pdfs: "Open PDF",
  videos: "Play",
};

function Opener({ a, video, open }: { a: DriveArtifact; video: boolean; open: () => void }) {
  const theme = useTheme();
  const kind = kindOf(a);
  const pictured = a.thumbnailUrl !== null;
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: "center",
        alignItems: "center",
        padding: 24,
        gap: 18,
      }}
    >
      <Pressable
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel={video ? `Play ${a.title}` : `Open ${a.title}`}
        style={({ pressed }) => ({
          width: pictured ? 260 : 120,
          height: pictured ? 320 : 120,
          borderRadius: pictured ? 22 : 28,
          borderCurve: "continuous",
          overflow: "hidden",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: theme.colors.card,
          borderWidth: 1,
          borderColor: theme.colors.border,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        {pictured ? (
          <>
            <Thumbnail artifact={a} size={260} />
            <View
              style={{
                position: "absolute",
                width: 56,
                height: 56,
                borderRadius: 28,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: alpha(theme.colors.foreground, 0.72),
              }}
            >
              <Icon name={video ? "play.fill" : "arrow.up.forward"} size={22} color="canvas" />
            </View>
          </>
        ) : (
          <Icon name={KIND_ICONS[kind]} size={48} color="mutedForeground" />
        )}
      </Pressable>
      <Text size="sm" color="mutedForeground" style={{ textAlign: "center" }}>
        {[KINDS[kind].one, a.current?.entryPath].filter(Boolean).join(" · ")}
      </Text>
      <Button
        title={OPEN[kind] ?? "Open"}
        icon={video ? "play.fill" : "arrow.up.forward"}
        variant="primary"
        size="lg"
        style={{ alignSelf: "center" }}
        onPress={open}
      />
    </ScrollView>
  );
}

function Workbook({
  sheets,
  truncated,
}: {
  sheets: { name: string; rows: string[][] }[];
  truncated: boolean;
}) {
  const [open, setOpen] = useState(0);
  const sheet = sheets[open] ?? sheets[0];
  return (
    <View style={{ flex: 1 }}>
      {sheets.length > 1 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0 }}
          contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingVertical: 8 }}
        >
          {sheets.map((s, i) => (
            <Chip key={s.name} text={s.name} selected={i === open} onPress={() => setOpen(i)} />
          ))}
        </ScrollView>
      ) : null}
      <Table key={open} rows={sheet?.rows ?? []} truncated={truncated} />
    </View>
  );
}

function DelimitedTable({
  text,
  delimiter,
  truncated,
}: {
  text: string;
  delimiter: string;
  truncated: boolean;
}) {
  const rows = useMemo(() => parseDelimited(text, delimiter), [text, delimiter]);
  return <Table rows={rows} truncated={truncated} />;
}

const COLUMN = 150;
const NUMBER = 44;

/** A table as a sheet draws it: the first row as its header, held at the top; scrolls both ways. */
function Table({ rows, truncated }: { rows: string[][]; truncated: boolean }) {
  const theme = useTheme();
  const width = useMemo(() => rows.reduce((most, r) => Math.max(most, r.length), 0), [rows]);
  if (!rows.length)
    return (
      <Centered>
        <EmptyState title="This table is empty" />
      </Centered>
    );
  const line = alpha(theme.colors.border, 0.8);
  const row = (cells: string[], index: number, header: boolean) => (
    <View
      style={{
        flexDirection: "row",
        height: 36,
        alignItems: "center",
        borderBottomWidth: 1,
        borderColor: line,
        backgroundColor: header
          ? theme.colors.card
          : index % 2 === 0
            ? undefined
            : alpha(theme.colors.foreground, 0.025),
      }}
    >
      <Text
        size="xs"
        color="faintForeground"
        tabular
        style={{ width: NUMBER, textAlign: "right", paddingRight: 10 }}
      >
        {header ? "" : index}
      </Text>
      {Array.from({ length: width }, (_, j) => (
        <Text
          key={j}
          size="body"
          weight={header ? "semibold" : "regular"}
          numberOfLines={1}
          style={{
            width: COLUMN,
            paddingHorizontal: 10,
            borderLeftWidth: 1,
            borderColor: line,
            lineHeight: 36,
          }}
        >
          {cells[j] ?? ""}
        </Text>
      ))}
    </View>
  );
  return (
    <View style={{ flex: 1 }}>
      {truncated ? <Truncated /> : null}
      <ScrollView horizontal contentInsetAdjustmentBehavior="automatic">
        <View style={{ width: NUMBER + width * COLUMN }}>
          <FlashList
            data={rows}
            stickyHeaderIndices={[0]}
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={{ paddingBottom: 40 }}
            renderItem={({ item, index }) => row(item, index, index === 0)}
          />
        </View>
      </ScrollView>
    </View>
  );
}
