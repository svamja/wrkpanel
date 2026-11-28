# Feature work

Before starting any code change:

1. Create a branch and a worktree for it, as a sibling of this repo named `wrkpanel-<branch>`:
   `git worktree add -b <branch> ../wrkpanel-<branch> main`
2. Switch to that worktree.
3. Make code changes in that worktree only. Never edit files in the main checkout.

After completing code changes:

1. Rebase the branch on top of `main`: `git rebase main`
2. Fast-forward `main` to the tip of this branch: `git fetch . <branch>:main`
   (this refuses anything that isn't a fast-forward; if `main` is checked out in another worktree, run `git merge --ff-only <branch>` there instead)
3. Push `main`: `git push origin main`
