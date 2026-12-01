import { useState } from "react";
import { ActionDialog } from "../../../../app/ui/ActionDialog";
import { RequestState } from "../../../../app/ui/RequestState";
import type { FieldDto } from "../../../../client/records";
import { errorMessage, mutate, operationKey } from "../../../../client/transport";
import { useResource } from "../../../../client/useResource";
import { canMapFormField, formFieldOptions, type FormAudience, type FormDraft, type FormQuestion, type SavedForm } from "../../forms/model";

const audienceNames = {
  members: "Workspace members",
  guests: "Named guests",
  anonymous: "Anyone with the link",
} satisfies Record<FormAudience, string>;

export function DatabaseForms({ databaseId, fields }: { databaseId: string; fields: FieldDto[] }) {
  const path = `/api/databases/${databaseId}/forms`;
  const resource = useResource<SavedForm | null>(path);
  const [editing, setEditing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<unknown>();
  const saved = resource.data;

  async function save(draft: FormDraft) {
    await mutate(path, { ...draft, operationKey: operationKey(), expectedRevisionId: saved?.revisionId ?? null });
    await resource.reload();
    setNotice("Form published.");
  }

  async function close() {
    if (!saved) return;
    await mutate(`${path}/close`, { operationKey: operationKey(), expectedRevisionId: saved.revisionId });
    await resource.reload();
    setNotice("Form closed.");
  }

  async function copy(href: string) {
    setError(undefined);
    try {
      await navigator.clipboard.writeText(new URL(href, window.location.origin).href);
      setNotice("Form link copied.");
    } catch (cause) { setError(cause); }
  }

  return (
    <section className="record-templates" aria-label="Database forms">
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{errorMessage(error)}</p> : null}
      <RequestState loading={resource.loading} error={resource.error} retry={resource.reload}>
        {saved === null ? <div className="db-actions">
          <p className="muted">Collect responses in this database.</p>
          <button className="tool tool-primary" type="button" onClick={() => setEditing(true)}>Create form</button>
        </div> : null}
        {saved ? <div className="card db-form-card">
          <h3>{saved.title}</h3>
          <p className="muted">{saved.href ? audienceNames[saved.audience] : "Closed"}</p>
          <div className="db-actions">
            <button className="tool" type="button" onClick={() => setEditing(true)}>Edit form</button>
            {saved.href ? <>
              <a className="tool" href={saved.href} target="_blank" rel="noreferrer">Open form</a>
              <button className="tool" type="button" onClick={() => void copy(saved.href!)}>Copy link</button>
              <button className="tool" type="button" onClick={() => setClosing(true)}>Close form</button>
            </> : null}
          </div>
        </div> : null}
      </RequestState>
      {editing ? <FormBuilder fields={fields} saved={saved ?? undefined} onSave={save} onClose={() => setEditing(false)} /> : null}
      {closing ? <ActionDialog title="Close this form?" action="Close form" onSubmit={close} onClose={() => setClosing(false)}>
        <p>The link stops accepting responses. Existing records stay in the database.</p>
      </ActionDialog> : null}
    </section>
  );
}

