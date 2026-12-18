import type { FileTreeNode as FileTreeNodeType } from '@/shared/types';
import FileTreeNode from '@/modules/file-tree/FileTreeNode';
import type { FileTreeRowProps } from '@/modules/file-tree/FileTreeNode';

type FileTreeListProps = FileTreeRowProps & {
  items: FileTreeNodeType[];
};

/** Rendered by FileTreeBody to lay out the tree rows for the active view mode. */
export default function FileTreeList({ items, ...row }: FileTreeListProps) {
  return (
    <div>
      {items.map((item) => (
        <FileTreeNode key={item.path} item={item} level={0} {...row} />
      ))}
    </div>
  );
}
