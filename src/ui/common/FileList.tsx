import { useState } from "react";
import { useT } from "../../i18n/context";
import { usePlatform } from "../../platform/context";
import { useUiStore } from "../../state/context";
import { errorMessage } from "./errorMessage";
import { attachmentKind } from "./files";
import { formatBytes } from "./format";
import { Icon, type IconName } from "./Icon";
import { ImageViewer } from "./ImageViewer";

/** A file as {@link FileList} shows it. */
export interface ListedFile {
  readonly id: string;
  readonly filename: string;
  readonly mimeType: string;
  /** Bytes, if known. */
  readonly size?: number;
  /** Where it opens instead of being loaded (a file in Drive, a link). */
  readonly url?: string;
}

const KIND_ICONS: Readonly<
  Record<ReturnType<typeof attachmentKind>, IconName>
> = {
  image: "image",
  pdf: "file",
  download: "paperclip",
};

const chip =
  "flex min-w-0 items-center gap-2 py-2 pr-2 pl-3 hover:bg-zinc-100 dark:hover:bg-zinc-800 pointer-coarse:min-h-11";

/**
 * Files of a mail or an event. Images open in the viewer, PDFs in the
 * browser's PDF viewer (new tab), everything else downloads; each one also
 * has a Download button. Linked files open where they are.
 */
export function FileList<File extends ListedFile>({
  files,
  load,
}: {
  files: readonly File[];
  /** The bytes of a file without a `url`. */
  load: (file: File) => Promise<Blob>;
}) {
  const t = useT();
  const platform = usePlatform();
  const store = useUiStore();
  const [viewing, setViewing] = useState<number | null>(null);
  const images = files.filter(
    (file) => file.url === undefined && attachmentKind(file) === "image",
  );

  const failed = (file: File) => (error: unknown) => {
    store.getState().showToast({
      message: t.reader.couldntOpen(file.filename, errorMessage(error, t)),
      tone: "error",
    });
  };
  const { mobile } = platform;
  const share = (file: File) => {
    load(file).then((blob) => {
      mobile?.share(blob, file.filename).catch(() => {
        store
          .getState()
          .showToast({ message: t.android.couldntShare, tone: "error" });
      });
    }, failed(file));
  };
  const download = (file: File) => {
    load(file).then((blob) => {
      platform.saveFile(blob, file.filename).catch(failed(file));
    }, failed(file));
  };
  const openPdf = (file: File) => {
    // Started inside the click (popup blockers), handed the file once loaded.
    const show = platform.openFileLater();
    load(file).then(
      (blob) => {
        show({
          blob,
          name: file.filename,
          type: "application/pdf",
        }).catch(failed(file));
      },
      (error: unknown) => {
        void show(null);
        failed(file)(error);
      },
    );
  };
  const open = (file: File) => {
    switch (attachmentKind(file)) {
      case "image":
        setViewing(images.indexOf(file));
        break;
      case "pdf":
        openPdf(file);
        break;
      case "download":
        download(file);
        break;
    }
  };

  return (
    <>
      <ul className="flex flex-wrap gap-2">
        {files.map((file) => {
          const kind = attachmentKind(file);
          const about = (
            <>
              <Icon
                name={KIND_ICONS[kind]}
                className="size-4 shrink-0 text-zinc-500"
              />
              <span className="min-w-0 truncate">{file.filename}</span>
              {file.size !== undefined && (
                <span className="shrink-0 text-xs text-zinc-500">
                  {formatBytes(file.size, t.locale)}
                </span>
              )}
            </>
          );
          const frame =
            "flex max-w-full items-center rounded-lg border border-zinc-200 text-sm dark:border-zinc-700";
          if (file.url !== undefined)
            return (
              <li key={file.id} className={frame}>
                {/^https?:\/\//i.test(file.url) ? (
                  <a
                    href={file.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={file.url}
                    aria-label={t.reader.openFile(file.filename)}
                    className={`${chip} rounded-lg`}
                  >
                    {about}
                    <Icon
                      name="external-link"
                      className="size-3.5 shrink-0 text-zinc-500"
                    />
                  </a>
                ) : (
                  <span className="flex min-w-0 items-center gap-2 px-3 py-2">
                    {about}
                  </span>
                )}
              </li>
            );
          return (
            <li key={file.id} className={frame}>
              <button
                type="button"
                title={`${file.filename} (${file.mimeType})`}
                aria-label={
                  kind === "download"
                    ? t.reader.downloadFile(file.filename)
                    : t.reader.openFile(file.filename)
                }
                onClick={() => {
                  open(file);
                }}
                className={`${chip} rounded-l-lg`}
              >
                {about}
              </button>
              {mobile && (
                <button
                  type="button"
                  aria-label={t.android.shareFile(file.filename)}
                  title={t.android.share}
                  onClick={() => {
                    share(file);
                  }}
                  className={`grid size-9 shrink-0 place-items-center border-l border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800 pointer-coarse:size-11 ${kind === "download" ? "rounded-r-lg" : ""}`}
                >
                  <Icon name="share" className="size-4" />
                </button>
              )}
              {kind !== "download" && (
                <button
                  type="button"
                  aria-label={t.reader.downloadFile(file.filename)}
                  title={t.reader.download}
                  onClick={() => {
                    download(file);
                  }}
                  className="grid size-9 shrink-0 place-items-center rounded-r-lg border-l border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800 pointer-coarse:size-11"
                >
                  <Icon name="download" className="size-4" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {viewing !== null && images[viewing] && (
        <ImageViewer
          images={images}
          index={viewing}
          load={load}
          onIndex={setViewing}
          onDownload={download}
          onClose={() => {
            setViewing(null);
          }}
        />
      )}
    </>
  );
}
