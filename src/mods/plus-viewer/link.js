import { dirName, baseName, openViewerTabOrPane, toSlash } from "./shared/utils.js";

export async function handleLink(click) {
  if (!click?.link || click.link.kind !== "file") return "pass";
  const path = click.link.path;
  if (!path) return "pass";
  const cwd = click.source?.cwd;
  const normPath = toSlash(path);
  const normCwd = cwd ? toSlash(cwd).replace(/\/+$/, "") : null;
  let root = dirName(normPath);
  let file = baseName(normPath);
  if (normCwd && normPath.toLowerCase().startsWith(normCwd.toLowerCase() + "/")) {
    root = normCwd;
    file = normPath.slice(normCwd.length + 1);
  }
  openViewerTabOrPane({
    root,
    file,
    on: click.source?.machine ?? null,
    line: click.link.line ?? null,
  });
  return "handled";
}
