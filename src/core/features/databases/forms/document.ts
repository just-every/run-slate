import { html } from "../../publishing/html";
import { publicBrand, publicDocumentHeaders, publicDocumentShell } from "../../publishing/document-shell";
import { formFieldOptions, formLink } from "./model";
import type { resolveForm } from "./service";

type ResolvedForm = Awaited<ReturnType<typeof resolveForm>>;
type Question = ResolvedForm["questions"][number];

const header = `<header class="public-header"><div class="public-header-inner">${publicBrand}</div></header>`;
const styles = `<style>
.intake {max-width: 38rem; margin-inline: auto}
.intake form {display: grid; gap: 1.25rem}
.intake label {display: grid; gap: .4rem}
.intake :is(input,select,textarea) {font: inherit; color: inherit; width: 100%; padding: .65rem; border: 1px solid #858585; border-radius: .4rem; background: transparent}
.intake textarea {resize: vertical}
.intake small {display: block}
.intake button {justify-self: start; cursor: pointer}
.intake .trap {position: absolute; width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden}
</style>`;

function shell(title: string, content: string) {
  return publicDocumentShell({ title, header, metadata: styles, content: `<section class="intake"><h1 class="page-title">${html(title)}</h1>${content}</section>` });
}

function questionControl(question: Question, index: number, values: string[]) {
  const { field, required, help, label, sourceIndex, when } = question;
  const name = `answer-${index}`;
  const attributes = `name="${name}"${help ? ` aria-describedby="${name}-help"` : ""}${required ? " required" : ""}`;
  const options = formFieldOptions(field);
  const value = values[0] ?? "";
  let control: string;
  if (["select", "status", "multi-select", "checkbox"].includes(field.type)) {
    const multiple = field.type === "multi-select";
    control = `<select ${attributes}${multiple ? " multiple" : ""}>${multiple ? "" : '<option value="">Choose an answer</option>'}${options.map(option =>
      `<option value="${html(option)}"${values.includes(option) ? " selected" : ""}>${html(field.type === "checkbox" ? (option === "true" ? "Yes" : "No") : option)}</option>`,
    ).join("")}</select>`;
  } else if (field.type === "text") {
    control = `<textarea ${attributes} rows="3" maxlength="1000">${html(value)}</textarea>`;
  } else {
    const type = field.type === "phone" ? "tel" : ["number", "date", "url", "email"].includes(field.type) ? field.type : "text";
    control = `<input ${attributes} type="${type}"${type === "number" ? ' step="any"' : ' maxlength="1000"'} value="${html(value)}">`;
  }
  return `<div data-question${when ? ` data-source="${sourceIndex}" data-equals="${html(when.equals)}" hidden` : ""}>
    <label><span>${html(label)}${required ? " (required)" : ""}</span>${control}</label>
    ${help ? `<small id="${name}-help">${html(help)}</small>` : ""}
  </div>`;
}

const activation = `
const questions = Array.from(document.querySelectorAll('[data-question]'));
function updateQuestions() {
  for (const question of questions) {
    if (question.dataset.source === undefined) continue;
    const source = questions[Number(question.dataset.source)];
    const input = source.querySelector('input, select, textarea');
    const raw = input.tagName === 'SELECT' ? input.value : input.value.trim();
    const answer = raw && input.type === 'number' ? String(Number(raw)) : raw;
    question.hidden = source.hidden || answer !== question.dataset.equals;
    const field = question.querySelector('input, select, textarea');
    field.disabled = question.hidden;
  }
}
document.querySelector('form').addEventListener('input', updateQuestions);
updateQuestions();

const check = document.querySelector('[data-spam-check]');
if (check) {
  const form = document.querySelector('form');
  const status = document.querySelector('[data-spam-status]');
  const holder = document.querySelector('[data-spam-widget]');
  const submit = form.querySelector('[type="submit"]');
  check.addEventListener('click', () => {
    check.disabled = true;
    status.textContent = 'Loading the spam check…';
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    function failed() {
      status.textContent = 'The spam check could not load. Try again.';
      check.disabled = false;
      script.remove();
    }
    script.onerror = failed;
    script.onload = () => {
      try {
        window.turnstile.ready(() => {
          window.turnstile.render(holder, {
            sitekey: check.dataset.spamCheck,
            action: 'database_form',
            cData: check.dataset.formId,
            callback: () => { submit.disabled = false; status.textContent = 'Spam check complete.'; },
            'expired-callback': () => { submit.disabled = true; status.textContent = 'The spam check expired. Complete it again.'; },
            'error-callback': () => { submit.disabled = true; status.textContent = 'The spam check failed. Try again.'; },
          });
          check.hidden = true;
          status.textContent = '';
        });
      } catch { failed(); }
    };
    document.head.append(script);
  });
}
`;

export function renderForm(resolved: ResolvedForm, siteKey?: string, problem?: string, answers?: FormData) {
  const { form, questions, databaseRevisionId } = resolved;
  const nonce = crypto.randomUUID();
  const widget = siteKey ? `<button type="button" class="public-action" data-spam-check="${html(siteKey)}" data-form-id="${form.id}">Load spam check</button>
    <p data-spam-status aria-live="polite"></p><div data-spam-widget></div>` : "";
  const content = `${problem ? `<p role="alert">${html(problem)}</p>` : ""}
  <form method="post" action="${formLink(form.id)}">
    <input type="hidden" name="revision" value="${html(form.revision_id)}">
    <input type="hidden" name="schema" value="${html(databaseRevisionId)}">
    <input type="hidden" name="submission" value="${nonce}">
    <div class="trap" aria-hidden="true"><label>Leave this field blank<input name="website" tabindex="-1" autocomplete="off"></label></div>
    <label>Record name (required)<input name="record-name" maxlength="200" required value="${html(answers?.get("record-name"))}"></label>
    ${questions.map((question, index) => questionControl(question, index, answers?.getAll(`answer-${index}`).map(String) ?? [])).join("")}
    ${questions.some(question => question.when) || siteKey ? "<noscript><p>Enable JavaScript to complete this form.</p></noscript>" : ""}
    ${widget}
    <button class="public-action" type="submit"${siteKey ? " disabled" : ""}>Submit response</button>
  </form><script nonce="${nonce}">${activation}</script>`;
  const challenge = siteKey ? " https://challenges.cloudflare.com" : "";
  return {
    html: shell(form.title, content),
    headers: {
      ...formHeaders,
      "Content-Security-Policy": `default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'${challenge}; frame-src 'self'${challenge}; connect-src 'self'${challenge}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    },
  };
}

// A same-origin form navigation must retain its Origin for Slate's CSRF guard.
export const formHeaders = { ...publicDocumentHeaders, "Referrer-Policy": "same-origin", "X-Robots-Tag": "noindex, nofollow" };
export const unavailableFormDocument = () => shell("Form unavailable",
  '<p>Ask the database manager for a current form link. If the form requires an account, sign in and reopen your link.</p><a class="public-action" href="/signin">Sign in to Slate</a>');
export const submittedFormDocument = () => shell("Response received", "<p>Your response was sent.</p>");
