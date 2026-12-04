import { useNow } from "@otter/client/agents/chat-shelves";
import { dayText } from "@otter/client/agents/chat-time";
import { host } from "@otter/client/host";
import {
  driveApi,
  type DriveArtifact,
  type DrivePreview,
} from "@otter/extension-otter-drive/shared/api";
import {
  kindOf,
  listed,
  previewQuery,
  streamQuery,
} from "@otter/extension-otter-drive/shared/documents";
import { errorText } from "@otter/extension-otter-drive/shared/hooks";
import { parseDelimited } from "@otter/extension-otter-drive/shared/table";
import { WebView } from "@expo/dom-webview";
import { Button } from "@otter/ui-native/components/button";
import { Chip } from "@otter/ui-native/components/chip";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Markdown } from "@otter/ui-native/components/markdown";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { FlashList } from "@shopify/flash-list";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEvent } from "expo";
import { Image } from "expo-image";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useVideoPlayer, VideoView } from "expo-video";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SourceText } from "../chat/file-screen.tsx";
import { toolbarMenuItems, openShare, useDocumentActions } from "./actions.tsx";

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
  // A video plays in the system's player, from Drive's file: it needs no preview.
  const video = a !== undefined && kindOf(a) === "videos" && version === null;
  const shown = version ?? current;
  // Remembered when it loaded; past the cookie's life, stale and not used.
  const page = useQuery({
    queryKey: pageKey(id, shown),
    queryFn: () => null as Page | null,
    enabled: false,
    staleTime: OPENED_FOR,
    gcTime: OPENED_FOR,
  });
  const opened = page.isStale ? null : page.data;
  const preview = useQuery({
    ...previewQuery(id, folder, shown),
    enabled: a !== undefined && !video && !opened,
  });
  /** Where a page loaded from Drive's link: its own address, under this document's on that host. */
  const remember = (link: string) => (href: string, type: string) => {
    try {
      const at = new URL(href);
      if (at.origin === new URL(link).origin && at.pathname.startsWith(`/raw/a/${id}/`))
        qc.setQueryData<Page>(pageKey(id, shown), { href, type });
    } catch {
      // Not an address: nothing to remember.
    }
  };
  const forgetPage = () => qc.setQueryData<Page | null>(pageKey(id, shown), null);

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
      ) : a && video ? (
        <Player a={a} folderId={folder} version={current} />
      ) : a && opened ? (
        <Web
          key={`${shown}:page`}
          a={a}
          url={opened.href}
          fresh
          retry={forgetPage}
          loaded={(_, type) => {
            // The cookie it opened with is gone: Drive answers with something else.
            if (type !== opened.type) forgetPage();
          }}
        />
      ) : a && preview.data ? (
        <Preview
          a={a}
          folderId={folder}
          preview={preview.data}
          version={shown}
          remember={"url" in preview.data ? remember(preview.data.url) : () => {}}
          // Drive's links last minutes: one older than that is waited on while it's asked for again.
          fresh={!(preview.isStale && preview.isFetching)}
          retry={() => void qc.resetQueries({ queryKey: ["otter-drive", "preview", id] })}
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
  folderId,
  preview,
  version,
  fresh,
  retry,
  remember,
}: {
  a: DriveArtifact;
  folderId: string | undefined;
  preview: DrivePreview;
  version: number | null;
  fresh: boolean;
  retry: () => void;
  remember: (href: string, type: string) => void;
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
            source={{ uri: preview.url }}
            cachePolicy="none"
            contentFit="contain"
            accessibilityLabel={a.title}
            style={{ flex: 1, minHeight: 300 }}
          />
        </ScrollView>
      );
    case "video":
      return <Player a={a} folderId={folderId} version={version} />;
    case "frame":
      return (
        <Web key={version} a={a} url={preview.url} fresh={fresh} retry={retry} loaded={remember} />
      );
  }
}

/**
 * A video in the system's player, streamed from Drive a part at a time. Not cached: the player's
 * cache would keep the Drive session it's sent with on disk, past signing out.
 */
