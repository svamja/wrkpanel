# Feature work

Before starting any code change:

1. Create a branch and a worktree for it, as a sibling of this repo named `wrkpanel-<branch>`:
   `git worktree add -b <branch> ../wrkpanel-<branch> main`
2. Switch to that worktree.
3. Make code changes in that worktree only. Never edit files in the main checkout.

After completing code changes, explain the steps and show a question prompt asking the user whether to
commit, merge (as described below) or push.

Merge (run from the branch's worktree):

1. Rebase the branch on top of `main`: `git rebase main`
2. Fast-forward `main` to the tip of this branch: `git -C ../wrkpanel merge --ff-only <branch>`
   (`main` is checked out in the main checkout, so `git fetch . <branch>:main` refuses to update it;
   `--ff-only` refuses anything that isn't a fast-forward)

Push `main` (if selected): `git push origin main`
