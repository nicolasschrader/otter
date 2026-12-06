import type {
  AccessEntry,
  Artifact,
  ArtifactVersion,
  DriveStorage,
  Folder,
  Person,
  ShareRole,
  Sharing,
  SharingResponse,
  StorageBackend,
  StorageLocation,
  driveMemberSchema,
} from "@otter/contracts/drive";
import { ipc, task } from "@otter/client/bridge";

export type { AccessEntry, DriveStorage, ShareRole, Sharing, StorageBackend, StorageLocation };

export type DriveRole = Folder["role"];
export type DriveFolder = Omit<Folder, "ownerUserId" | "shared"> & { shared: boolean };
export type DriveVersion = Omit<ArtifactVersion, "id" | "createdBy" | "contentHash"> & {
  createdBy: string | null;
};
export type DriveArtifact = Pick<
  Artifact,
  "id" | "folderId" | "slug" | "title" | "description" | "updatedAt" | "url" | "versionCount"
> & {
  role: DriveRole | null;
  shared: boolean;
  archived: boolean;
  thumbnailUrl: string | null;
  current: DriveVersion | null;
};
export type DrivePreview =
  | { kind: "markdown" | "table" | "text"; text: string; delimiter?: string; truncated: boolean }
  | { kind: "workbook"; sheets: { name: string; rows: string[][] }[]; truncated: boolean }
  /** A link on Drive's host, good until `expiresAt`; or, on the iPhone, a file kept there. */
  | { kind: "video"; url: string; expiresAt?: string }
  | { kind: "image"; url: string; expiresAt?: string }
  | { kind: "frame"; url: string; expiresAt?: string };

export type ShareTarget = { type: "folder" | "artifact"; id: string; folderId?: string };
export type DrivePerson = Person;
export type DriveMember = ReturnType<typeof driveMemberSchema.parse>;
export type ApiKey = { id: string; name: string | null; start: string | null; createdAt: string };
export type StorageChange =
  | { action: "connect"; input: Record<string, string | boolean> }
  | { action: "default"; backendId: string | null }
  | { action: "keys"; backendId: string; keys: Record<string, string> }
  | { action: "verify" | "disconnect"; backendId: string };

export const SHARED = "shared";