function Player({
  a,
  folderId,
  version,
}: {
  a: DriveArtifact;
  folderId: string | undefined;
  version: number | null;
}) {
  const qc = useQueryClient();
  const query = streamQuery(a.id, folderId, version);
  const source = useQuery(query);
  const retry = () => void qc.resetQueries({ queryKey: query.queryKey });
  if (source.isError) return <Unplayable description={errorText(source.error)} retry={retry} />;
  if (!source.data)
    return (
      <Centered>
        <Spinner />
      </Centered>
    );
  return <Video key={source.dataUpdatedAt} a={a} source={source.data} retry={retry} />;
}

function Video({
  a,
  source,
  retry,
}: {
  a: DriveArtifact;
  source: { url: string; headers: Record<string, string> };
  retry: () => void;
}) {
  const { bottom } = useSafeAreaInsets();
  const player = useVideoPlayer({ uri: source.url, headers: source.headers });
  const { status } = useEvent(player, "statusChange", { status: player.status });
  if (status === "error")
    return <Unplayable description="Check your connection and try again." retry={retry} />;
  return (
    <View style={{ flex: 1, paddingBottom: bottom, backgroundColor: "#000" }}>
      <VideoView
        player={player}
        nativeControls
        allowsPictureInPicture
        contentFit="contain"
        accessibilityLabel={a.title}
        style={{ flex: 1 }}
      />
    </View>
  );
}

function Unplayable({ description, retry }: { description: string; retry: () => void }) {
  return (
    <Centered>
      <EmptyState
        icon="doc.questionmark"
        title="Couldn't play this video"
        description={description}
        actions={<Button title="Retry" variant="secondary" onPress={retry} />}
      />
    </Centered>
  );
}

const READY = "otter-drive:ready";

const LOADED = `window === window.top && window.ReactNativeWebView.postMessage(["${READY}", location.href, document.contentType].join("\\n")); true;`;

type Page = { href: string; type: string };
const pageKey = (id: string, version: number | null) => ["otter-drive", "page", id, version];

/**
 * How long a page opened here opens again from its own address, with no link and nothing asked of
 * Drive: the cookie its first opening left on Drive's content host lasts four hours.
 */
const OPENED_FOR = 3.5 * 60 * 60_000;

/**
 * A page, a site or a PDF, drawn here as Drive serves it: on Drive's host, with nothing of the
 * app's within its reach but a message that it has loaded; or a PDF kept here. Drive's link lasts
 * minutes: the first fresh one stays, so asking for a new one later doesn't reload what's read.
 */
function Web({
  a,
  url,
  fresh,
  retry,
  loaded,
}: {
  a: DriveArtifact;
  url: string;
  fresh: boolean;
  retry: () => void;
  /** Where it loaded, and what. */
  loaded: (href: string, type: string) => void;
}) {
  const theme = useTheme();
  const [src, setSrc] = useState(fresh ? url : null);
  if (src === null && fresh) setSrc(url);
  const [ready, setReady] = useState(false);
  // A link that fails to load draws nothing to say so.
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    if (!src || ready) return;
    const timer = setTimeout(() => setStuck(true), 20_000);
    return () => clearTimeout(timer);
  }, [src, ready]);
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.canvas }}>
      {src ? (
        <WebView
          source={{ uri: src }}
          accessibilityLabel={a.title}
          injectedJavaScript={LOADED}
          onMessage={(event) => {
            const [said, href = "", type = ""] = event.nativeEvent.data.split("\n");
            if (said !== READY || ready) return;
            setReady(true);
            loaded(href, type);
          }}
          contentInsetAdjustmentBehavior="automatic"
          style={{ flex: 1, backgroundColor: "#fff" }}
        />
      ) : null}
      {ready ? null : (
        <View
          style={{
            ...StyleSheet.absoluteFill,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: theme.colors.canvas,
          }}
        >
          {stuck ? (
            <EmptyState
              icon="doc.questionmark"
              title="Couldn't open this document"
              description="Check your connection and try again."
              actions={<Button title="Retry" variant="secondary" onPress={retry} />}
            />
          ) : (
            <Spinner />
          )}
        </View>
      )}
    </View>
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
