import { previewDocument } from "./preview-document";
import type { AppBindings } from "./types";
import { requireBindings } from "../platform/bindings.server";
import { publicDocumentLimit } from "./http-security";
import { isHonoRequest } from "./hono-paths";
import { operatorDocumentGate } from "./operator-document-gate";
import { configurationFailureResponse, runtimeConfigFor, assertStoredConfiguration } from "./runtime-gate";
import { lobbyResponse } from "../../base/runtime/lobby";
import { managedLobby } from "./managed-lobby";
import { companyContent, customerGuideHref } from "../features/workspace/company-first-run";
import { setupStateResponse } from "../../base/runtime/setup-state";
import { claimed, identity } from "../../identity";
import { slateDependencyResponse } from "../features/session/dependencies";
import { agentDoorPaths } from "../features/agent-door/paths";

let api: Promise<ReturnType<typeof import("./hono").createApi>> | undefined;
/** Assets have already answered before this application graph is loaded. */
export async function handleApplicationRequest(request: Request, bindings: AppBindings, execution: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const checkedBindings = requireBindings(bindings);

    // The agent door and signed Business settings answer their own paths before app routing (src/core/features/agent-door).
    if (agentDoorPaths.test(url.pathname)) {
      const door = await (await import("../features/agent-door/index.server")).agentDoorResponse(request, checkedBindings);
      if (door) return door;
    }

    if (isHonoRequest(url.pathname)) {
      api ??= import("./hono").then(module => module.createApi());
      return previewDocument(await (await api).fetch(request, checkedBindings, execution), checkedBindings);
    }

    let runtimeConfig;
    try {
      runtimeConfig = runtimeConfigFor(checkedBindings, url.hostname);
      await assertStoredConfiguration(checkedBindings);
    } catch (cause) {
      return configurationFailureResponse(cause);
    }

    const dependency = await slateDependencyResponse(request, checkedBindings.DB, runtimeConfig);
    if (dependency) return dependency;

    const limited=await publicDocumentLimit(request,checkedBindings.DB);
    if(limited)return limited;
    const installation = { DB: checkedBindings.DB, AUTH_ORIGIN: new URL(runtimeConfig.appUrl!).origin };
    const state = await setupStateResponse(request, installation, claimed);
    if (state) return state;
    const lobby = await lobbyResponse(request, installation, identity, claimed);
    if (lobby) {
      const companyInstallation = companyContent !== undefined && checkedBindings.RER_DEMO !== '1';
      const guide = lobby.status === 200 && lobby.body && checkedBindings.RER_DEMO !== '1'
        ? await customerGuideHref(checkedBindings.DB, runtimeConfig)
        : undefined;
      return previewDocument(await managedLobby(lobby, runtimeConfig, companyInstallation, guide), checkedBindings);
    }
    const gate = await operatorDocumentGate(request, url, checkedBindings, runtimeConfig);
    if (gate) return gate;

    return (await import("@tanstack/react-start/server-entry")).default.fetch(request);
}
