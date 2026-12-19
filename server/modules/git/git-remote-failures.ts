/**
 * Turns the output of a failed fetch / pull / push / publish into a short error and an
 * actionable hint. Each operation lists the failures it recognises, first match wins.
 * Callers pass git's full error text (message + stderr + stdout, see getGitErrorDetails):
 * the thrown message alone is only "Command failed: git push ...", which matches nothing.
 */

type GitFailureRule = {
  /** Every fragment must appear in the git error text for the rule to match. */
  fragments: string[];
  error: string;
  details: string;
};

export type GitFailure = Pick<GitFailureRule, 'error' | 'details'>;

const NETWORK: GitFailureRule = {
  fragments: ['Could not resolve hostname'],
  error: 'Network error',
  details: 'Unable to connect to remote repository. Check your internet connection.',
};

const ORIGIN_MISSING: GitFailureRule = {
  fragments: ["fatal: 'origin' does not appear to be a git repository"],
  error: 'Remote not configured',
  details: 'No remote repository configured. Add a remote with: git remote add origin <url>',
};

const AUTHENTICATION: GitFailureRule = {
  fragments: ['Permission denied'],
  error: 'Authentication failed',
  details: 'Permission denied. Check your credentials or SSH keys.',
};

export const FETCH_FAILURES: GitFailureRule[] = [NETWORK, ORIGIN_MISSING];

export const PULL_FAILURES: GitFailureRule[] = [
  {
    fragments: ['CONFLICT'],
    error: 'Merge conflicts detected',
    details: 'Pull created merge conflicts. Please resolve conflicts manually in the editor, then commit the changes.',
  },
  {
    fragments: ['Please commit your changes or stash them'],
    error: 'Uncommitted changes detected',
    details: 'Please commit or stash your local changes before pulling.',
  },
  NETWORK,
  ORIGIN_MISSING,
  {
    fragments: ['diverged'],
    error: 'Branches have diverged',
    details: 'Your local branch and remote branch have diverged. Consider fetching first to review changes.',
  },
];

export const PUSH_FAILURES: GitFailureRule[] = [
  {
    fragments: ['rejected'],
    error: 'Push rejected',
    details: 'The remote has newer commits. Pull first to merge changes before pushing.',
  },
  {
    fragments: ['non-fast-forward'],
    error: 'Non-fast-forward push',
    details: 'Your branch is behind the remote. Pull the latest changes first.',
  },
  NETWORK,
  ORIGIN_MISSING,
  AUTHENTICATION,
  {
    fragments: ['no upstream branch'],
    error: 'No upstream branch',
    details: 'No upstream branch configured. Use: git push --set-upstream origin <branch>',
  },
];

export const PUBLISH_FAILURES: GitFailureRule[] = [
  {
    fragments: ['rejected'],
    error: 'Publish rejected',
    details: 'The remote branch already exists and has different commits. Use push instead.',
  },
  NETWORK,
  AUTHENTICATION,
  {
    fragments: ['fatal:', 'does not appear to be a git repository'],
    error: 'Remote not configured',
    details: 'Remote repository not properly configured. Check your remote URL.',
  },
];

/** The first rule whose fragments all occur in `message`, else `fallbackError` with git's own text. */
export function describeGitFailure(
  message: string,
  rules: GitFailureRule[],
  fallbackError: string,
): GitFailure {
  const rule = rules.find(({ fragments }) => fragments.every((fragment) => message.includes(fragment)));
  return rule ? { error: rule.error, details: rule.details } : { error: fallbackError, details: message };
}
