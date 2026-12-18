import { AlertTriangle, Folder, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { FileTreeNode } from '@/shared/types';
import FileTreeEmptyState from '@/modules/file-tree/FileTreeEmptyState';
import FileTreeList from '@/modules/file-tree/FileTreeList';
import type { FileTreeRowProps } from '@/modules/file-tree/FileTreeNode';

type FileTreeBodyProps = FileTreeRowProps & {
  files: FileTreeNode[];
  filteredFiles: FileTreeNode[];
  error?: string | null;
  searchQuery: string;
};

/** Rendered by FileTree to choose between the empty/error states and the file list. */
export default function FileTreeBody({ files, filteredFiles, error, searchQuery, ...row }: FileTreeBodyProps) {
  const { t } = useTranslation();

  return (
    <>
      {error ? (
        <FileTreeEmptyState
          icon={AlertTriangle}
          title={t('fileTree.loadFailed')}
          description={error}
        />
      ) : files.length === 0 ? (
        <FileTreeEmptyState
          icon={Folder}
          title={t('fileTree.noFilesFound')}
          description={t('fileTree.checkProjectPath')}
        />
      ) : filteredFiles.length === 0 && searchQuery ? (
        <FileTreeEmptyState
          icon={Search}
          title={t('fileTree.noMatchesFound')}
          description={t('fileTree.tryDifferentSearch')}
        />
      ) : (
        <FileTreeList items={filteredFiles} {...row} />
      )}
    </>
  );
}
