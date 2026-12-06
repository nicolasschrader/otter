import { openLink } from "@otter/otter-web/extension-kit";
import { toast } from "@otter/ui/components/toast";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderInputIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  LinkIcon,
  PencilIcon,
  SparklesIcon,
  Trash2Icon,
  UploadIcon,
  UserPlusIcon,
  UsersIcon,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useState, type ComponentType } from "react";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
} from "@otter/ui/components/context-menu";
import { Dialog } from "@otter/ui/components/dialog";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
} from "@otter/ui/components/dropdown-menu";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";

import { driveApi, driveLabel, type DriveArtifact, type DriveFolder } from "../shared/api";
import { agentPrompt, documentAccess, folderDestinations } from "../shared/documents";
import { errorText, useDriveStatus, useFolders, useRefresh } from "../shared/hooks";
import { share } from "./share";

type Icon = ComponentType<{ className?: string }>;
export type Action =
  | { id: string; label: string; Icon: Icon; run: () => void; destructive?: boolean }
  | { id: string; label: string; Icon: Icon; items: Action[] }
  | { id: string; separator: true };

const separator = (id: string): Action => ({ id, separator: true });

export function ActionItems({
  actions,
  menu,
}: {
  actions: Action[];
  menu: "context" | "dropdown";
}) {
  const Item = menu === "context" ? ContextMenuItem : DropdownMenuItem;
  const Separator = menu === "context" ? ContextMenuSeparator : DropdownMenuSeparator;
  const shown = actions.filter(
    (a, i) =>
      !("separator" in a) || (i > 0 && i < actions.length - 1 && !("separator" in actions[i + 1]!)),
  );
  return (
    <>
      {shown.map((a) => {
        if ("separator" in a) return <Separator key={a.id} />;
        if ("items" in a) {
          const children = <ActionItems actions={a.items} menu={menu} />;
          return menu === "context" ? (
            <ContextMenuSub key={a.id} label={a.label} icon={<a.Icon />}>
              {children}
            </ContextMenuSub>
          ) : (
            <DropdownMenuSub key={a.id} label={a.label}>
              {children}
            </DropdownMenuSub>
          );
        }
        return (
          <Item
            key={a.id}
            icon={<a.Icon />}
            variant={a.destructive ? "destructive" : undefined}
            onClick={() => a.run()}
          >
            {a.label}
          </Item>
        );
      })}
    </>
  );
}

export function useRun() {
  const refresh = useRefresh();
  return async (action: () => Promise<unknown>, done?: string) => {
    try {
      await action();
      await refresh();
      if (done) toast.success(done);
      return true;
    } catch (error) {
      toast.error(errorText(error));
      return false;
    }
  };
}

const copy = (text: string, done: string) =>
  void navigator.clipboard.writeText(text).then(
    () => toast.success(done),
    () => toast.error("Couldn't copy it."),
  );

function useFolderList() {
  const status = useDriveStatus();
  return useFolders(status.data?.connected === true).data ?? [];
}

export function useDocumentActions(
  a: DriveArtifact,
  options: {
    folderId: string | undefined;
    version?: number | null;
    onGone?: () => void;
  },
): Action[] {
  const run = useRun();
  const qc = useQueryClient();
  const list = useFolderList();
  const { folderId, version, onGone } = options;
  // Drive moves a document only for its owner, into folders they own.
  const { canEdit, owner, destinations } = documentAccess(a, list);
  return [
    {
      id: "share",
      label: "Share…",
      Icon: UserPlusIcon,
      run: () =>
        share({
          type: "artifact",
          id: a.id,
          name: a.title,
          url: a.url,
          ...(folderId ? { folderId } : {}),
        }),
    },
    {
      id: "open",
      label: "Open in Otter Drive",
      Icon: ExternalLinkIcon,
      run: () => openLink(a.url),
    },
    { id: "link", label: "Copy link", Icon: LinkIcon, run: () => copy(a.url, "Link copied") },
    {
      id: "prompt",
      label: "Copy prompt for an agent",
      Icon: SparklesIcon,
      run: () => copy(agentPrompt(a), "Prompt copied: paste it into your agent"),
    },
    {
      id: "download",
      label: "Download",
      Icon: DownloadIcon,
      run: () => {
        const id = toast.loading(`Downloading ${a.title}…`);
        void driveApi.download(a.id, folderId, version ?? undefined).then(
          (saved) => (saved ? toast.update(id, "success", "Downloaded") : toast.close(id)),
          (error: unknown) => toast.update(id, "error", errorText(error)),
        );
      },
    },
    separator("edit"),
    ...(canEdit && !a.archived
      ? [
          {
            id: "version",
            label: "Upload new version…",
            Icon: UploadIcon,
            run: () =>
              void run(async () => {
                const done = await driveApi.uploadVersion(a.id, folderId);
                if (!done) return;
                await qc.resetQueries({ queryKey: ["otter-drive", "preview", a.id] });
                toast.success(`Uploaded version ${done.current?.number ?? ""}`);
              }),
          },
        ]
      : []),
    ...(destinations.length
      ? [
          {
            id: "move",
            label: "Move to",
            Icon: FolderInputIcon,
            items: destinations.map(({ folder: f, path }) => ({
              id: f.id,
              label: path,
              Icon: FolderOpenIcon,
              run: () =>
                void run(() => driveApi.move(a.id, folderId, f.id), `Moved to ${path}`).then(
                  (ok) => ok && onGone?.(),
                ),
            })),
          },
        ]
      : []),
    separator("archive"),
    ...(canEdit
      ? [
          {
            id: "archive",
            label: a.archived ? "Restore" : "Archive",
            Icon: a.archived ? ArchiveRestoreIcon : ArchiveIcon,
            run: () =>
              void run(
                () => driveApi.setArchived(a.id, folderId, !a.archived),
                a.archived ? "Restored" : "Archived",
              ).then((ok) => ok && !a.archived && onGone?.()),
          },
        ]
      : []),
    ...(a.archived && owner
      ? [
          {
            id: "delete",
            label: "Delete permanently…",
            Icon: Trash2Icon,
            destructive: true,
            run: () => openDialog({ type: "deleteDocument", artifact: a, folderId, onGone }),
          },
        ]
      : []),
  ];
}

