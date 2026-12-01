import { z } from "zod";
import type { FeatureContext } from "../../../app/feature-context";
import { commitOperation, mutationGuard } from "../../../app/operations";
import { ApiProblem } from "../../../app/problems";
import { createUlid } from "../../../shared/ulid";
import { canInviteGuest, canReadAnonymousPage } from "../../sharing/access";
import { currentSubject, requirePageLevel } from "../../sharing/current-access";
import { createMemberRepository } from "../../session/repository";
import { database, fields, revision } from "../repository";
import { createRecord } from "../service";
import { validateValue, type Field } from "../values";
import { canMapFormField, formAudiences, formFieldOptions, type FormAudience, type FormQuestion } from "./model";

const id = z.string().min(1).max(160);
const operationKey = z.string().min(8).max(160);
export const publishFormInput = z.object({
  operationKey,
  expectedRevisionId: id.nullable(),
  title: z.string().trim().min(1).max(200),
  audience: z.enum(formAudiences),
  guestEmails: z.array(z.email().max(254)).max(50),
  questions: z.array(z.object({
    fieldId: id,
    label: z.string().trim().min(1).max(200),
    help: z.string().trim().max(500),
    required: z.boolean(),
    when: z.object({ fieldId: id, equals: z.string().min(1).max(500) }).strict().nullable(),
  }).strict()).max(30),
}).strict();
export const closeFormInput = z.object({ operationKey, expectedRevisionId: id }).strict();

interface FormRow {
  id: string;
  database_id: string;
  workspace_id: string;
  publisher_member_id: string;
  title: string;
  audience: FormAudience;
  guest_ids_json: string;
  questions_json: string;
  published_at: string | null;
  closed_at: string | null;
  revision_id: string;
}

const formLink = (id: string) => `/p/forms/${id}`;
const unavailable = () => new ApiProblem(404, "NOT_FOUND", "This form is unavailable.");
const invalidMapping = () => new ApiProblem(400, "INVALID_FORM_MAPPING", "Check the mapped fields and show-when values.");

export async function requireFormManager(ctx: FeatureContext, databaseId: string) {
  const db = await database(ctx, databaseId, "full");
  if ((await currentSubject(ctx)).isGuest) throw unavailable();
  return db;
}

function findForm(ctx: FeatureContext, databaseId: string) {
  return ctx.db.prepare("SELECT * FROM database_forms WHERE database_id=? AND workspace_id=?")
    .bind(databaseId, ctx.actor.workspaceId).first<FormRow>();
}

export async function readFormSettings(ctx: FeatureContext, databaseId: string) {
  await requireFormManager(ctx, databaseId);
  const form = await findForm(ctx, databaseId);
  if (!form) return null;
  const guests = await ctx.db.prepare(
    "SELECT email FROM members WHERE workspace_id=? AND member_kind='guest' AND id IN (SELECT value FROM json_each(?)) ORDER BY email",
  ).bind(ctx.actor.workspaceId, form.guest_ids_json).all<{ email: string }>();
  return {
    title: form.title, audience: form.audience, guestEmails: guests.results.map(guest => guest.email),
    questions: JSON.parse(form.questions_json) as FormQuestion[], revisionId: form.revision_id,
    href: form.published_at && !form.closed_at ? formLink(form.id) : null,
  };
}

interface MappedQuestion extends FormQuestion {
  field: Field;
  sourceIndex: number;
}

function mapQuestions(questions: FormQuestion[], available: Field[]): MappedQuestion[] {
  const mapped: MappedQuestion[] = [];
  for (const question of questions) {
    const field = available.find(field => field.id === question.fieldId);
    if (!field || !canMapFormField(field) || mapped.some(q => q.fieldId === field.id)) throw invalidMapping();
    const sourceIndex = question.when ? mapped.findIndex(q => q.fieldId === question.when?.fieldId) : -1;
    if (question.when) {
      const source = mapped[sourceIndex]?.field;
      if (!source || source.type === "multi-select") throw invalidMapping();
      try {
        const answer = decodeAnswer(source, [question.when.equals]);
        if (answer === null || String(answer) !== question.when.equals) throw invalidMapping();
      } catch {
        throw invalidMapping();
      }
    }
    mapped.push({ ...question, field, sourceIndex });
  }
  return mapped;
}

