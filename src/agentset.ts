import { Agentset } from "agentset";
import nodeFetch from "node-fetch";
import { getAgentsetConfig } from "./config.js";
import { searchPassages, type SearchOptions, type SearchOutcome } from "./semantic.js";

let agentsetInstance: Agentset | null = null;
let namespaceId: string | null = null;
let tenantId: string | undefined = undefined;

/**
 * Initialize Agentset client with configuration
 */
function initializeAgentset(): void {
  if (agentsetInstance) {
    return;
  }

  const config = getAgentsetConfig();

  agentsetInstance = new Agentset({
    apiKey: config.apiKey,
    fetcher: (url, init) => {
      return nodeFetch(
        typeof url === "string"
          ? url
          : url instanceof URL
            ? url.toString()
            : url.url,
        init as any,
      ) as unknown as Promise<Response>;
    },
  });

  namespaceId = config.namespaceId;
  tenantId = config.tenantId;
}

/** Search the knowledge base through the Agentset SDK, for the Node server. */
export async function searchKnowledgeBase(
  query: string,
  options: SearchOptions = {},
): Promise<SearchOutcome> {
  initializeAgentset();
  if (!agentsetInstance || !namespaceId) {
    throw new Error("Agentset client not initialized");
  }
  const namespace = agentsetInstance.namespace(namespaceId);
  return searchPassages(query, options, (q, params) =>
    namespace.search(q, params, tenantId ? { tenantId } : undefined),
  );
}