export function useFolderActions(
  folder: DriveFolder,
  options: { onOpen?: () => void } = {},
): Action[] {
  const writable = folder.role !== "viewer";
  const own = folder.role === "owner" && folder.kind === "folder";
  return [
    ...(options.onOpen
      ? [{ id: "open", label: "Open", Icon: FolderOpenIcon, run: options.onOpen }]
      : []),
    ...(writable
      ? [
          {
            id: "new",
            label: "New folder…",
            Icon: FolderPlusIcon,
            run: () => openDialog({ type: "newFolder", parent: folder }),
          },
        ]
      : []),
    // My Drive is yours alone: its folders and documents are shared instead.
    ...(folder.kind !== "personal"
      ? [
          {
            id: "share",
            label: folder.kind === "shared" ? "Manage members…" : "Share…",
            Icon: folder.kind === "shared" ? UsersIcon : UserPlusIcon,
            run: () =>
              share({
                type: "folder",
                id: folder.id,
                name: folder.name,
              }),
          },
        ]
      : []),
    separator("change"),
    ...(writable && folder.kind === "folder"
      ? [
          {
            id: "rename",
            label: "Rename…",
            Icon: PencilIcon,
            run: () => openDialog({ type: "renameFolder", folder }),
          },
        ]
      : []),
    ...(own
      ? [
          {
            id: "move",
            label: "Move to…",
            Icon: FolderInputIcon,
            run: () => openDialog({ type: "moveFolder", folder }),
          },
          separator("delete"),
          {
            id: "delete",
            label: "Delete…",
            Icon: Trash2Icon,
            destructive: true,
            run: () => openDialog({ type: "deleteFolder", folder }),
          },
        ]
      : []),
  ];
}

type Request =
  | { type: "newFolder"; parent: DriveFolder; onCreated?: (id: string) => void }
  | { type: "renameFolder"; folder: DriveFolder }
  | { type: "moveFolder"; folder: DriveFolder }
  | { type: "deleteFolder"; folder: DriveFolder }
  | {
      type: "deleteDocument";
      artifact: DriveArtifact;
      folderId: string | undefined;
      onGone?: () => void;
    };

const listeners = new Set<(request: Request) => void>();
export function openDialog(request: Request): void {
  for (const listener of listeners) listener(request);
}

export function DriveActionDialogs() {
  const [request, setRequest] = useState<Request | null>(null);
  useEffect(() => {
    listeners.add(setRequest);
    return () => void listeners.delete(setRequest);
  }, []);
  if (!request) return null;
  const close = () => setRequest(null);
  const Body = DIALOGS[request.type] as ComponentType<{ request: Request; close: () => void }>;
  return (
    <Fragment key={JSON.stringify([request.type, "folder" in request && request.folder.id])}>
      <Body request={request} close={close} />
    </Fragment>
  );
}

function usePending(close: () => void) {
  const run = useRun();
  const [pending, setPending] = useState(false);
  return {
    pending,
    submit: async (action: () => Promise<unknown>, done?: string) => {
      setPending(true);
      const ok = await run(action, done);
      setPending(false);
      if (ok) close();
      return ok;
    },
  };
}

