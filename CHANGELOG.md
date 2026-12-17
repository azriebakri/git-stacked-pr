# Changelog

## 0.3.0
- **Review comments in diffs**: click **+** on a changed line (or select several) in a PR file's diff to post a review comment to GitHub. Existing comments appear inline as threads you can reply to, with a link to open them on GitHub.
- Files list shows `💬 n` for files with comments.
- When a file has uncommitted edits, its PR diff shows the committed version so comment lines match GitHub.

## 0.2.0 — first public release
- Stacks shown as flat, numbered lists under a coloured **Stack** header; forks nest.
- Drag and drop to reorder; each branch is rebased in its own git worktree, with conflict pause/resume.
- **Files** under each PR: only that PR's changes vs the PR below it, with diffs.
- Viewed checklist per file/folder, synced with GitHub's "Viewed" checkboxes.
- **Only My PRs / Everyone's PRs** filter; other people's PRs are view-only.
- Right-click **Checkout Branch**; open worktree / terminal / PR.
- Finds `gh` even when the editor is launched from the Dock.
