export function pdfSourceId(source: { fileId?: string; url: string; name: string; contentType?: string }) {
  const pdf = source.contentType === 'application/pdf' || (!source.contentType && /\.pdf$/i.test(source.name));
  if (!pdf) return undefined;
  return source.fileId || /^\/api\/media\/([\w-]+)$/.exec(source.url)?.[1];
}

export const pdfSandbox = 'allow-scripts allow-downloads';
export const pdfPermissions = 'fullscreen *';
