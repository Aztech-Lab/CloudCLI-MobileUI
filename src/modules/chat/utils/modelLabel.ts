/**
 * Model families, in the spelling they are shown in. The provider reports a
 * full id (`claude-opus-5`, `claude-haiku-4-5-20251001`); the footer has room
 * for the family, and the exact id stays in the tooltip.
 */
const MODEL_FAMILY_LABELS: ReadonlyArray<readonly [token: ModelFamily, label: string]> = [
  ['opus', 'Opus'],
  ['sonnet', 'Sonnet'],
  ['haiku', 'Haiku'],
  ['fable', 'Fable'],
];

export type ModelFamily = 'opus' | 'sonnet' | 'haiku' | 'fable';

/**
 * The family a model id or alias belongs to (`claude-opus-5`, `opus[1m]`, `fable`), or
 * null for one from no known family. The composer's model pill carries it as
 * `data-model-family`, so a theme can give each family its own colour.
 */
export const modelFamilyOf = (model: string | undefined): ModelFamily | null => {
  const normalized = model?.trim().toLowerCase() ?? '';
  return MODEL_FAMILY_LABELS.find(([token]) => normalized.includes(token))?.[0] ?? null;
};

/**
 * Shortens a reported model id to the label shown under a reply, or `null`
 * when there is nothing to show. Used by chat's MessageModelLabel.
 *
 * An id from no known family is shown verbatim rather than dropped, so an
 * unrecognized model still reports itself honestly. A `[1m]` suffix is kept as
 * "1M" instead of being folded into the base family: Claude Code writes the
 * base id on assistant rows today, but if a provider ever reports the 1M
 * variant it must not read as the 200K one.
 */
export const formatAnsweringModelLabel = (model: string | undefined): string | null => {
  const reportedModel = model?.trim();
  if (!reportedModel) {
    return null;
  }

  const family = MODEL_FAMILY_LABELS.find(([token]) => token === modelFamilyOf(reportedModel));
  if (!family) {
    return reportedModel;
  }

  return reportedModel.toLowerCase().endsWith('[1m]') ? `${family[1]} 1M` : family[1];
};