function NameDialog({
  title,
  initial,
  confirm,
  close,
  save,
}: {
  title: string;
  initial: string;
  confirm: string;
  close: () => void;
  save: (name: string) => Promise<boolean>;
}) {
  const [name, setName] = useState(initial);
  const [pending, setPending] = useState(false);
  const ok = name.trim() !== "" && name.trim() !== initial.trim();
  const submit = async () => {
    if (!ok || pending) return;
    setPending(true);
    await save(name.trim());
    setPending(false);
  };
  return (
    <Dialog
      open
      title={title}
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={pending ? `${confirm}…` : confirm}
      confirmDisabled={!ok || pending}
      onConfirm={submit}
    >
      <Field label="Name" orientation="vertical">
        <Input
          autoFocus
          value={name}
          maxLength={80}
          disabled={pending}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
        />
      </Field>
    </Dialog>
  );
}

function NewFolderDialog({
  request,
  close,
}: {
  request: Extract<Request, { type: "newFolder" }>;
  close: () => void;
}) {
  const { submit } = usePending(close);
  return (
    <NameDialog
      title={`New folder in ${request.parent.parentId ? request.parent.name : driveLabel(request.parent)}`}
      initial=""
      confirm="Create"
      close={close}
      save={(name) =>
        submit(async () => {
          const made = await driveApi.createFolder(request.parent.id, name);
          request.onCreated?.(made.id);
        }, `Created “${name}”`)
      }
    />
  );
}

function RenameFolderDialog({
  request,
  close,
}: {
  request: Extract<Request, { type: "renameFolder" }>;
  close: () => void;
}) {
  const { submit } = usePending(close);
  return (
    <NameDialog
      title="Rename folder"
      initial={request.folder.name}
      confirm="Rename"
      close={close}
      save={(name) => submit(() => driveApi.updateFolder(request.folder.id, { name }))}
    />
  );
}

function MoveFolderDialog({
  request,
  close,
}: {
  request: Extract<Request, { type: "moveFolder" }>;
  close: () => void;
}) {
  const { pending, submit } = usePending(close);
  const list = useFolderList();
  const { folder } = request;
  const options = folderDestinations(list, folder);
  const [to, setTo] = useState<string | null>(null);
  const picked = options.find((o) => o.id === to);
  return (
    <Dialog
      open
      title={`Move “${folder.name}”`}
      description="Everything inside moves with it."
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={pending ? "Moving…" : "Move"}
      confirmDisabled={!picked || pending}
      onConfirm={() =>
        void submit(
          () => driveApi.updateFolder(folder.id, { parentId: picked!.id }),
          `Moved to ${picked!.path}`,
        )
      }
    >
      <Field label="Into" orientation="vertical">
        <Select
          value={to}
          items={options.map((o) => ({ value: o.id, label: o.path }))}
          onValueChange={setTo}
        >
          <SelectTrigger aria-label="Into">
            <SelectValue placeholder="Choose a folder" />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                {o.path}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </Dialog>
  );
}

function DeleteFolderDialog({
  request,
  close,
}: {
  request: Extract<Request, { type: "deleteFolder" }>;
  close: () => void;
}) {
  const { pending, submit } = usePending(close);
  return (
    <Dialog
      open
      title={`Delete “${request.folder.name}”?`}
      description="Only an empty folder can be deleted: move or archive what's in it first."
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={pending ? "Deleting…" : "Delete"}
      confirmVariant="destructive"
      confirmDisabled={pending}
      onConfirm={() =>
        void submit(() => driveApi.deleteFolder(request.folder.id), "Folder deleted")
      }
    />
  );
}

function DeleteDocumentDialog({
  request,
  close,
}: {
  request: Extract<Request, { type: "deleteDocument" }>;
  close: () => void;
}) {
  const { pending, submit } = usePending(close);
  const { artifact: a } = request;
  return (
    <Dialog
      open
      title={`Delete “${a.title}” permanently?`}
      description="Every version is deleted, and its links stop working. This can't be undone."
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={pending ? "Deleting…" : "Delete permanently"}
      confirmVariant="destructive"
      confirmDisabled={pending}
      onConfirm={() =>
        void submit(
          () => driveApi.deletePermanently(a.id, request.folderId),
          `Deleted “${a.title}”`,
        ).then((ok) => ok && request.onGone?.())
      }
    />
  );
}

const DIALOGS = {
  newFolder: NewFolderDialog,
  renameFolder: RenameFolderDialog,
  moveFolder: MoveFolderDialog,
  deleteFolder: DeleteFolderDialog,
  deleteDocument: DeleteDocumentDialog,
};
