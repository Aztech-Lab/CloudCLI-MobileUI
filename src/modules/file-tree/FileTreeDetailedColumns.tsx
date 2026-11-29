import { useTranslation } from 'react-i18next';

import { DETAILED_COLUMN_CLASSES as COLUMNS } from '@/modules/file-tree/utils/fileTreeUtils';

/** Rendered by FileTree in detailed view mode to label the name/size/modified/permissions columns. */
export default function FileTreeDetailedColumns() {
  const { t } = useTranslation();

  return (
    <div className="border-b border-border px-3 pb-1 pt-1.5">
      <div className="grid grid-cols-12 gap-2 px-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70">
        <div className={COLUMNS.name}>{t('fileTree.name')}</div>
        <div className={COLUMNS.size}>{t('fileTree.size')}</div>
        <div className={COLUMNS.modified}>{t('fileTree.modified')}</div>
        <div className={COLUMNS.permissions}>{t('fileTree.permissions')}</div>
      </div>
    </div>
  );
}