export async function publishForm(ctx: FeatureContext, databaseId: string, input: z.infer<typeof publishFormInput>) {
  return commitOperation(ctx, {
    operationKey: input.operationKey,
    action: "databases.form.publish",
    request: { databaseId, ...input },
    authorize: async () => { await requireFormManager(ctx, databaseId); },
    prepare: async ({ revisionId }) => {
      const db = await requireFormManager(ctx, databaseId);
      const access = (await requirePageLevel(ctx, db.page_id, "full")).context;
      if (input.audience === "anonymous" && !canReadAnonymousPage(access, true)) {
        throw new ApiProblem(400, "PUBLIC_LINKS_DISABLED", "Publish the database and allow public links and anonymous access before opening this form.");
      }
      if (input.audience === "guests" && !canInviteGuest(access)) {
        throw new ApiProblem(400, "GUEST_ACCESS_DISABLED", "Allow guest access before opening this form to named guests.");
      }
      mapQuestions(input.questions, await fields(ctx, databaseId));
      const guestIds = input.audience === "guests" ? await guestAllowlist(ctx, input.guestEmails) : [];
      const current = await findForm(ctx, databaseId);
      const formId = current?.id ?? createUlid();
      return {
        entity: { id: formId, kind: "database-form", revisionId },
        value: { href: formLink(formId), revisionId },
        statements: [
          mutationGuard(ctx.db, "SELECT revision_id=? FROM databases WHERE id=?", [db.revision_id, databaseId]),
          mutationGuard(ctx.db, "SELECT (SELECT revision_id FROM database_forms WHERE database_id=?) IS ?", [databaseId, input.expectedRevisionId]),
          ctx.db.prepare(`INSERT INTO database_forms (id,database_id,workspace_id,publisher_member_id,title,audience,guest_ids_json,questions_json,published_at,revision_id)
            VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(database_id) DO UPDATE SET publisher_member_id=excluded.publisher_member_id,
            title=excluded.title,audience=excluded.audience,guest_ids_json=excluded.guest_ids_json,
            questions_json=excluded.questions_json,published_at=excluded.published_at,closed_at=NULL,revision_id=excluded.revision_id`)
            .bind(formId, databaseId, ctx.actor.workspaceId, ctx.actor.id, input.title, input.audience, JSON.stringify(guestIds), JSON.stringify(input.questions), ctx.now, revisionId),
          revision(ctx, revisionId, "database-form", formId, { title: input.title, audience: input.audience, guestIds, questions: input.questions }),
        ],
      };
    },
  });
}

async function guestAllowlist(ctx: FeatureContext, addresses: string[]) {
  const emails = [...new Set(addresses.map(email => email.toLowerCase()))];
  if (!emails.length) throw new ApiProblem(400, "INVALID_FORM_GUESTS", "Enter at least one existing guest's email.");
  const guests = await ctx.db.prepare(`SELECT id FROM members WHERE workspace_id=? AND member_kind='guest' AND status='active'
    AND (guest_expires_at IS NULL OR guest_expires_at>?) AND lower(email) IN (SELECT value FROM json_each(?)) ORDER BY id`)
    .bind(ctx.actor.workspaceId, ctx.now, JSON.stringify(emails)).all<{ id: string }>();
  if (guests.results.length !== emails.length) throw new ApiProblem(400, "INVALID_FORM_GUESTS", "Use the email addresses of active guests in this workspace.");
  return guests.results.map(guest => guest.id);
}

export function closeForm(ctx: FeatureContext, databaseId: string, input: z.infer<typeof closeFormInput>) {
  return commitOperation(ctx, {
    operationKey: input.operationKey,
    action: "databases.form.close",
    request: { databaseId, ...input },
    authorize: async () => { await requireFormManager(ctx, databaseId); },
    prepare: async ({ revisionId }) => {
      const form = await findForm(ctx, databaseId);
      if (!form) throw unavailable();
      return {
        entity: { id: form.id, kind: "database-form", revisionId },
        value: { revisionId },
        statements: [
          mutationGuard(ctx.db, "SELECT revision_id=? FROM database_forms WHERE id=?", [input.expectedRevisionId, form.id]),
          ctx.db.prepare("UPDATE database_forms SET closed_at=?,revision_id=? WHERE id=?").bind(ctx.now, revisionId, form.id),
          revision(ctx, revisionId, "database-form", form.id, { closed: true }),
        ],
      };
    },
  });
}

