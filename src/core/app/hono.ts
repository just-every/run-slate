import { scimError } from '../features/scim/protocol';
import { createScimRoutes, createScimAdminRoutes } from '../features/scim/routes';
import { createAuditRoutes } from '../features/activity/audit-routes';
import { createWebhookRoutes } from '../features/webhooks/routes';
import { createPublicApiRoutes, createTokenAdministrationRoutes, publicError } from '../features/public-api/routes';
import { healthResponse } from "./health-response";
import {editorConfig} from "./editor-config";
import { assertRequestOrigin, enforceRateLimit } from "./http-security";
import { ApiProblem } from "./problems";
import { invalidateContentRooms } from "../features/collaboration/invalidation";
import { authenticateExternalAgent } from "../features/external-agent/credentials";
import { ZodError } from "zod";
import { Hono } from "hono";
import { createSessionRoutes, createSessionService } from "../features/session";
import { sessionOptions } from "../features/session/service";
import { actorFence, guard } from "../features/session/native/store";
import { SESSION_AUTH_PATHS } from "../features/session/paths";
import { RuntimeConfigurationError } from "../platform/config/runtime";
import { error } from "../shared/errors";
import { mountFeatures } from "./mount-features";
import { runtimeConfigFor, assertStoredConfiguration } from "./runtime-gate";
import type { AppEnvironment } from "./types";

export { isHonoRequest } from "./hono-paths";

/** `/api/` members that answer without a native session. Everything else does not. */
const publicApiPaths = new Set(["/api/auth/saml/public", "/api/auth/capabilities", "/api/auth/logout", "/api/auth/magic", "/api/auth/magic/status", "/api/auth/magic/accept", "/api/auth/invitation/accept", "/api/auth/identity/callback"]);

export function createApi() {
  const app = new Hono<AppEnvironment>()
    .use("*", async (context, next) => {
      context.set("runtimeConfig", runtimeConfigFor(context.env, new URL(context.req.url).hostname));
      if(new URL(context.req.url).pathname!=="/health")await assertStoredConfiguration(context.env);
      assertRequestOrigin(context);
      if(!['GET','HEAD','OPTIONS'].includes(context.req.method)&&context.req.header('content-type')?.includes('application/json')) {
        // A clone, so Base operator-auth's own routes can still read the body (the owner claim posts JSON).
        try { await context.req.raw.clone().json(); } catch { throw new ApiProblem(400,'INVALID_REQUEST','The request must contain valid JSON.'); }
      }
      context.header('X-Content-Type-Options','nosniff');
      context.header('Referrer-Policy','same-origin');
      context.header('Cache-Control','no-store');
      const path=new URL(context.req.url).pathname;
      if(path.startsWith('/api/auth/')||SESSION_AUTH_PATHS.has(path)) await enforceRateLimit(context,'auth',120);
      else if(path.startsWith('/p/')) await enforceRateLimit(context,'public-page',120);
      await next();
      if(!['GET','HEAD','OPTIONS'].includes(context.req.method)&&context.res.ok&&(path==='/api/auth/logout'||path==='/auth/signout'||/^\/api\/(sharing|groups|members|workspace)(?:\/|$)/.test(path))) await invalidateContentRooms(context.env);
    })
    .route("/api/v1", createPublicApiRoutes())
    .route("/scim/v2", createScimRoutes())
    // BASE-ACCESS-002: a protected API namespace authenticates before route
    // matching, so an anonymous unknown member keeps the native 401 and only a
    // valid session reaches the Hono 404.
    .use("/api/*", async (context, next) => {
      const options = sessionOptions(context.get("runtimeConfig"));
      const current = await createSessionService(context.env.DB, options).current(context.req.raw);
      if (current) {
        context.set("sessionId", current.session.id);
        context.set("nativeSessionGuard", () => guard(context.env.DB, actorFence(current.session, Date.now(), options.identityEnabled)));
      }
      let member = current?.member ?? null;
      const pathname=new URL(context.req.url).pathname;
      if(!member&&(pathname==="/api/agent"||pathname.startsWith("/api/agent/")))member=await authenticateExternalAgent(context.env.DB,context.req.raw.headers);
      if (member) { context.set("member", member); await enforceRateLimit(context,`operator:${member.id}`,600); }
      if (!member && !publicApiPaths.has(new URL(context.req.url).pathname)) {
        return context.json(error("UNAUTHENTICATED", "A valid session is required."), 401);
      }
      await next();
    })
    .use('/p/*',async(context,next)=>{const member=await createSessionService(context.env.DB,sessionOptions(context.get('runtimeConfig'))).authenticate(context.req.raw);if(member)context.set('member',member);await next();})
    .get("/health", (context) => healthResponse(context.req.raw, context.env, context.executionCtx))
    .route("/", createSessionRoutes())
    .route("/api/developer/scim", createScimAdminRoutes())
    .route("/api/developer/tokens", createTokenAdministrationRoutes())
    .route("/api/developer/webhooks", createWebhookRoutes())
    .route("/api/activity", createAuditRoutes())
;

  app.get('/api/editor/config', context => {
    if (context.get('member')?.role !== 'owner') return context.json(error('FORBIDDEN', 'Workspace owner authority is required.'), 403);
    const config = editorConfig(context.env);
    if (!config) return context.json(error('EDITOR_DISABLED', 'The editor is not configured for this installation.'), 503);
    return context.json({config, expiresAt: Date.now() + 30_000});
  });
  mountFeatures(app);

  app.notFound((context) => context.json(error("NOT_FOUND", "Not found."), 404));

  app.onError((cause, context) => {
    if(new URL(context.req.url).pathname.startsWith("/scim/v2"))return scimError(context,cause);
    if(new URL(context.req.url).pathname.startsWith("/api/v1"))return publicError(context,cause);
    if (String(cause).includes('SAML_BREAK_GLASS_OWNER_REQUIRED')) return context.json(error('SAML_BREAK_GLASS_OWNER_REQUIRED','Choose another emergency access owner in SAML settings before removing or changing this owner.'),409);
    if (cause instanceof ZodError) return context.json(error("INVALID_REQUEST","The request is invalid."),400);
    if (cause instanceof ApiProblem) return context.json({code:cause.code,message:cause.message,...(cause.details===undefined?{}:{details:cause.details})},cause.status);
    if (cause instanceof RuntimeConfigurationError) {
      return context.json(error("CONFIGURATION_INVALID", cause.message), 503);
    }
    console.error("Slate request failed with an internal error.");
    return context.json(error("INTERNAL_ERROR", "Slate could not complete that request."), 500);
  });

  return app;
}

export type AppType = ReturnType<typeof createApi>;
