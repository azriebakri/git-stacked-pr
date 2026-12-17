// Pure review-comment logic (no vscode import, so it can be unit tested).
import { ReviewComment } from './git';

/** Groups flat GitHub review comments into threads (root comment + replies), current ones only. */
export function threadsFor(comments: ReviewComment[], path: string, side: 'LEFT' | 'RIGHT') {
  const byId = new Map(comments.map(c => [c.id, c]));
  const rootOf = (c: ReviewComment): ReviewComment => {
    let cur = c;
    while (cur.in_reply_to_id && byId.has(cur.in_reply_to_id)) cur = byId.get(cur.in_reply_to_id)!;
    return cur;
  };
  const threads = new Map<number, ReviewComment[]>();
  for (const c of comments) {
    const root = rootOf(c);
    if (root.path !== path || root.side !== side || root.line == null) continue; // other file/side, or outdated
    const list = threads.get(root.id) ?? [];
    list.push(c);
    threads.set(root.id, list);
  }
  for (const list of threads.values()) list.sort((a, b) => a.created_at.localeCompare(b.created_at));
  return [...threads.entries()].map(([rootId, list]) => ({ root: byId.get(rootId)!, comments: list }));
}

export function explainPostError(e: any, branch: string): string {
  const msg: string = e?.message ?? String(e);
  if (/commit_id|is not part of the pull request|No commit found/i.test(msg)) {
    return `GitHub doesn't have ${branch}'s latest commit yet. Push the branch, then comment again.`;
  }
  if (/line must be part of the diff|pull_request_review_thread\.line|could not be resolved|Unprocessable/i.test(msg)) {
    return `GitHub's diff for this PR doesn't include that line. This usually means the PR's base on GitHub differs from its parent here (use ☁ to update it) or the branch isn't pushed.`;
  }
  return `Couldn't post the comment: ${msg.split('\n').find(l => l.trim()) ?? msg}`;
}
