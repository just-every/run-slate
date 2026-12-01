import { registerAutomationActivity } from "./activity";
import { parseInput } from "../databases/validation";
import { automationId, ruleInput } from "./validation";
import { Hono } from "hono";
import type { AppEnvironment } from "../../app/types";
import { featureContext } from "../../app/feature-context";
import { listRules, saveRule, runLog } from "./service";
import { requireStepUp } from "../session/step-up";
import { receiveWebhook, webhookCredentials, webhookSourcePages } from "./webhooks";
export function createAutomationRoutes() {
  registerAutomationActivity();
  const r = new Hono<AppEnvironment>();
  r.get("/", async (c) => c.json(await listRules(featureContext(c))));
  r.post("/", async (c) => {
    const input = parseInput(ruleInput, await c.req.json());
    if (input.trigger.event === "webhook") await requireStepUp(c, "credentials:mint");
    return c.json(await saveRule(featureContext(c), input), 201);
  });
  r.post("/webhooks/:id", c => receiveWebhook(c, c.req.param("id")));
  r.get("/sources/:id/webhook-pages", c => webhookSourcePages(c, parseInput(automationId, c.req.param("id"))));
  r.post("/:id/webhook-credentials", c => webhookCredentials(c, c.req.param("id")));
  r.get("/:id/runs", async (c) =>
    c.json(await runLog(featureContext(c), c.req.param("id"))),
  );
  return r;
}
