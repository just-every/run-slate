// Public page slugs must begin with a letter or digit.
export const publicFormsPath = "/p/_forms";
export const formLink = (id: string) => `${publicFormsPath}/${id}`;

export const formAudiences = ["members", "guests", "anonymous"] as const;
export type FormAudience = (typeof formAudiences)[number];

export interface FormQuestion {
  fieldId: string;
  label: string;
  help: string;
  required: boolean;
  when: { fieldId: string; equals: string } | null;
}

export interface FormDraft {
  title: string;
  audience: FormAudience;
  guestEmails: string[];
  questions: FormQuestion[];
}

export interface SavedForm extends FormDraft {
  revisionId: string;
  href: string | null;
}

const supportedFieldTypes = new Set([
  "text", "number", "checkbox", "date", "select", "multi-select", "status",
  "url", "email", "phone", "place",
]);

export function canMapFormField(field: { type: string }) {
  return supportedFieldTypes.has(field.type);
}

export function formFieldOptions(field: { type: string; config: Record<string, unknown> }): string[] {
  return field.type === "checkbox" ? ["true", "false"]
    : ["select", "multi-select", "status"].includes(field.type) && Array.isArray(field.config.options)
      ? field.config.options.filter((value): value is string => typeof value === "string" && value !== "")
      : [];
}
