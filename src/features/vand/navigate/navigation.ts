import { joinPath } from "@/features/files/store";
import { ipc } from "@/lib/ipc";

const WINDOWS_DRIVE = /^[a-z]:\//i;
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i;
const UNSAFE_CHARACTER = /[:<>"|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;

function slashes(path: string) {
  return path.replace(/\\/g, "/");
}

function validSegment(segment: string) {
  return !!segment && !UNSAFE_CHARACTER.test(segment) && !/[. ]$/.test(segment) &&
    !DEVICE_NAME.test(segment.split(".")[0].trimEnd());
}

function absolutePath(path: string): string | null {
  const value = slashes(path);
  const prefix = WINDOWS_DRIVE.test(value) ? 3 : value.startsWith("//") ? 2 : value.startsWith("/") ? 1 : 0;
  if (!prefix) return null;
  const tail = value.slice(prefix).replace(/\/$/, "");
  const parts = tail ? tail.split("/") : [];
  if ((prefix === 2 && parts.length < 2) || !parts.every(validSegment)) return null;
  return value.slice(0, prefix) + tail;
}

function relativeTo(root: string, path: string): string | null {
  const prefix = root.endsWith("/") ? root : root + "/";
  if (path === root) return "";
  return path.startsWith(prefix) ? path.slice(prefix.length) : null;
}

function windowsPath(path: string) {
  return WINDOWS_DRIVE.test(path) || path.startsWith("//");
}

export type Location = { relative: string; line?: number };

export function searchHitLocation(workspace: string, path: string, line: number) {
  if (!Number.isSafeInteger(line) || line < 1) return;
  // The Windows walker returns canonical verbatim paths. Accept only drive
  // and UNC forms here, never device paths or verbatim paths in user input.
  const native = slashes(path)
    .replace(/^\/\/\?\/UNC\//i, "//")
    .replace(/^\/\/\?\/(?=[a-z]:\/)/i, "");
  if (!absolutePath(native) || native.endsWith("/")) return;
  const { location } = parseLocation(workspace, native + ":" + line);
  return location && { relative: location.relative, line };
}

export function parseLocation(workspace: string, input: string) {
  const root = absolutePath(workspace);
  if (!root) return { error: "noWorkspace" } as const;
  if (!input.trim()) return {};
  const value = slashes(input);
  if (/^[a-z]:/i.test(value) && !WINDOWS_DRIVE.test(value)) return { error: "invalidPath" } as const;
  const separator = value.indexOf(":", WINDOWS_DRIVE.test(value) ? 2 : 0);
  const path = separator < 0 ? value : value.slice(0, separator);
  if (path.endsWith("/")) return { error: "invalidPath" } as const;

  let relative = path.startsWith("./") ? path.slice(2) : path;
  if (path.startsWith("/") || WINDOWS_DRIVE.test(path)) {
    const absolute = absolutePath(path);
    if (!absolute) return { error: "invalidPath" } as const;
    const key = (candidate: string) => windowsPath(root) ? candidate.toLowerCase() : candidate;
    const suffix = relativeTo(key(root), key(absolute));
    if (!suffix) return { error: "outsideWorkspace" } as const;
    relative = absolute.split("/").slice(-suffix.split("/").length).join("/");
  }
  if (!relative.split("/").every(validSegment)) return { error: "invalidPath" } as const;
  let line: number | undefined;
  if (separator >= 0) {
    const rawLine = value.slice(separator + 1);
    line = Number(rawLine);
    if (!/^\d+$/.test(rawLine) || !Number.isSafeInteger(line) || line < 1) {
      return { error: "invalidLine" } as const;
    }
  }
  return { location: { relative, line } satisfies Location };
}

export async function resolveFile(workspace: string, location: Location) {
  const { relative } = location;
  const slash = relative.lastIndexOf("/");
  const parent = relative.slice(0, Math.max(0, slash));
  const requestedName = relative.slice(slash + 1);
  // grantScope only resolves a directory. For a file it returns the real
  // containing directory, including when the file is reached through a link.
  const [rootScope, fileScope] = await Promise.all([
    ipc.grantScope(workspace),
    ipc.grantScope(joinPath(workspace, relative)),
  ]);
  const root = absolutePath(rootScope);
  const directory = absolutePath(fileScope);
  const resolvedParent = root && directory ? relativeTo(root, directory) : null;
  if (!root || !directory || resolvedParent === null) return { error: "outsideWorkspace" } as const;
  const key = (value: string) => windowsPath(root) ? value.toLowerCase() : value;
  if (key(resolvedParent) !== key(parent)) return { error: "notFile" } as const;

  const entries = await ipc.listDir(directory);
  const exact = entries.find((entry) => entry.name === requestedName);
  const aliases = exact ? [] : entries.filter((entry) => key(entry.name) === key(requestedName));
  const entry = exact ?? (aliases.length === 1 ? aliases[0] : undefined);
  if (!entry || entry.isDir || !validSegment(entry.name)) return { error: "notFile" } as const;
  const actualRelative = resolvedParent ? joinPath(resolvedParent, entry.name) : entry.name;
  // Keep ordinary editor tab keys consistent with the file tree while using
  // the resolved root directly when the workspace itself goes through a link.
  const base = absolutePath(workspace) === root ? workspace : rootScope;
  return { root, relative: actualRelative, path: joinPath(base, actualRelative) } as const;
}

