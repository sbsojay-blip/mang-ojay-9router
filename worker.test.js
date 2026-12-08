import assert from "node:assert/strict";
import test from "node:test";
import worker from "./worker.js";

const ENV = {
  ROUTER_API_KEY: "test-router-key",
  GROQ_API_KEY: "test-groq-key",
  GEMINI_API_KEY: "test-gemini-key",
  OPENROUTER_API_KEY: "test-openrouter-key",
  OPENROUTER_HTTP_REFERER: "https://example.invalid/mang-ojay",
  OPENROUTER_X_TITLE: "Mang Ojay Router Test",
};

function request(path, { method = "GET", body, headers = {}, auth = true } = {}) {
  return new Request(`https://router.example${path}`, {
    method,
    headers: {
      ...(auth ? { Authorization: `Bearer ${ENV.ROUTER_API_KEY}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function withFetch(mock, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) });
    return mock(calls.length, url, init);
  };
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

test("GET /health is public", async () => {
  const response = await worker.fetch(request("/health", { auth: false }), ENV);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: "mang-ojay-router" });
});

test("GET /v1/models requires bearer auth", async () => {
  const response = await worker.fetch(request("/v1/models", { auth: false }), ENV);
  assert.equal(response.status, 401);
});

test("POST /v1/chat/completions requires bearer auth", async () => {
  const response = await worker.fetch(
    request("/v1/chat/completions", {
      method: "POST",
      auth: false,
      body: { model: "auto", messages: [{ role: "user", content: "halo" }] },
    }),
    ENV,
  );
  assert.equal(response.status, 401);
});

test("GET /v1/models lists logical models", async () => {
  const response = await worker.fetch(request("/v1/models"), ENV);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(
    data.data.map((model) => model.id),
    ["auto", "groq", "gemini", "openrouter"],
  );
});

test("auto routes to Groq first and preserves request fields", async () => {
  await withFetch(
    () => jsonResponse({ id: "groq-ok", choices: [] }),
    async (calls) => {
      const response = await worker.fetch(
        request("/v1/chat/completions", {
          method: "POST",
          body: {
            model: "auto",
            messages: [{ role: "user", content: "halo" }],
            temperature: 0.2,
            max_tokens: 32,
          },
        }),
        ENV,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("X-Router-Provider"), "groq");
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "https://api.groq.com/openai/v1/chat/completions");
      assert.equal(calls[0].body.model, "openai/gpt-oss-20b");
      assert.equal(calls[0].body.temperature, 0.2);
      assert.equal(calls[0].body.max_tokens, 32);
      assert.equal(calls[0].init.headers.Authorization, "Bearer test-groq-key");
    },
  );
});

test("auto falls back from Groq 429 to Gemini", async () => {
  await withFetch(
    (attempt) =>
      attempt === 1
        ? jsonResponse({ error: { message: "rate limited" } }, 429)
        : jsonResponse({ id: "gemini-ok", choices: [] }),
    async (calls) => {
      const response = await worker.fetch(
        request("/v1/chat/completions", {
          method: "POST",
          body: { messages: [{ role: "user", content: "halo" }] },
        }),
        ENV,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("X-Router-Provider"), "gemini");
      assert.equal(calls.length, 2);
      assert.equal(
        calls[1].url,
        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      );
      assert.equal(calls[1].body.model, "models/gemini-3.5-flash-lite");
    },
  );
});

test("auto falls back on Groq 401 to Gemini", async () => {
  let call=0;
  await withFetch(
    () => (++call===1 ? jsonResponse({ error: { message: "bad key" } }, 401) : jsonResponse({ id: "gemini-ok", choices: [] })),
    async (calls) => {
      const response = await worker.fetch(
        request("/v1/chat/completions", {
          method: "POST",
          body: { model: "auto", messages: [{ role: "user", content: "halo" }] },
        }),
        ENV,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("X-Router-Provider"), "gemini");
      assert.equal(calls.length, 2);
    },
  );
});

test("forced provider with explicit model preserves slashes and OpenRouter headers", async () => {
  await withFetch(
    () => jsonResponse({ id: "openrouter-ok", choices: [] }),
    async (calls) => {
      const response = await worker.fetch(
        request("/v1/chat/completions", {
          method: "POST",
          body: {
            model: "openrouter:vendor/model-name:free",
            messages: [{ role: "user", content: "halo" }],
          },
        }),
        ENV,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("X-Router-Provider"), "openrouter");
      assert.equal(calls.length, 1);
      assert.equal(calls[0].body.model, "vendor/model-name:free");
      assert.equal(calls[0].init.headers["HTTP-Referer"], ENV.OPENROUTER_HTTP_REFERER);
      assert.equal(calls[0].init.headers["X-Title"], ENV.OPENROUTER_X_TITLE);
    },
  );
});

test("missing provider keys return 503 for auto and forced routes", async () => {
  const env = { ROUTER_API_KEY: ENV.ROUTER_API_KEY };
  for (const model of ["auto", "gemini"]) {
    const response = await worker.fetch(
      request("/v1/chat/completions", {
        method: "POST",
        body: { model, messages: [{ role: "user", content: "halo" }] },
      }),
      env,
    );
    assert.equal(response.status, 503);
    const data = await response.json();
    assert.match(data.error.message, /No AI provider is configured/);
  }
});

test("invalid JSON returns 400", async () => {
  const response = await worker.fetch(
    request("/v1/chat/completions", { method: "POST", body: "{not-json" }),
    ENV,
  );
  assert.equal(response.status, 400);
});

test("non-JSON content type is rejected", async () => {
  const response = await worker.fetch(
    request("/v1/chat/completions", {
      method: "POST",
      body: "halo",
      headers: { "Content-Type": "text/plain" },
    }),
    ENV,
  );
  assert.equal(response.status, 415);
});

test("streaming success passes upstream body through", async () => {
  await withFetch(
    () =>
      new Response("data: {\"choices\":[]}\n\ndata: [DONE]\n\n", {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    async () => {
      const response = await worker.fetch(
        request("/v1/chat/completions", {
          method: "POST",
          body: {
            model: "groq",
            stream: true,
            messages: [{ role: "user", content: "halo" }],
          },
        }),
        ENV,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Content-Type"), "text/event-stream");
      assert.match(await response.text(), /\[DONE\]/);
    },
  );
});
