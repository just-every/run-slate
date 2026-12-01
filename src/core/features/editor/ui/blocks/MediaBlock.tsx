import {
  AudioLines,
  Download,
  Image as ImageIcon,
  Paperclip,
  Video,
} from "lucide-react";
import { useId, useState } from "react";
import { ActionDialog } from "../../../../app/ui/ActionDialog";
import { RequestState } from "../../../../app/ui/RequestState";
import { useResource } from "../../../../client/useResource";
import { operationKey } from "../../../../client/transport";
import { Button, Input, Label } from "../../../../ui";
import type {
  BlockRenderProps,
  MediaBlockData,
  MediaKind,
  MediaSource,
} from "../types";
import { EditableLine } from "./Editable";

const kindLabel: Record<MediaKind, string> = {
  image: "Image",
  video: "Video",
  audio: "Audio",
  file: "File attachment",
};

const kindIcon = {
  image: ImageIcon,
  video: Video,
  audio: AudioLines,
  file: Paperclip,
};

function Prompt({
  block,
  actions,
}: {
  block: MediaBlockData;
  actions?: BlockRenderProps<MediaBlockData>["actions"];
}) {
  const Icon = kindIcon[block.kind];
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-card border border-dashed border-line-strong bg-sidebar px-3 py-4">
      <Icon aria-hidden="true" className="size-4 text-ink-faint" />
      <p className="text-ui text-ink-muted">
        No file yet for this {kindLabel[block.kind].toLowerCase()}.
      </p>
      <div className="ml-auto flex items-center gap-2">
        <Button
          onClick={() => actions?.onChooseFile?.(block.id)}
          size="sm"
          variant="secondary"
        >
          Upload
        </Button>
        <Button
          onClick={() => actions?.onAddFileLink?.(block.id)}
          size="sm"
          variant="ghost"
        >
          Add a link
        </Button>
      </div>
    </div>
  );
}

/**
 * `BLOCK-008` — an image, video or audio block renders inline; a file attachment
 * renders as a download row, because every stored file other than a displayed
 * image, video or audio is served with a download disposition.
 */
function Rendered({
  block,
  source,
}: {
  block: MediaBlockData;
  source: MediaSource;
}) {
  const url = source.fileId
    ? `${source.url}${source.url.includes("?") ? "&" : "?"}display=${encodeURIComponent(block.id)}`
    : source.url;
  if (block.kind === "image") {
    return (
      <img
        alt={block.alt}
        className="w-full rounded-card border border-line"
        src={url}
      />
    );
  }
  if (block.kind === "video") {
    return (
      <video
        aria-label={block.alt.length > 0 ? block.alt : source.name}
        className="w-full rounded-card border border-line"
        controls
        src={url}
      />
    );
  }
  if (block.kind === "audio") {
    return (
      <audio
        aria-label={block.alt.length > 0 ? block.alt : source.name}
        className="w-full"
        controls
        src={url}
      />
    );
  }
  return null;
}

function DownloadRow({
  block,
  source,
  actions,
}: {
  block: MediaBlockData;
  source: MediaSource;
  actions?: BlockRenderProps<MediaBlockData>["actions"];
}) {
  return (
    <div className="flex items-center gap-3 rounded-card border border-line bg-surface px-3 py-2">
      <Paperclip
        aria-hidden="true"
        className="size-4 shrink-0 text-ink-muted"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-ui text-ink">{source.name}</p>
        <p className="text-tiny text-ink-faint">
          {[block.attachment ? `Version ${block.attachment.version}` : undefined, source.sizeLabel, source.contentType].filter(Boolean).join(" · ")}
        </p>
      </div>
      {actions?.onDownloadFile ? (
        <Button onClick={() => actions.onDownloadFile?.(source.url)} size="sm" variant="secondary">
          <Download aria-hidden="true" className="size-3.5" />
          Download
        </Button>
      ) : <a href={source.url}>Download</a>}
    </div>
  );
}

interface HistoryItem {
  version: number;
  name: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  uploaderDisplayName: string | null;
  note: string | null;
  downloadUrl: string;
}

const versionTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function AttachmentHistory({
  fileId, restore,
}: {
  fileId: string;
  restore?: (fileId: string, version: number, key: string) => Promise<void>;
}) {
  const history = useResource<{ items: HistoryItem[]; currentVersion: number }>(`/api/media/${encodeURIComponent(fileId)}/versions`);
  const [selected, setSelected] = useState<{ version: number; key: string }>();
  return (
    <>
      <RequestState loading={history.loading} error={history.error} retry={history.reload}>
        <ol className="history-list min-w-0">
          {history.data?.items.map(item => (
            <li key={item.version} className="min-w-0 rounded-card border border-line p-3">
              <strong>Version {item.version}{item.version === history.data?.currentVersion ? " · Latest" : ""}</strong>
              <p className="break-words">{item.name}</p>
              <p className="text-small text-ink-muted">
                {item.uploaderDisplayName ?? "Unknown uploader"} · <time dateTime={item.createdAt}>{versionTime.format(new Date(item.createdAt))}</time> · {item.sizeBytes} bytes
              </p>
              {item.note ? <p className="break-words">{item.note}</p> : null}
              <p className="break-all text-tiny text-ink-muted">SHA-256 <code>{item.sha256}</code></p>
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <a href={item.downloadUrl} aria-label={`Download version ${item.version}`}>Download</a>
                {restore && item.version !== history.data?.currentVersion ? (
                  <Button size="sm" variant="secondary" onClick={() => setSelected({ version: item.version, key: operationKey() })}>
                    Restore version {item.version}
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      </RequestState>
      {selected && restore ? (
        <ActionDialog title={`Restore version ${selected.version}?`} action="Restore version"
          onClose={() => setSelected(undefined)} onSubmit={async () => {
            await restore(fileId, selected.version, selected.key);
            await history.reload();
          }}>
          <p>This creates a new latest version with the selected file.</p>
        </ActionDialog>
      ) : null}
    </>
  );
}

export function MediaBlock({
  block,
  canEdit,
  onChange,
  actions,
}: BlockRenderProps<MediaBlockData>) {
  const altId = useId(), historyId = useId();
  const [historyOpen, setHistoryOpen] = useState(false);
  const source = block.source && block.attachment ? {
    ...block.source, fileId: block.attachment.id, url: block.attachment.url, name: block.attachment.name,
    contentType: block.attachment.contentType, sizeLabel: `${Math.ceil(block.attachment.sizeBytes / 1024)} KB`,
  } : block.source;
  const fileId = source?.fileId;
  const managed = !!fileId && !!block.attachment && !block.attachment.historical;
  const drop = managed ? actions?.onReplaceFile : !source ? actions?.onChooseFile : undefined;

  return (
    <figure className="my-2 flex flex-col gap-2"
      onDragOver={canEdit && drop ? event => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      } : undefined}
      onDrop={canEdit && drop ? event => {
        const file = event.dataTransfer.files[0];
        if (!file) return;
        event.preventDefault();
        event.stopPropagation();
        drop(block.id, file);
      } : undefined}
    >
      {source === null ? (
        <Prompt actions={actions} block={block} />
      ) : block.kind === "file" ? (
        <DownloadRow actions={actions} block={block} source={source} />
      ) : (
        <Rendered block={block} source={source} />
      )}

      {managed ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" aria-expanded={historyOpen} aria-controls={historyId} onClick={() => setHistoryOpen(open => !open)}>
            Attachment history
          </Button>
          {canEdit && actions?.onReplaceFile ? (
            <Button size="sm" variant="secondary" onClick={() => actions.onReplaceFile?.(block.id)}>Replace file</Button>
          ) : null}
        </div>
      ) : null}
      {managed && historyOpen ? (
        <section id={historyId} aria-label="Attachment history">
          <AttachmentHistory key={`${fileId}:${block.attachment?.currentVersion}`} fileId={fileId!} restore={canEdit ? actions?.onRestoreFile : undefined} />
        </section>
      ) : null}

      <figcaption>
        <EditableLine
          canEdit={canEdit}
          className="text-small text-ink-muted"
          label={`${kindLabel[block.kind]} caption`}
          onTextChange={(caption) => onChange({ ...block, caption })}
          placeholder="Write a caption"
          value={block.caption}
        />
      </figcaption>

      {canEdit ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor={altId}>Alt text</Label>
          <Input
            aria-describedby={`${altId}-hint`}
            id={altId}
            onChange={(event) =>
              onChange({ ...block, alt: event.target.value })
            }
            placeholder="Describe this for someone who cannot see it"
            value={block.alt}
          />
          <p className="text-tiny text-ink-faint" id={`${altId}-hint`}>
            {block.kind === "file" ? "Describe this attachment." : `Read out in place of the ${kindLabel[block.kind].toLowerCase()}.`}
          </p>
        </div>
      ) : null}
    </figure>
  );
}