function FormBuilder({ saved, fields, onSave, onClose }: {
  saved?: SavedForm;
  fields: FieldDto[];
  onSave: (draft: FormDraft) => Promise<void>;
  onClose: () => void;
}) {
  const [audience, setAudience] = useState<FormAudience>(saved?.audience ?? "members");
  const [questions, setQuestions] = useState(saved?.questions ?? []);
  const [fieldId, setFieldId] = useState("");
  const available = fields.filter(field => canMapFormField(field) && !questions.some(question => question.fieldId === field.id));

  function addQuestion() {
    const field = available.find(item => item.id === fieldId);
    if (!field) return;
    setQuestions([...questions, { fieldId: field.id, label: field.name, help: "", required: false, when: null }]);
    setFieldId("");
  }

  function removeQuestion(id: string) {
    setQuestions(questions.filter(question => question.fieldId !== id)
      .map(question => question.when?.fieldId === id ? { ...question, when: null } : question));
  }

  function updateQuestion(id: string, edit: Partial<FormQuestion>) {
    setQuestions(questions.map(question => question.fieldId === id ? { ...question, ...edit } : question));
  }

  async function submit(form: FormData) {
    const guestEmails = audience === "guests"
      ? String(form.get("guests") ?? "").split(/[\s,]+/).filter(Boolean)
      : [];
    await onSave({ title: String(form.get("title")), audience, guestEmails, questions });
  }

  return (
    <ActionDialog title={saved ? "Edit database form" : "Create database form"} action="Publish form" onClose={onClose} onSubmit={submit}>
      <label>Form title<input name="title" autoFocus required maxLength={200} defaultValue={saved?.title} /></label>
      <label>Who can respond
        <select value={audience} onChange={event => setAudience(event.target.value as FormAudience)}>
          {Object.entries(audienceNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {audience === "guests" ? <label>Guest email addresses
        <textarea name="guests" rows={3} required defaultValue={saved?.guestEmails.join("\n")} />
        <small>Enter one address per line. Each person needs an active Slate guest account.</small>
      </label> : null}
      <p className="muted">Every response includes a record name. Add questions for the fields you want to collect.</p>
      {questions.map((question, index) => {
        const field = fields.find(item => item.id === question.fieldId);
        const earlier = questions.slice(0, index).filter(item => fields.some(field => field.id === item.fieldId && canMapFormField(field) && field.type !== "multi-select"));
        const source = fields.find(field => field.id === question.when?.fieldId);
        const options = source ? formFieldOptions(source) : [];
        const update = (edit: Partial<FormQuestion>) => updateQuestion(question.fieldId, edit);
        return (
          <fieldset className="db-form-question" key={question.fieldId}>
            <legend>{field && canMapFormField(field) ? field.name : "Unavailable field"}</legend>
            <label>Question label<input required maxLength={200} value={question.label} onChange={event => update({ label: event.target.value })} /></label>
            <label>Help text<input maxLength={500} value={question.help} onChange={event => update({ help: event.target.value })} /></label>
            <label><input type="checkbox" checked={question.required} onChange={event => update({ required: event.target.checked })} /> Required answer</label>
            {earlier.length || question.when ? <label>Show when
              <select value={question.when?.fieldId ?? ""} onChange={event => update({ when: event.target.value ? { fieldId: event.target.value, equals: "" } : null })}>
                <option value="">Always</option>
                {earlier.map(item => <option key={item.fieldId} value={item.fieldId}>{item.label}</option>)}
              </select>
            </label> : null}
            {question.when ? <label>Answer equals
              {options.length ? <select required value={question.when.equals} onChange={event => update({ when: { fieldId: question.when!.fieldId, equals: event.target.value } })}>
                <option value="">Choose an answer</option>
                {options.map(option => <option key={option} value={option}>{source?.type === "checkbox" ? (option === "true" ? "Yes" : "No") : option}</option>)}
              </select> : <input required maxLength={500} type={source?.type === "date" ? "date" : "text"} value={question.when.equals} onChange={event => update({ when: { fieldId: question.when!.fieldId, equals: event.target.value } })} />}
            </label> : null}
            <button className="tool" type="button" onClick={() => removeQuestion(question.fieldId)}>Remove question</button>
          </fieldset>
        );
      })}
      {available.length && questions.length < 30 ? <div className="db-form-add-question">
        <label>Map a field
          <select value={fieldId} onChange={event => setFieldId(event.target.value)}>
            <option value="">Choose a field</option>
            {available.map(field => <option key={field.id} value={field.id}>{field.name}</option>)}
          </select>
        </label>
        <button className="tool" type="button" onClick={addQuestion} disabled={!fieldId}>Add question</button>
      </div> : null}
    </ActionDialog>
  );
}
