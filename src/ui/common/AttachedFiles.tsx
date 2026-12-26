import { useT } from "../../i18n/context";
import { formatBytes } from "./format";
import { Icon } from "./Icon";

/** The files of a mail or an event being written, each with a button to take it off. */
export function AttachedFiles({
  files,
  onRemove,
  className = "",
}: {
  files: readonly {
    readonly id: string;
    readonly name: string;
    /** Bytes, if known. */
    readonly size?: number;
    /** It can't be taken off. */
    readonly fixed?: true;
  }[];
  onRemove: (id: string) => void;
  className?: string;
}) {
  const t = useT();
  if (files.length === 0) return null;
  return (
    <ul
      aria-label={t.reader.attachments}
      className={`flex flex-wrap gap-1.5 ${className}`}
    >
      {files.map(({ id, name, size, fixed }) => (
        <li
          key={id}
          className={`flex max-w-full items-center gap-1.5 rounded-md border border-zinc-200 text-xs dark:border-zinc-700 ${fixed ? "px-2 py-1" : "py-0.5 pr-0.5 pl-2 pointer-coarse:py-0"}`}
        >
          <Icon name="paperclip" className="size-3.5 shrink-0 text-zinc-500" />
          <span className="truncate">{name}</span>
          {size !== undefined && (
            <span className="shrink-0 text-zinc-500">
              {formatBytes(size, t.locale)}
            </span>
          )}
          {!fixed && (
            <button
              type="button"
              aria-label={t.composer.removeItem(name)}
              onClick={() => {
                onRemove(id);
              }}
              className="grid size-6 shrink-0 place-items-center rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 pointer-coarse:size-11"
            >
              <Icon name="x" className="size-3" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
