export function lunaToolEndpoint(url, model, bound, route) {
  const base = url.href.replace(/\/+$/, "");
  return bound && url.protocol === "https:" && model === "gpt-6-luna" && route?.replace(/\/+$/, "") === base
    ? base + "/chat/completions" : null;
}

// Only called for the explicitly bound company chat-completions endpoint.
export async function lunaToolRequest(request) {
  if (request.method !== "POST" || !request.headers.get("content-type")?.includes("application/json")) return request;
  const body = await request.clone().json();
  if (body?.model !== "gpt-6-luna" || body.tool_choice === "none" ||
      !Array.isArray(body.tools) || !body.tools.some(tool => tool?.type === "function") ||
      body.reasoning_effort === "none") return request;

  const headers = new Headers(request.headers);
  headers.delete("content-length");
  return new Request(request, {headers, body: JSON.stringify({...body, reasoning_effort:"none"})});
}
