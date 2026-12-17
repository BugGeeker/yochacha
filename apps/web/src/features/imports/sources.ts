// drop 事件结束后浏览器可能不再允许读取 DataTransfer。
export function readDrop(dt: DataTransfer) {
  const entries = Array.from(dt.items, (i) => i.webkitGetAsEntry?.()).filter(
    (x): x is FileSystemEntry => !!x,
  );
  // WebKit 对内存文件也可能返回无法读取的文件系统条目。只有目录需要递归遍历。
  const files = Array.from(dt.files);
  if (files.length >= entries.length && entries.every((entry) => entry.isFile))
    return { entries: [], files };
  return { entries, files };
}
export type Source = { file: File; folder: string };
export type Entry = (
  | Source
  | { file: Pick<File, "name" | "size">; folder: string; scanIndex: number }
) & { format: string; kind: "image" | "video" | "pdf" };
export async function walk(
  entry: FileSystemEntry,
  path = "",
): Promise<Source[]> {
  if (entry.isFile)
    return [
      {
        file: await new Promise<File>((resolve, reject) =>
          (entry as FileSystemFileEntry).file(resolve, reject),
        ),
        folder: path,
      },
    ];
  const reader = (entry as FileSystemDirectoryEntry).createReader(),
    result: Source[] = [];
  while (true) {
    const entries = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (!entries.length) return result;
    for (const child of entries)
      result.push(
        ...(await walk(child, path ? path + "/" + entry.name : entry.name)),
      );
  }
}
