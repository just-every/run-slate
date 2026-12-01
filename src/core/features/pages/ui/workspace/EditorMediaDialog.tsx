import { useRef } from "react";
import { ActionDialog } from "../../../../app/ui/ActionDialog";
import { request, operationKey } from "../../../../client/transport";
import type { EditorBlock, MediaSource } from "../../../editor/ui/types";
export function EditorMediaDialog({
  pageId,
  block,
  mode,
  droppedFile,
  beforeUpload,
  onUpload,
  onChange,
  onClose,
}: {
  pageId: string;
  block: EditorBlock;
  mode: "upload" | "link" | "replace";
  droppedFile?: File;
  beforeUpload: () => Promise<void>;
  onUpload: (source: MediaSource) => Promise<void>;
  onChange: (block: EditorBlock) => void;
  onClose: () => void;
}) {
  const uploadKey = useRef<string | undefined>(undefined);
  if (block.type !== "media") return null;
  const replacing = mode === "replace";
  return (
    <ActionDialog
      title={replacing ? "Replace file" : mode === "upload" ? "Add a file" : "Add a media link"}
      action={replacing ? "Replace file" : mode === "upload" ? "Upload file" : "Use link"}
      onClose={onClose}
      onSubmit={async (form) => {
        if (mode !== "link") {
          await beforeUpload();
          if (droppedFile) form.set("file", droppedFile);
          form.set("operationKey", uploadKey.current ??= operationKey());
          if (replacing && block.source?.fileId) form.set("attachmentId", block.source.fileId);
          form.set("pageId", pageId);
          const result = await request<{
            value: {
              id: string;
              url: string;
              name: string;
              contentType: string;
              sizeBytes: number;
            };
          }>("/api/media", { method: "POST", body: form });
          await onUpload({
            fileId: result.value.id,
            url: result.value.url,
            name: result.value.name,
            contentType: result.value.contentType,
            sizeLabel: `${Math.ceil(result.value.sizeBytes / 1024)} KB`,
          });
        } else {
          const url = new URL(String(form.get("url")));
          if (!["http:", "https:"].includes(url.protocol))
            throw new Error("Use an http or https media link.");
          onChange({
            ...block,
            source: {
              url: url.href,
              name: String(
                form.get("name") ||
                  url.pathname.split("/").at(-1) ||
                  "Linked media",
              ),
            },
          });
        }
      }}
    >
      {mode !== "link" ? (
        <>
          {droppedFile ? <p>{droppedFile.name}</p> : <label>
            File
            <input
              type="file"
              name="file"
              required
              accept={block.kind === "file" ? undefined : `${block.kind}/*`}
            />
          </label>}
          <label>
            Version note (optional)
            <input name="note" maxLength={500} />
          </label>
        </>
      ) : (
        <>
          <label>
            Media link
            <input name="url" type="url" required />
          </label>
          <label>
            Display name
            <input name="name" />
          </label>
          <p>The media remains hosted at this address.</p>
        </>
      )}
    </ActionDialog>
  );
}
