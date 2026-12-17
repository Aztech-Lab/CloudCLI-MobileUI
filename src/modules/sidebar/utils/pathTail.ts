/**
 * [local] The last two folders of a project's path ("…/workspaces/smoke-app"), for its sidebar row:
 * cutting the path at a character count split folder names ("...e/workspa…"). The row's tooltip
 * has the whole path.
 */
export const pathTail = (path: string): string => {
  const folders = path.split(/[\\/]/).filter(Boolean);
  return folders.length > 2 ? `…/${folders.slice(-2).join('/')}` : path;
};
