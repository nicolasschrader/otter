import type { Skill } from "@otter/client/agents/api";
import {
  attachmentDetail,
  useChatAttachments,
  type DraftAttachment,
} from "@otter/client/agents/chat-attachments";
import type { Citation } from "@otter/client/agents/chat-cite";
import { detachMail, useChatMail, type AttachedMail } from "@otter/client/agents/chat-mail";
import { useFollowUpBehavior, type FollowUpBehavior } from "@otter/client/agents/chat-queue";
import {
  cancelQueuedEdit,
  sendMessage,
  setCitations,
  setDraft,
  stopRun,
  updateQueued,
  useChats,
} from "@otter/client/agents/chat-store";
import {
  composeOutgoing,
  composerControls,
  composerHasContent,
  runCompacting,
  skillCommand,
  slashQuery,
  slashSkills,
  submitLabel,
  submitMode,
  useSkills,
} from "@otter/client/agents/composer";
import { host } from "@otter/client/host";
import { ImagePaste } from "@otter/mobile/image-paste";
import { phoneTalkAudio } from "@otter/mobile/talk-audio";
import { Glass, GlassGroup } from "@otter/ui-native/components/glass";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { haptics } from "@otter/ui-native/haptics";
import { alpha, typeStyle, useTheme } from "@otter/ui-native/theme";
import { Button as MenuButton, Host, Menu, RNHostView } from "@expo/ui/swift-ui";
import { accessibilityLabel, disabled } from "@expo/ui/swift-ui/modifiers";
import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import { router, useLocalSearchParams } from "expo-router";
import {
  use,
  useEffect,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
  type RefObject,
} from "react";
import {
  AppState,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, { SlideInDown, SlideOutDown } from "react-native-reanimated";

import { AgentAvatar } from "../agents/agent-avatar.tsx";
import { measurePill, setAskMorphTarget, useAskMorph } from "../frame/ask-morph.tsx";
import {
  pastedImage,
  cameraAvailable,
  phoneFiles,
  pickDocuments,
  pickPhotos,
  takePhoto,
  type PhoneFile,
} from "./attachment-files.ts";
import { useChatAgent } from "./chat-agent.ts";
import { startVoice } from "./voice-mode.tsx";
import { ComposerPanelContext } from "./composer-panel.ts";

const NO_CITATIONS: Citation[] = [];
const LINE = 22;
const INPUT_PADDING_Y = 12;
const COMPOSER_GAP = 7;
const SIZE = 46;

/** Composer.swift: ＋ for what a message can carry (its panel takes the keyboard's place), the text in its pill with the agent beside it, and Send. */
export function Composer({
  chatId,
  input,
}: {
  chatId: string;
  input: RefObject<ComponentRef<typeof TextInput> | null>;
}) {
  const theme = useTheme();
  const { focusComposer } = useLocalSearchParams<{ focusComposer?: string }>();
  const morph = useAskMorph((s) => (s.morph?.chatId === chatId ? s.morph : null));
  const pill = useRef<ComponentRef<typeof View>>(null);
  const { fontScale } = useWindowDimensions();
  const agent = useChatAgent(chatId);
  const agentId = agent.id ?? "";
  const draft = useChats((s) => s.drafts[chatId] ?? "");
  const empty = draft === "";
  const citations = useChats((s) => s.citations[chatId]) ?? NO_CITATIONS;
  const running = useChats((s) => Boolean(s.runs[chatId]));
  const compacting = useChats((s) => runCompacting(s, chatId));
  const editing = useChats((s) => (s.editingQueued?.convoId === chatId ? s.editingQueued : null));
  const mail = useChatMail(chatId);
  const followUp = useFollowUpBehavior();
  const files = useChatAttachments(phoneFiles);
  const skills = useSkills(agentId, agent.usable).data ?? [];
  const [skill, setSkill] = useState<Skill | null>(null);
  const { open: panel, setHeight: setPanelHeight, setOpen: setPanel } = use(ComposerPanelContext);
  const [canPaste, setCanPaste] = useState(false);
  // Pastes and picks on their way in: Send reads this ref synchronously.
  const arriving = useRef(0);
  const mounted = useRef(true);
  const panelFocus = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [focusOnOpen] = useState(focusComposer !== "manual" && agent.blank && agent.convo?.loaded);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A queued message left in the composer would stay held: give it back on leaving the chat.
  useEffect(() => () => cancelQueuedEdit(chatId), [chatId]);
  useEffect(() => {
    if (panel) return () => clearTimeout(panelFocus.current);
  }, [panel]);
  // Whether the clipboard holds an image, never what: that would ask to paste.
  useEffect(() => {
    if (!panel) return;
    const check = () => void Clipboard.hasImageAsync().then(setCanPaste, () => setCanPaste(false));
    check();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") check();
    });
    return () => subscription.remove();
  }, [panel]);

  const controls = composerControls(agent.provider, agent.traits);
  const choosesModel =
    agent.blank ||
    (!agent.traits?.subAgents &&
      (controls.pickModels || controls.traitOptions.length > 0 || controls.runtimeMode !== null));
  const hasContent =
    composerHasContent({ draft, skill, files: files.count, citations: citations.length }) ||
    mail !== null;
  const steers = Boolean(agent.traits) && files.count === 0 && !compacting;
  const mode = submitMode({ running, compacting: !steers, followUp, alternate: false });
  const matching = skill ? [] : slashSkills(skills, slashQuery(draft));
  const carries = Boolean(skill || files.count > 0 || citations.length > 0 || mail || editing);
  const canTalk = phoneTalkAudio && agent.usable && agent.convo?.loaded && agent.provider?.talk;

  const type = (value: string) => {
    const command = skill ? null : skillCommand(value, skills);
    if (command) setSkill(command.skill);
    setDraft(chatId, command ? command.rest : value);
  };

  const send = (behavior: FollowUpBehavior) => {
    if (!hasContent) return;
    haptics.tap();
    if (editing) {
      const text = draft.trim();
      if (!text) return;
      updateQueued(editing.id, text);
      cancelQueuedEdit();
      return;
    }
    // A chat's turns load first: sending before would start it over.
    if (!agent.usable || !agent.convo?.loaded) return;
    const taken = arriving.current > 0 ? null : files.take();
    if (!taken) {
      host().notice({ tone: "info", title: "Attachments are still being added" });
      return;
    }
    const { staged, sent } = taken;
    const msg = composeOutgoing({
      convoId: chatId,
      agentId,
      draft,
      skill,
      citations,
      staged,
      sent,
      attached: mail,
      mailReader: agent.traits?.mailReader,
    });
    setDraft(chatId, "");
    setSkill(null);
    setCitations(chatId, () => []);
    detachMail(chatId);
    setPanel(false);
    Keyboard.dismiss();
    sendMessage(msg, behavior);
  };

  const attach = (pick: () => Promise<PhoneFile[]>) => async () => {
    arriving.current += 1;
    try {
      const picked = await pick();
      // The composer left while they came: nothing holds them.
      if (!mounted.current) {
        for (const file of picked) phoneFiles.discard?.(file);
        return;
      }
      await files.add(picked);
    } catch (error) {
      if (mounted.current)
        host().notice({
          tone: "error",
          title: error instanceof Error ? error.message : String(error),
        });
    } finally {
      arriving.current = Math.max(0, arriving.current - 1);
    }
  };

  const togglePanel = () => {
    haptics.tap();
    // The keyboard comes up over the panel; the panel leaves once it's there.
    if (panel) return input.current?.focus();
    setPanel(true);
  };

  const showModels = () => {
    setPanel(false);
    Keyboard.dismiss();
    router.push({ pathname: "/agents/[id]/model", params: { id: chatId } });
  };

  return (
    <View style={{ paddingHorizontal: 10, paddingTop: 6, paddingBottom: 6, gap: COMPOSER_GAP }}>
      {matching.length > 0 ? (
        <SkillMenu
          skills={matching}
          onPick={(picked) => {
            setSkill(picked);
            setDraft(chatId, "");
          }}
        />
      ) : null}
      {carries ? (
        <Animated.View entering={SlideInDown.duration(180)} exiting={SlideOutDown.duration(160)}>
          <Glass shape={{ radius: 20 }} style={{ padding: 10, gap: 8 }}>
            {editing ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Icon name="pencil" size={13} color="mutedForeground" />
                <Text size="body" weight="medium" color="mutedForeground" style={{ flex: 1 }}>
                  Editing a queued message
                </Text>
                <Pressable
                  accessibilityRole="button"
                  hitSlop={10}
                  onPress={() => cancelQueuedEdit()}
                >
                  <Text size="body" weight="semibold">
                    Cancel
                  </Text>
                </Pressable>
              </View>
            ) : null}
            {citations.map((quote) => (
              <View key={quote.id} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <QuotedReply text={quote.text} from={quote.source ?? agent.label} />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Remove reply"
                  onPress={() =>
                    setCitations(chatId, (list) => list.filter((c) => c.id !== quote.id))
                  }
                  style={{
                    width: 32,
                    height: 32,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Icon name="xmark" size={15} weight="medium" color="mutedForeground" />
                </Pressable>
              </View>
            ))}
            {files.count > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 9 }}
              >
                {files.items.map((item) => (
                  <AttachmentTile
                    key={item.key}
                    item={item}
                    onRemove={() => files.remove(item.key)}
                  />
                ))}
              </ScrollView>
            ) : null}
            {mail || skill ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 6 }}
              >
                {mail ? (
                  <Chip
                    icon={mailIcon(mail)}
                    text={mail.name}
                    onRemove={() => detachMail(chatId)}
                  />
                ) : null}
                {skill ? (
                  <Chip
                    icon="wrench.and.screwdriver"
                    text={`/${skill.name}`}
                    mono
                    onRemove={() => setSkill(null)}
                  />
                ) : null}
              </ScrollView>
            ) : null}
          </Glass>
        </Animated.View>
      ) : null}
      <GlassGroup spacing={8} style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
        {morph ? (
          <View style={{ width: SIZE, height: SIZE }} />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={panel ? "Show keyboard" : "Attach and more"}
            onPress={togglePanel}
          >
            <Glass
              shape="circle"
              interactive
              style={{ width: SIZE, height: SIZE, alignItems: "center", justifyContent: "center" }}
            >
              <Icon name={panel ? "keyboard" : "plus"} size={panel ? 17 : 20} />
            </Glass>
          </Pressable>
        )}
        <Glass
          shape={{ radius: 23 }}
          interactive
          style={{
            flex: 1,
            minHeight: SIZE,
            flexDirection: "row",
            alignItems: empty ? "center" : "flex-end",
            opacity: morph ? 0 : 1,
          }}
        >
          {morph ? (
            <View
              ref={pill}
              collapsable={false}
              pointerEvents="none"
              style={StyleSheet.absoluteFill}
              onLayout={() => {
                if (!pill.current) return;
                measurePill(pill.current, (bounds) => {
                  if (!bounds) return;
                  const accepted = setAskMorphTarget(morph, {
                    bounds,
                    model: choosesModel
                      ? { agent: agent.id ?? null, gatewayAgent: agent.gatewayAgent }
                      : null,
                  });
                  if (accepted)
                    requestAnimationFrame(() => {
                      if (useAskMorph.getState().morph === morph) input.current?.focus();
                    });
                });
              }}
            />
          ) : null}
          <ImagePaste
            style={{ flex: 1, flexDirection: "row" }}
            onPasteStart={() => {
              arriving.current += 1;
            }}
            onPasteEnd={() => {
              arriving.current = Math.max(0, arriving.current - 1);
            }}
            onPasteImage={(event) => void files.add([event.nativeEvent])}
            onPasteFailed={(event) =>
              host().notice({ tone: "error", title: event.nativeEvent.message })
            }
          >
            <TextInput
              ref={input}
              autoFocus={focusOnOpen}
              value={draft}
              onChangeText={type}
              onFocus={() => {
                // No keyboard comes (a hardware one): the panel goes anyway.
                if (panel)
                  panelFocus.current = setTimeout(() => {
                    if (input.current?.isFocused() && !Keyboard.isVisible()) setPanel(false);
                  }, 600);
              }}
              onBlur={() => clearTimeout(panelFocus.current)}
              onKeyPress={(e) => {
                if (e.nativeEvent.key === "Backspace" && draft === "" && skill) setSkill(null);
              }}
              placeholder="Message"
              placeholderTextColor={theme.colors.mutedForeground}
              accessibilityLabel="Message"
              multiline
              selectionColor={theme.colors.ring}
              style={[
                typeStyle(theme, "base"),
                {
                  flex: 1,
                  color: theme.colors.foreground,
                  lineHeight: LINE,
                  // The native multiline measurement can outlive a cleared draft.
                  height: empty ? Math.ceil(LINE * fontScale) + INPUT_PADDING_Y * 2 : undefined,
                  maxHeight: LINE * 6 + INPUT_PADDING_Y * 2,
                  paddingLeft: 16,
                  paddingVertical: INPUT_PADDING_Y,
                },
              ]}
            />
          </ImagePaste>
          {choosesModel ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={agent.blank ? "Agent and model" : "Model"}
              onPress={showModels}
              style={{
                minHeight: SIZE,
                paddingLeft: 6,
                paddingRight: 12,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
              }}
            >
              <AgentAvatar agent={agent.id} gatewayAgent={agent.gatewayAgent} size={18} />
              <Icon
                name="chevron.up.chevron.down"
                size={9}
                weight="semibold"
                color="mutedForeground"
              />
            </Pressable>
          ) : (
            <View style={{ width: 12, height: SIZE }} />
          )}
        </Glass>
        {morph ? (
          <View style={{ width: SIZE, height: SIZE }} />
        ) : running && !hasContent && !editing ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Stop agent"
            onPress={() => stopRun(chatId)}
          >
            <Circle icon="stop.fill" iconSize={14} fill={theme.colors.errorSurface} color="error" />
          </Pressable>
        ) : canTalk && !running && !hasContent && !editing ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Talk with ${agent.label}`}
            onPress={() => {
              haptics.tap();
              setPanel(false);
              Keyboard.dismiss();
              if (agent.id) startVoice(chatId, agent.id, agent.convo?.sessionId ?? null);
            }}
          >
            <Circle icon="waveform" fill={theme.colors.primary} />
          </Pressable>
        ) : (
          <SendButton
            icon={
              editing
                ? "checkmark"
                : running
                  ? mode === "steer"
                    ? "arrow.turn.left.up"
                    : "list.number"
                  : "arrow.up"
            }
            label={submitLabel(mode, Boolean(editing))}
            enabled={hasContent}
            menu={running && !editing && steers}
            onSend={send}
            followUp={followUp}
          />
        )}
      </GlassGroup>
      {panel ? (
        <Animated.View
          entering={SlideInDown.duration(180)}
          onLayout={(event) => setPanelHeight(event.nativeEvent.layout.height + COMPOSER_GAP)}
        >
          <Glass
            shape={{ radius: 32 }}
            style={{ position: "absolute", top: 1, left: 6, right: 6, bottom: 0 }}
          />
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              paddingHorizontal: 18,
              paddingVertical: 14,
              rowGap: 14,
            }}
          >
            {agent.usable ? (
              <>
                <Tile
                  title="Photos"
                  icon="photo.on.rectangle.angled"
                  tint={theme.colors.primary}
                  onPress={attach(() => pickPhotos(10 - files.count))}
                />
                {cameraAvailable ? (
                  <Tile
                    title="Camera"
                    icon="camera.fill"
                    tint={theme.colors.foreground}
                    onPress={attach(takePhoto)}
                  />
                ) : null}
                <Tile
                  title="Document"
                  icon="doc.fill"
                  tint={theme.colors.infoForeground}
                  onPress={attach(pickDocuments)}
                />
                {canPaste ? (
                  <Tile
                    title="Paste"
                    icon="doc.on.clipboard.fill"
                    tint={theme.colors.questionForeground}
                    onPress={attach(pastedImage)}
                  />
                ) : null}
              </>
            ) : null}
            {skills.length > 0 && draft === "" ? (
              <Tile
                title="Skills"
                icon="wand.and.sparkles"
                tint={theme.colors.warning}
                onPress={() => {
                  setDraft(chatId, "/");
                  input.current?.focus();
                }}
              />
            ) : null}
            {choosesModel ? (
              <Tile
                title={agent.blank ? "Agent" : "Model"}
                icon={agent.blank ? "person.crop.circle.fill" : "cpu"}
                tint={theme.colors.primary}
                onPress={showModels}
              />
            ) : null}
          </View>
        </Animated.View>
      ) : null}
    </View>
  );
}

const mailIcon = (mail: AttachedMail): IconName =>
  mail.kind === "quote" ? "text.quote" : mail.kind === "draft" ? "square.and.pencil" : "envelope";

function Circle({
  icon,
  iconSize = 18,
  fill,
  color = "primaryForeground",
  dim = false,
}: {
  icon: IconName;
  iconSize?: number;
  fill: string;
  color?: "primaryForeground" | "error";
  dim?: boolean;
}) {
  return (
    <Glass
      shape="circle"
      interactive={!dim}
      tint={dim ? undefined : fill}
      style={{
        width: SIZE,
        height: SIZE,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <View style={{ opacity: dim ? 0.35 : 1 }}>
        <Icon
          name={icon}
          size={iconSize}
          weight="semibold"
          color={dim ? "mutedForeground" : color}
        />
      </View>
    </Glass>
  );
}

/** Send; while the agent works, a hold offers queueing or steering this one message (the system's menu, from where the button is). */
function SendButton({
  icon,
  label,
  enabled,
  menu,
  followUp,
  onSend,
}: {
  icon: IconName;
  label: string;
  enabled: boolean;
  menu: boolean;
  followUp: FollowUpBehavior;
  onSend: (behavior: FollowUpBehavior) => void;
}) {
  const theme = useTheme();
  const circle = <Circle icon={icon} fill={theme.colors.primary} dim={!enabled} />;
  if (!menu)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: !enabled }}
        disabled={!enabled}
        onPress={() => onSend(followUp)}
      >
        {circle}
      </Pressable>
    );
  return (
    <Host matchContents style={{ width: SIZE, height: SIZE }}>
      <Menu
        label={
          <RNHostView matchContents>
            <View>{circle}</View>
          </RNHostView>
        }
        onPrimaryAction={() => onSend(followUp)}
        modifiers={[accessibilityLabel(label), disabled(!enabled)]}
      >
        <MenuButton label="Queue" systemImage="list.number" onPress={() => onSend("queue")} />
        <MenuButton
          label="Steer now"
          systemImage="arrow.turn.left.up"
          onPress={() => onSend("steer")}
        />
      </Menu>
    </Host>
  );
}

function Tile({
  title,
  icon,
  tint,
  onPress,
}: {
  title: string;
  icon: IconName;
  tint: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      style={{ width: "25%", alignItems: "center", gap: 7 }}
    >
      <View
        style={{
          width: 60,
          height: 60,
          borderRadius: 30,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: alpha(theme.colors.primary, theme.scheme === "dark" ? 0.38 : 0.16),
          borderWidth: 0.5,
          borderColor: alpha(theme.colors.border, 0.7),
        }}
      >
        <Icon name={icon} size={24} tint={tint} />
      </View>
      <Text size="body">{title}</Text>
    </Pressable>
  );
}

/** A message quoted in what you send: the accent's bar, who said it, and the start of it (Transcript.swift's `QuotedReply`). */
function QuotedReply({ text, from }: { text: string; from: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flex: 1,
        borderRadius: 8,
        overflow: "hidden",
        backgroundColor: alpha(theme.colors.foreground, 0.06),
        borderLeftWidth: 4,
        borderLeftColor: theme.colors.primary,
        paddingLeft: 10,
        paddingRight: 8,
        paddingVertical: 6,
        gap: 2,
      }}
    >
      <Text size="body" weight="semibold" color="primary">
        {from}
      </Text>
      <Text size="sm" color="mutedForeground" numberOfLines={2}>
        {text.replaceAll("\n", " ")}
      </Text>
    </View>
  );
}

function Chip({
  icon,
  text,
  mono = false,
  onRemove,
}: {
  icon: IconName;
  text: string;
  mono?: boolean;
  onRemove: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        height: 30,
        maxWidth: 240,
        paddingLeft: 10,
        paddingRight: 4,
        gap: 6,
        flexDirection: "row",
        alignItems: "center",
        borderRadius: theme.radius.pill,
        backgroundColor: alpha(theme.colors.foreground, 0.07),
      }}
    >
      <Icon name={icon} size={12} color="mutedForeground" />
      <Text
        size="body"
        weight={mono ? "medium" : "regular"}
        numberOfLines={1}
        style={[{ flexShrink: 1 }, mono && { fontFamily: theme.fonts.mono }]}
      >
        {text.replaceAll("\n", " ")}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Remove"
        onPress={onRemove}
        hitSlop={8}
        style={{ width: 20, height: 24, alignItems: "center", justifyContent: "center" }}
      >
        <Icon name="xmark" size={9} weight="bold" color="mutedForeground" />
      </Pressable>
    </View>
  );
}

function AttachmentTile({ item, onRemove }: { item: DraftAttachment; onRemove: () => void }) {
  const theme = useTheme();
  const black = theme.scheme === "dark" ? theme.colors.canvas : theme.colors.foreground;
  const white = theme.scheme === "dark" ? theme.colors.foreground : theme.colors.canvas;
  let body: ReactNode;
  if (item.previewUrl) {
    body = <Image source={{ uri: item.previewUrl }} contentFit="cover" style={{ flex: 1 }} />;
  } else {
    body = (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          gap: 4,
          backgroundColor: alpha(theme.colors.foreground, 0.07),
        }}
      >
        <Icon name="doc" size={20} color="mutedForeground" />
        <Text size="2xs" numberOfLines={1} style={{ paddingHorizontal: 6 }}>
          {item.name}
        </Text>
      </View>
    );
  }
  return (
    <View
      accessible
      accessibilityLabel={`${item.name}, ${attachmentDetail(item)}`}
      style={{
        width: 72,
        height: 72,
        borderRadius: 16,
        overflow: "hidden",
        borderCurve: "continuous",
      }}
    >
      {body}
      {item.staged ? null : (
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: alpha(black, 0.25),
          }}
        >
          <Spinner />
        </View>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove ${item.name}`}
        onPress={onRemove}
        style={{
          position: "absolute",
          top: 4,
          right: 4,
          width: 22,
          height: 22,
          borderRadius: 11,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: alpha(black, 0.55),
        }}
      >
        <Icon name="xmark" size={9} weight="bold" tint={white} />
      </Pressable>
    </View>
  );
}

function SkillMenu({ skills, onPick }: { skills: Skill[]; onPick: (skill: Skill) => void }) {
  return (
    <Glass shape={{ radius: 16 }}>
      <Text
        size="2xs"
        weight="bold"
        color="mutedForeground"
        style={{ letterSpacing: 0.8, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4 }}
      >
        SKILLS
      </Text>
      <ScrollView style={{ maxHeight: 180 }} keyboardShouldPersistTaps="always">
        {skills.map((s) => (
          <Pressable
            key={s.name}
            accessibilityRole="button"
            onPress={() => onPick(s)}
            style={{ paddingHorizontal: 14, paddingVertical: 9, gap: 1 }}
          >
            <Text size="base" weight="medium">
              /{s.name}
            </Text>
            {s.description ? (
              <Text size="body" color="mutedForeground" numberOfLines={1}>
                {s.description}
              </Text>
            ) : null}
          </Pressable>
        ))}
      </ScrollView>
    </Glass>
  );
}
