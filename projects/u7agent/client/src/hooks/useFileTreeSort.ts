import { useCallback, useState } from "react";
import { fileTreeSortStore, type FileTreeSort } from "../lib/fileTreeSort";

/** ファイルツリーの並び順。保存値は端末ローカルで、変えた瞬間に表示へ反映する */
export function useFileTreeSort(): {
  sort: FileTreeSort;
  setSort: (sort: FileTreeSort) => void;
} {
  const [sort, setSortState] = useState<FileTreeSort>(() => fileTreeSortStore.read());
  const setSort = useCallback((next: FileTreeSort) => {
    setSortState(next);
    fileTreeSortStore.write(next);
  }, []);
  return { sort, setSort };
}
