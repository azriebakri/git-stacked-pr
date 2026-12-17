import * as vscode from 'vscode';
import { Repo, ReviewComment } from './git';
import { Hunks } from './diff';
import { explainPostError, threadsFor } from './reviewModel';

/** What a diff side is, so a comment made on it can be posted to the right place on GitHub. */
interface SideContext {
  branch: string;
  pr: number;
  path: string;        // path on GitHub for this side (old path on the left of a rename)
  side: 'LEFT' | 'RIGHT';
  commitId: string;    // PR head commit
  ranges: [number, number][]; // 1-based lines that GitHub accepts comments on
}

const CONTROLLER_ID = 'stackedprs-review';

export class ReviewComments implements vscode.Disposable {
  private readonly controller: vscode.CommentController;
  private readonly sides = new Map<string, SideContext>();
  /** Threads currently shown per document, so reopening a diff doesn't duplicate them. */
  private readonly shown = new Map<string, vscode.CommentThread[]>();
  private readonly rootId = new WeakMap<vscode.CommentThread, number>();
  private readonly url = new WeakMap<vscode.CommentThread, string>();
  private cache = new Map<number, Promise<ReviewComment[]>>();

  constructor(
    private readonly repo: () => Repo | undefined,
    private readonly log: (msg: string) => void,
  ) {
    this.controller = vscode.comments.createCommentController(CONTROLLER_ID, 'PR review comments');
    this.controller.options = {
      prompt: 'Comment on GitHub…',
      placeHolder: 'Leave a review comment (Markdown). Posted to the PR on GitHub.',
    };
    this.controller.commentingRangeProvider = {
      provideCommentingRanges: doc => {
        const ctx = this.sides.get(doc.uri.toString());
        if (!ctx) return [];
        const last = Math.max(0, doc.lineCount - 1);
        return ctx.ranges.map(([s, e]) => new vscode.Range(Math.min(s - 1, last), 0, Math.min(e - 1, last), 0));
      },
    };
  }

  dispose() {
    this.controller.dispose();
  }

  /** Forget cached comments (called on refresh). */
  clearCache() {
    this.cache.clear();
  }

  private comments(pr: number): Promise<ReviewComment[]> {
    let p = this.cache.get(pr);
    if (!p) {
      const repo = this.repo();
      if (!repo) return Promise.resolve([]);
      p = repo.prReviewComments(pr);
      p.catch(() => this.cache.delete(pr));
      this.cache.set(pr, p);
    }
    return p;
  }

  /** Comment counts per path (current threads' comments) for a PR, for the Files list. */
  async counts(pr: number): Promise<Map<string, number>> {
    const res = new Map<string, number>();
    try {
      const all = await this.comments(pr);
      const byId = new Map(all.map(c => [c.id, c]));
      for (const c of all) {
        let root = c;
        while (root.in_reply_to_id && byId.has(root.in_reply_to_id)) root = byId.get(root.in_reply_to_id)!;
        if (root.line == null) continue;
        res.set(root.path, (res.get(root.path) ?? 0) + 1);
      }
    } catch {
      /* no gh / no access: no counts */
    }
    return res;
  }

  /** Make both sides of a diff commentable and show the existing threads on them. */
  async attach(left: vscode.Uri, right: vscode.Uri, ctx: {
    branch: string; pr: number; commitId: string; path: string; oldPath?: string; hunks: Hunks;
    leftExists: boolean; rightExists: boolean;
  }) {
    const sides: [vscode.Uri, SideContext, boolean][] = [
      [left, { branch: ctx.branch, pr: ctx.pr, path: ctx.oldPath ?? ctx.path, side: 'LEFT', commitId: ctx.commitId, ranges: ctx.hunks.left }, ctx.leftExists],
      [right, { branch: ctx.branch, pr: ctx.pr, path: ctx.path, side: 'RIGHT', commitId: ctx.commitId, ranges: ctx.hunks.right }, ctx.rightExists],
    ];
    let all: ReviewComment[] = [];
    try {
      all = await this.comments(ctx.pr);
    } catch (e: any) {
      this.log(`[review] couldn't load comments for #${ctx.pr}: ${e?.message ?? e}`);
    }
    for (const [uri, side, exists] of sides) {
      const key = uri.toString();
      if (exists) this.sides.set(key, side);
      for (const t of this.shown.get(key) ?? []) t.dispose();
      const threads: vscode.CommentThread[] = [];
      for (const { root, comments } of threadsFor(all, side.path, side.side)) {
        const start = (root.start_line ?? root.line!) - 1;
        const t = this.controller.createCommentThread(uri, new vscode.Range(start, 0, root.line! - 1, 0), comments.map(toComment));
        t.label = `@${root.user.login}`;
        t.canReply = true;
        t.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
        t.contextValue = 'github';
        this.rootId.set(t, root.id);
        this.url.set(t, root.html_url);
        threads.push(t);
      }
      this.shown.set(key, threads);
    }
  }

  /** New thread: post a review comment on the selected line(s). */
  async post(reply: vscode.CommentReply) {
    const { thread, text } = reply;
    const ctx = this.sides.get(thread.uri.toString());
    const repo = this.repo();
    if (!ctx || !repo || !text.trim()) return;
    const line = (thread.range?.end.line ?? 0) + 1;
    const startLine = (thread.range?.start.line ?? 0) + 1;
    thread.canReply = false; // avoid double submits while posting
    try {
      const c = await repo.postReviewComment(ctx.pr, { body: text, commitId: ctx.commitId, path: ctx.path, line, side: ctx.side, startLine });
      this.cache.delete(ctx.pr);
      thread.comments = [toComment(c)];
      thread.label = `@${c.user.login}`;
      thread.contextValue = 'github';
      this.rootId.set(thread, c.id);
      this.url.set(thread, c.html_url);
      const key = thread.uri.toString();
      this.shown.set(key, [...(this.shown.get(key) ?? []), thread]);
    } catch (e: any) {
      throw new Error(explainPostError(e, ctx.branch));
    } finally {
      thread.canReply = true;
    }
  }

  /** Existing thread: reply to it on GitHub. */
  async reply(reply: vscode.CommentReply) {
    const { thread, text } = reply;
    const ctx = this.sides.get(thread.uri.toString());
    const root = this.rootId.get(thread);
    const repo = this.repo();
    if (!root || !repo || !text.trim()) return this.post(reply);
    const pr = ctx?.pr;
    if (!pr) return;
    const c = await repo.replyReviewComment(pr, root, text);
    this.cache.delete(pr);
    thread.comments = [...thread.comments, toComment(c)];
  }

  urlOf(thread: vscode.CommentThread) {
    return this.url.get(thread);
  }
}

function toComment(c: ReviewComment): vscode.Comment {
  const body = new vscode.MarkdownString(c.body);
  body.supportHtml = false;
  return {
    body,
    mode: vscode.CommentMode.Preview,
    author: { name: c.user.login, iconPath: c.user.avatar_url ? vscode.Uri.parse(c.user.avatar_url) : undefined },
    timestamp: new Date(c.created_at),
  };
}
