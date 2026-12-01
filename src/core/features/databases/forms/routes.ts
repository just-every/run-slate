import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { enforceRateLimit } from "../../../app/http-security";
import { ApiProblem } from "../../../app/problems";
import type { AppBindings, AppEnvironment } from "../../../app/types";
import { formHeaders, renderForm, submittedFormDocument, unavailableFormDocument } from "./document";
import { formLink } from "./model";
import { resolveForm, submitForm } from "./service";

function resolve(c: Context<AppEnvironment>, id: string) {
  return resolveForm({
    db: c.env.DB, files: c.env.FILES, jobs: c.env.JOBS, now: new Date().toISOString(),
    localDevelopment: c.get("runtimeConfig").localDevelopment,
    preview: c.get("runtimeConfig").preview || c.env.RER_DEMO === "1",
  }, id, c.get("member"));
}

function turnstileConfig(env: AppBindings) {
  const siteKey = env.TURNSTILE_SITE_KEY?.trim();
  const secret = env.TURNSTILE_SECRET_KEY?.trim();
  if (!siteKey && !secret) return undefined;
  if (!siteKey || !secret) throw new ApiProblem(503, "SPAM_CHECK_UNAVAILABLE", "The spam check is temporarily unavailable.");
  return { siteKey, secret };
}

async function verifyTurnstile(c: Context<AppEnvironment>, secret: string, formId: string, token: FormDataEntryValue | null) {
  const refused = () => new ApiProblem(400, "SPAM_CHECK_REQUIRED", "Complete the spam check and send your response again.");
  if (typeof token !== "string" || !token || token.length > 2048) throw refused();
  const body = new URLSearchParams({ secret, response: token });
  const ip = c.req.header("cf-connecting-ip");
  if (ip) body.set("remoteip", ip);
  let verdict: { success?: boolean; hostname?: string; action?: string; cdata?: string };
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST", body, signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Turnstile verification failed");
    verdict = await response.json<typeof verdict>();
  } catch {
    throw new ApiProblem(503, "SPAM_CHECK_UNAVAILABLE", "The spam check is temporarily unavailable.");
  }
  if (verdict?.success !== true || verdict.hostname !== new URL(c.req.url).hostname || verdict.action !== "database_form" || verdict.cdata !== formId) {
    throw refused();
  }
}

export function createPublicFormRoutes() {
  const router = new Hono<AppEnvironment>();
  router.onError((error, c) => {
    if (error instanceof ApiProblem && (error.status === 404 || error.status === 401)) {
      return c.html(unavailableFormDocument(), 404, formHeaders);
    }
    throw error;
  });
  router.get("/:id", async c => {
    const resolved = await resolve(c, c.req.param("id"));
    const config = resolved.form.audience === "anonymous" ? turnstileConfig(c.env) : undefined;
    if (c.req.query("submitted") === "1") return c.html(submittedFormDocument(), 200, formHeaders);
    const document = renderForm(resolved, config?.siteKey);
    return c.html(document.html, 200, document.headers);
  });
  router.post("/:id", bodyLimit({ maxSize: 512 * 1024 }), async c => {
    const id = c.req.param("id");
    const resolved = await resolve(c, id);
    const anonymous = resolved.form.audience === "anonymous";
    if (anonymous) await enforceRateLimit(c, `database-form:${id}`, 10);
    if (c.req.header("content-type")?.split(";")[0]?.trim() !== "application/x-www-form-urlencoded") {
      throw new ApiProblem(400, "INVALID_FORM", "Send this response from the form page.");
    }
    const body = await c.req.formData();
    if (body.getAll("website").some(Boolean)) throw new ApiProblem(400, "SPAM_DETECTED", "The response could not be accepted.");
    const config = anonymous ? turnstileConfig(c.env) : undefined;
    try {
      if (config) await verifyTurnstile(c, config.secret, id, body.get("cf-turnstile-response"));
      await submitForm(resolved, body);
    } catch (error) {
      if (!(error instanceof ApiProblem) || ![400, 409, 503].includes(error.status)) throw error;
      const current = await resolve(c, id);
      const currentConfig = current.form.audience === "anonymous" ? turnstileConfig(c.env) : undefined;
      const changed = current.form.revision_id !== resolved.form.revision_id
        || current.databaseRevisionId !== resolved.databaseRevisionId;
      const document = renderForm(current, currentConfig?.siteKey, error.message, changed || error.status === 409 ? undefined : body);
      return c.html(document.html, error.status as 400 | 409 | 503, document.headers);
    }
    return c.redirect(`${formLink(id)}?submitted=1`, 303);
  });
  return router;
}
