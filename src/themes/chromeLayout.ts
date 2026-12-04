/**
 * [local] What a theme shows around the content, as data (docs/fork/THEMING.md, "Theme data").
 *
 * The sidebar and the transcript render these parts or leave them out, so a theme never
 * hides markup in CSS. Its stylesheet only styles what is drawn.
 *
 * Bundled into the Vite config with the registry (see types.ts): no app imports.
 */

/** What the sidebar draws besides its lists. */
export type SidebarLayout = {
  /**
   * The links out to the CloudCLI project: Report issue (and the community link, where the
   * build shows one), the GitHub star badge and the version line.
   */
  readonly projectLinks: boolean;
};

/** How the transcript draws its messages. */
export type TranscriptLayout = {
  /** The avatars: yours beside your message on wide screens, the agent's beside its name. */
  readonly avatars: boolean;
};
