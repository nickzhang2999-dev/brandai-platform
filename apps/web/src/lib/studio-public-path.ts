/**
 * Stable public names for Studio's exported scripts, styles and logos. Keep this
 * parser shared by middleware and the asset reader. A parsed path still has to
 * match a verified, non-HTML manifest entry before any file can be returned.
 */
export function studioPublicFile(pathname: string): string | null {
  const match = /^\/studio\/assets\/(js|css|svg)\/([a-z0-9][a-z0-9-]{0,95})$/.exec(pathname);
  return match ? "/" + match[2] + "." + match[1] : null;
}
