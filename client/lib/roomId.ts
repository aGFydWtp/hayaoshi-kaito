/** パスから roomId を取り出す（/r/{roomId} または /r/{roomId}/admin）。当てはまらなければ null */
export function roomIdFromPath(pathname: string): string | null {
  const m = /^\/r\/([a-z2-7]{12})(?:\/admin)?\/?$/.exec(pathname);
  return m?.[1] ?? null;
}
