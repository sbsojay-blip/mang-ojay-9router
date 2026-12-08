// Mang Ojay Router — a small OpenAI-compatible AI router for Cloudflare Workers.
//
// Secrets (set in Cloudflare, never in this file):
//   ROUTER_API_KEY, GROQ_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY
// Optional variables:
//   GROQ_MODEL, GEMINI_MODEL, OPENROUTER_MODEL,
//   OPENROUTER_HTTP_REFERER, OPENROUTER_X_TITLE
//
// Gemini note: Google's OpenAI-compatible endpoint expects the model id as
// configured here. The default below keeps the "models/..." form used by the
// Gemini API; if Google changes/accepts a different id for your account, set
// GEMINI_MODEL in Cloudflare instead of editing code.

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB
const SERVICE = "mang-ojay-router";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Expose-Headers": "X-Router-Provider",
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function errorJson(message, status, type = "router_error") {
  return json({ error: { message, type, code: status } }, status);
}

// Constant-time-ish comparison: always scans the longer input so the loop
// does not short-circuit on the first differing character.
function safeEqual(a, b) {
  const left = new TextEncoder().encode(String(a ?? ""));
  const right = new TextEncoder().encode(String(b ?? ""));
  const length = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < length; i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

function isAuthorized(request, env) {
  if (!env.ROUTER_API_KEY) return false;
  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return Boolean(match && safeEqual(match[1], env.ROUTER_API_KEY));
}

function providers(env) {
  return {
    groq: {
      name: "groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      apiKey: env.GROQ_API_KEY,
      model: env.GROQ_MODEL || "openai/gpt-oss-20b",
      headers: {},
    },
    gemini: {
      name: "gemini",
      url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL || "models/gemini-3.5-flash-lite",
      headers: {},
    },
    openrouter: {
      name: "openrouter",
      url: "https://openrouter.ai/api/v1/chat/completions",
      apiKey: env.OPENROUTER_API_KEY,
      model: env.OPENROUTER_MODEL || "openrouter/free",
      headers: {
        ...(env.OPENROUTER_HTTP_REFERER
          ? { "HTTP-Referer": env.OPENROUTER_HTTP_REFERER }
          : {}),
        "X-Title": env.OPENROUTER_X_TITLE || "Mang Ojay Router",
      },
    },
  };
}

function parseRoute(model) {
  if (model === undefined || model === null || model === "" || model === "auto") {
    return { chain: ["groq", "gemini", "openrouter"], explicitModel: null };
  }
  if (typeof model !== "string") return null;

  const separator = model.indexOf(":");
  if (separator > 0) {
    const provider = model.slice(0, separator);
    const explicitModel = model.slice(separator + 1); // preserve slashes in id
    if (["groq", "gemini", "openrouter"].includes(provider) && explicitModel) {
      return { chain: [provider], explicitModel };
    }
    return null;
  }

  if (["groq", "gemini", "openrouter"].includes(model)) {
    return { chain: [model], explicitModel: null };
  }
  return null;
}

function upstreamResponse(response, providerName) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
  headers.set("X-Router-Provider", providerName);
  // For stream:true this passes the upstream body through untouched. Fallback
  // is only attempted before a successful response is returned here.
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function handleChat(request, env) {
  if (!env.ROUTER_API_KEY) {
    return errorJson("Router is not configured.", 503, "configuration_error");
  }
  if (!isAuthorized(request, env)) {
    return errorJson("Unauthorized.", 401, "authentication_error");
  }

  const contentType = request.headers.get("Content-Type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return errorJson("Content-Type must be application/json.", 415, "invalid_request_error");
  }

  const declaredLength = Number(request.headers.get("Content-Length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return errorJson("Request body is too large.", 413, "invalid_request_error");
  }

  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
    return errorJson("Request body is too large.", 413, "invalid_request_error");
  }

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return errorJson("Request body must be valid JSON.", 400, "invalid_request_error");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return errorJson("Request body must be a JSON object.", 400, "invalid_request_error");
  }

  const route = parseRoute(body.model);
  if (!route) {
    return errorJson(
      "Unsupported model. Use auto, groq, gemini, openrouter, or provider:model-id.",
      400,
      "invalid_request_error",
    );
  }

  const configured = providers(env);
  const attempts = route.chain
    .map((name) => configured[name])
    .filter((provider) => provider.apiKey);

  if (attempts.length === 0) {
    return errorJson("No AI provider is configured.", 503, "configuration_error");
  }

  for (let index = 0; index < attempts.length; index += 1) {
    const provider = attempts[index];
    const isLast = index === attempts.length - 1;
    const upstreamBody = {
      ...body, // preserve messages, temperature, tools, stream, etc.
      model: route.explicitModel || provider.model,
    };

    let response;
    try {
      response = await fetch(provider.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${provider.apiKey}`,
          ...provider.headers,
        },
        body: JSON.stringify(upstreamBody),
      });
    } catch {
      if (!isLast) continue; // network error: try next provider
      return errorJson("Upstream provider is unreachable.", 502, "upstream_error");
    }

    const fallbackStatus =
      response.status === 401 ||
      response.status === 403 ||
      response.status === 404 ||
      response.status === 429 ||
      response.status >= 500;
    if (!response.ok && fallbackStatus && !isLast) {
      await response.body?.cancel().catch(() => {});
      continue;
    }

    // Success, or a non-fallback error such as 400, or the last provider's
    // fallback-eligible error: return it as-is.
    return upstreamResponse(response, provider.name);
  }

  return errorJson("No AI provider is available.", 503, "configuration_error");
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === "/health") {
      if (request.method !== "GET") return errorJson("Method not allowed.", 405);
      return json({ ok: true, service: SERVICE });
    }

    if (url.pathname === "/v1/models") {
      if (request.method !== "GET") return errorJson("Method not allowed.", 405);
      if (!env.ROUTER_API_KEY) {
        return errorJson("Router is not configured.", 503, "configuration_error");
      }
      if (!isAuthorized(request, env)) {
        return errorJson("Unauthorized.", 401, "authentication_error");
      }
      return json({
        object: "list",
        data: ["auto", "groq", "gemini", "openrouter"].map((id) => ({
          id,
          object: "model",
          created: 0,
          owned_by: SERVICE,
        })),
      });
    }

    if (url.pathname === "/v1/chat/completions") {
      if (request.method !== "POST") return errorJson("Method not allowed.", 405);
      return handleChat(request, env);
    }

    return errorJson("Not found.", 404, "invalid_request_error");
  },
};