export async function resolveForm(base: Omit<FeatureContext, "actor">, id: string, visitor: FeatureContext["actor"] | undefined) {
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) throw unavailable();
  const form = await base.db.prepare(`SELECT f.* FROM database_forms f
    JOIN databases d ON d.id=f.database_id AND d.workspace_id=f.workspace_id
    JOIN pages p ON p.id=d.page_id AND p.workspace_id=f.workspace_id
    JOIN containers c ON c.id=p.container_id AND c.workspace_id=f.workspace_id
    WHERE f.id=? AND f.published_at IS NOT NULL AND f.closed_at IS NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL
    AND p.trashed_at IS NULL AND c.archived_at IS NULL AND c.trashed_at IS NULL`).bind(id).first<FormRow>();
  if (!form) throw unavailable();
  const actor = await createMemberRepository(base.db).getMember(form.publisher_member_id);
  if (!actor || actor.workspaceId !== form.workspace_id) throw unavailable();

  const ctx = { ...base, actor };
  const db = await requireFormManager(ctx, form.database_id);
  const { context } = await requirePageLevel(ctx, db.page_id, "full");
  if (form.audience === "anonymous") {
    if (!canReadAnonymousPage(context, true) || base.preview) throw unavailable();
  } else {
    if (!visitor || visitor.workspaceId !== form.workspace_id) throw unavailable();
    const subject = await currentSubject({ ...base, actor: visitor });
    const guests: string[] = JSON.parse(form.guest_ids_json);
    if (form.audience === "members" ? subject.isGuest : !subject.isGuest || !guests.includes(visitor.id) || !canInviteGuest(context)) {
      throw unavailable();
    }
  }

  let questions: MappedQuestion[];
  try {
    questions = mapQuestions(JSON.parse(form.questions_json), await fields(ctx, form.database_id));
  } catch (error) {
    if (error instanceof ApiProblem && error.code === "INVALID_FORM_MAPPING") throw unavailable();
    throw error;
  }
  return { ctx, form, questions, databaseRevisionId: db.revision_id };
}

function decodeAnswer(field: Field, entries: string[]) {
  if (entries.some(value => value.length > 1000)) throw invalidMapping();
  if (field.type === "multi-select") {
    const options = formFieldOptions(field);
    if (entries.some(entry => !options.includes(entry))) throw invalidMapping();
    return validateValue(field, entries);
  }
  if (entries.length > 1) throw invalidMapping();
  const raw = entries[0] ?? "";
  const value = ["select", "status"].includes(field.type) ? raw : raw.trim();
  if (!value) return null;
  if (field.type === "checkbox" && value !== "true" && value !== "false") throw invalidMapping();
  if (["select", "status"].includes(field.type) && !formFieldOptions(field).includes(value)) throw invalidMapping();
  return validateValue(field, field.type === "number" ? Number(value) : field.type === "checkbox" ? value === "true" : value);
}

export async function submitForm(resolved: Awaited<ReturnType<typeof resolveForm>>, body: FormData) {
  const { ctx, form, questions, databaseRevisionId } = resolved;
  if (body.get("revision") !== form.revision_id || body.get("schema") !== databaseRevisionId) {
    throw new ApiProblem(409, "FORM_CHANGED", "The form changed. Reload it before sending your response.");
  }
  const nonce = body.get("submission");
  if (typeof nonce !== "string" || !z.uuid().safeParse(nonce).success) {
    throw new ApiProblem(400, "INVALID_FORM", "Reload the form and try again.");
  }
  const title = String(body.get("record-name") ?? "").trim();
  if (!title || title.length > 200) throw new ApiProblem(400, "FORM_ANSWER_REQUIRED", "Enter a record name of 200 characters or fewer.");
  const answers = new Map<string, unknown>();
  for (const [index, question] of questions.entries()) {
    if (question.when && (!answers.has(question.when.fieldId) || String(answers.get(question.when.fieldId)) !== question.when.equals)) continue;
    let answer: unknown;
    try {
      answer = decodeAnswer(question.field, body.getAll(`answer-${index}`).map(String));
    } catch (error) {
      if (!(error instanceof ApiProblem)) throw error;
      throw new ApiProblem(400, "INVALID_FORM_ANSWER", `Enter a valid answer for “${question.label}”.`);
    }
    const filled = answer !== null && (!Array.isArray(answer) || answer.length > 0);
    if (question.required && !filled) throw new ApiProblem(400, "FORM_ANSWER_REQUIRED", `Answer “${question.label}”.`);
    if (filled) answers.set(question.fieldId, answer);
  }

  // Resolve respondent policy before obtaining the publisher's narrow write
  // authority. Repeat that publication, schema and ACL snapshot in the batch.
  ctx.operationStatements = { before: [
    mutationGuard(ctx.db, "SELECT revision_id=? AND published_at IS NOT NULL AND closed_at IS NULL FROM database_forms WHERE id=?", [form.revision_id, form.id]),
    mutationGuard(ctx.db, "SELECT revision_id=? FROM databases WHERE id=?", [databaseRevisionId, form.database_id]),
    mutationGuard(ctx.db, "SELECT epoch=? FROM core_acl_epoch WHERE id=1", [ctx.authorizationEpoch!]),
  ], after: [] };
  await createRecord(ctx, form.database_id, {
    title, values: Object.fromEntries(answers), operationKey: `form:${form.id}:${nonce}`,
  }, form.id);
}