export const driveApi = {
  status: (): Promise<{ connected: boolean; hidden: string[] }> => ipc("otterDrive:status"),
  drives: (): Promise<DriveFolder[]> => task("otterDrive:drives", {}),
  folders: (): Promise<DriveFolder[]> => task("otterDrive:folders", {}),
  setDriveHidden: (id: string, hidden: boolean): Promise<void> =>
    task("otterDrive:setDriveHidden", { id, hidden }),
  saved: <T>(
    what: "folders" | "artifacts" | "shared",
    folderId?: string,
  ): Promise<{ at: number; data: T } | null> => ipc("otterDrive:saved", { what, folderId }),
  artifacts: (folderId: string, archived = false): Promise<DriveArtifact[]> =>
    task("otterDrive:artifacts", { folderId, archived }),
  shared: (): Promise<DriveArtifact[]> => task("otterDrive:shared", {}),
  search: (query: string): Promise<DriveArtifact[]> => task("otterDrive:search", { query }),
  artifact: (id: string, folderId?: string): Promise<DriveArtifact> =>
    task("otterDrive:artifact", { id, folderId }),
  versions: (id: string, folderId?: string): Promise<DriveVersion[]> =>
    task("otterDrive:versions", { id, folderId }),
  preview: (id: string, folderId?: string, version?: number): Promise<DrivePreview> =>
    task("otterDrive:preview", { id, folderId, version }),
  /** Where files are kept: the folder's newest small documents, kept ahead, in the background. */
  prefetch: (folderId: string): Promise<void> => ipc("otterDrive:prefetch", { folderId }),
  /** The iPhone's player: where it streams a video from, and the headers to send. */
  stream: (
    id: string,
    folderId?: string,
    version?: number,
  ): Promise<{ url: string; headers: Record<string, string> }> =>
    task("otterDrive:stream", { id, folderId, version }),
  rename: (id: string, folderId: string | undefined, title: string): Promise<DriveArtifact> =>
    task("otterDrive:rename", { id, folderId, title }),
  setArchived: (id: string, folderId: string | undefined, archived: boolean): Promise<void> =>
    task("otterDrive:setArchived", { id, folderId, archived }),
  thumbnail: (id: string, folderId?: string): Promise<string | null> =>
    task("otterDrive:thumbnail", { id, folderId }),
  download: (id: string, folderId: string | undefined, version?: number): Promise<boolean> =>
    task("otterDrive:download", { id, folderId, version }),
  uploadVersion: (id: string, folderId: string | undefined): Promise<DriveArtifact | null> =>
    task("otterDrive:uploadVersion", { id, folderId }),
  move: (id: string, folderId: string | undefined, destination: string): Promise<DriveArtifact> =>
    task("otterDrive:move", { id, folderId, destination }),
  deletePermanently: (id: string, folderId: string | undefined): Promise<void> =>
    task("otterDrive:deletePermanently", { id, folderId }),
  createFolder: (parentId: string, name: string): Promise<{ id: string }> =>
    task("otterDrive:createFolder", { folderId: parentId, name }),
  updateFolder: (id: string, change: { name?: string; parentId?: string }): Promise<void> =>
    task("otterDrive:updateFolder", { folderId: id, ...change }),
  deleteFolder: (id: string): Promise<void> => task("otterDrive:deleteFolder", { folderId: id }),
  sharing: (target: ShareTarget): Promise<Sharing> => task("otterDrive:sharing", target),
  sharePeople: (
    target: ShareTarget,
    input: { emails: string[]; role: ShareRole; notify: boolean; message?: string },
  ): Promise<SharingResponse> => task("otterDrive:sharePeople", { ...target, ...input }),
  setShareRole: (
    target: ShareTarget,
    entryId: string,
    role: ShareRole | null,
  ): Promise<{ data: Sharing } | null> =>
    task("otterDrive:setShareRole", { ...target, entryId, role }),
  setShareLink: (target: ShareTarget, role: ShareRole | null): Promise<{ data: Sharing }> =>
    task("otterDrive:setShareLink", { ...target, role }),
  people: (query: string): Promise<DrivePerson[]> => task("otterDrive:people", { query }),
  me: (): Promise<{ userId: string }> => task("otterDrive:me", {}),
  resolveLink: (href: string): Promise<{ location: string; item: string | null } | null> =>
    task("otterDrive:resolveLink", { href }),
  createDrive: (name: string): Promise<{ id: string }> => task("otterDrive:createDrive", { name }),
  renameDrive: (driveId: string, name: string): Promise<void> =>
    task("otterDrive:renameDrive", { driveId, name }),
  deleteDrive: (driveId: string): Promise<void> => task("otterDrive:deleteDrive", { driveId }),
  driveMembers: (driveId: string): Promise<DriveMember[]> =>
    task("otterDrive:driveMembers", { driveId }),
  transferDrive: (driveId: string, userId: string): Promise<void> =>
    task("otterDrive:transferDrive", { driveId, userId }),
  storage: (driveId: string): Promise<DriveStorage> => task("otterDrive:storage", { driveId }),
  changeStorage: (driveId: string, change: StorageChange): Promise<unknown> =>
    task("otterDrive:changeStorage", { driveId, ...change }),
  apiKeys: (): Promise<ApiKey[]> => task("otterDrive:apiKeys", {}),
  createApiKey: (name: string): Promise<{ key: string }> =>
    task("otterDrive:createApiKey", { name }),
  revokeApiKey: (keyId: string): Promise<void> => task("otterDrive:revokeApiKey", { keyId }),
  saveEdit: (
    id: string,
    folderId: string | undefined,
    edit: { text: string } | { sheets: { name: string; rows: string[][] }[] },
    source: { version: number; count: number },
  ): Promise<DriveArtifact> => task("otterDrive:saveEdit", { id, folderId, edit, source }),
  promoteVersion: (
    id: string,
    folderId: string | undefined,
    version: number,
  ): Promise<DriveArtifact> => task("otterDrive:promoteVersion", { id, folderId, version }),
  uploadPicked: (folderId: string): Promise<DriveArtifact[]> =>
    task("otterDrive:uploadPicked", { folderId }),
  uploadBytes: (
    folderId: string,
    file: { name: string; type: string; base64: string },
  ): Promise<DriveArtifact> => task("otterDrive:uploadBytes", { folderId, ...file }),
  publish: (input: {
    folderId: string;
    accountId: string;
    messageId: string;
    attachmentId?: string;
    title: string;
  }): Promise<DriveArtifact> => task("otterDrive:publish", input),
};

export const driveLabel = (folder: Pick<DriveFolder, "kind" | "name">) =>
  folder.kind === "personal" ? "My Drive" : folder.name;
