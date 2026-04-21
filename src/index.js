#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod/v4";

const API_VERSION = "v0";
const BASE_URL = `https://kagi.com/api/${API_VERSION}`;
const SEARCH_TIMEOUT_MS = 10_000;
const SUMMARIZER_TIMEOUT_MS = 60_000;
const SUMMARIZER_ENGINES = ["cecil", "agnes", "muriel"];

const LENS_TO_API = {
  academic: 0,
  forums: 1,
  pdfs: 2,
  programming: 3,
  news_360: 4,
  small_web: 5,
  cyber_security: 6,
  fediverse_forums: 7,
  jobs: 8,
  usenet_archive: 9,
  kagi_documentation: 10,
  recipes: 11,
};

const ORDER_BY_TO_API = {
  relevance: 1,
  recency: 2,
  website: 3,
  ad_trackers: 4,
};

const DATE_RANGE_TO_API = {
  "24h": 1,
  week: 2,
  month: 3,
  year: 4,
};

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD date format");

const searchQuerySchema = z.object({
  q: z.string().min(1).describe("Search query string, including Kagi query syntax like quotes, OR, site:, and -term."),
  lens: z
    .enum([
      "academic",
      "forums",
      "pdfs",
      "programming",
      "news_360",
      "small_web",
      "cyber_security",
      "fediverse_forums",
      "jobs",
      "usenet_archive",
      "kagi_documentation",
      "recipes",
    ])
    .optional()
    .describe("Optional search lens."),
  region: z
    .union([z.string().min(1), z.literal(false)])
    .optional()
    .describe("Optional region code, or false to explicitly disable region filtering."),
  order_by: z
    .enum(["relevance", "recency", "website", "ad_trackers"])
    .optional()
    .describe("Optional sort dimension."),
  order: z
    .enum(["asc", "desc"])
    .optional()
    .describe("Optional sort direction."),
  date_range: z
    .enum(["24h", "week", "month", "year"])
    .optional()
    .describe("Optional relative date range shortcut."),
  page: z.number().int().min(1).optional().describe("Optional 1-based results page number."),
  from_date: dateSchema.optional().describe("Optional lower date bound in YYYY-MM-DD format."),
  to_date: dateSchema.optional().describe("Optional upper date bound in YYYY-MM-DD format."),
  personalized: z
    .boolean()
    .optional()
    .describe("Whether to apply Kagi personalization for this query."),
  verbatim: z.boolean().optional().describe("Whether to use verbatim search matching."),
}).strict();

function getApiKey() {
  const apiKey = process.env.KAGI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "No API key provided. Please provide one or set the KAGI_API_KEY environment variable.",
    );
  }

  return apiKey;
}

async function fetchKagiJson(path, params, timeoutMs = SEARCH_TIMEOUT_MS) {
  const url = new URL(`${BASE_URL}${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bot ${getApiKey()}`,
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Kagi API request failed with ${response.status} ${response.statusText}: ${body}`);
    }

    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

function buildSearchParams(query) {
  const params = {
    q: query.q,
    limit: 10,
  };

  if (query.lens) {
    params.l = LENS_TO_API[query.lens];
  }

  if (query.region !== undefined) {
    params.r = query.region === false ? "no_region" : query.region;
  }

  if (query.order_by) {
    params.order = ORDER_BY_TO_API[query.order_by];
  }

  if (query.order) {
    params.dir = query.order;
  }

  if (query.date_range) {
    params.dr = DATE_RANGE_TO_API[query.date_range];
  }

  if (query.page) {
    params.batch = query.page;
  }

  if (query.from_date) {
    params.from_date = query.from_date;
  }

  if (query.to_date) {
    params.to_date = query.to_date;
  }

  if (query.personalized !== undefined) {
    params.personalized = query.personalized ? 1 : 0;
  }

  if (query.verbatim !== undefined) {
    params.verbatim = query.verbatim ? 1 : 0;
  }

  return params;
}

function formatSearchResults(queries, responses) {
  const renderedQueries = [];
  let resultNumber = 1;

  for (const [index, query] of queries.entries()) {
    const response = responses[index];
    const error = response?.error;

    if (error) {
      renderedQueries.push(`-----\nResults for search query "${query.q}":\n-----\nERROR: ${JSON.stringify(error)}`);
      continue;
    }

    const results = Array.isArray(response?.data)
      ? response.data.filter((item) => item?.t === 0)
      : [];

    const renderedResults = results.map((result) => {
      const currentNumber = resultNumber;
      resultNumber += 1;

      return [
        `${currentNumber}: ${result.title ?? "Not Available"}`,
        result.url ?? "Not Available",
        `Published Date: ${result.published ?? "Not Available"}`,
        result.snippet ?? "Not Available",
      ].join("\n");
    });

    renderedQueries.push(
      `-----\nResults for search query "${query.q}":\n-----\n${renderedResults.length > 0 ? renderedResults.join("\n\n") : "No results found."}`,
    );
  }

  return renderedQueries.join("\n\n");
}

async function runSearch(queries) {
  const responses = await Promise.all(
    queries.map(async (query) => {
      return fetchKagiJson("/search", buildSearchParams(query), SEARCH_TIMEOUT_MS);
    }),
  );

  return formatSearchResults(queries, responses);
}

async function runSummarizer({ url, engine, summary_type, target_language }) {
  const response = await fetchKagiJson(
    "/summarize",
    {
      url,
      engine,
      summary_type,
      target_language,
    },
    SUMMARIZER_TIMEOUT_MS,
  );

  if (response?.error) {
    throw new Error(JSON.stringify(response.error));
  }

  return response?.data?.output ?? "";
}

function textResult(result) {
  return {
    content: [{ type: "text", text: result }],
    structuredContent: { result },
  };
}

function createServer() {
  const server = new McpServer({
    name: "kagimcp-node",
    version: "0.1.0",
  });

  server.registerTool(
    "kagi_search_fetch",
    {
      title: "Kagi Search Fetch",
      description:
        "Fetch web results from the Kagi Search API. Each query can include structured Kagi search options like lens, region, sorting, and date filters. Results from all queries are numbered continuously.",
      inputSchema: {
        queries: z
          .array(searchQuerySchema)
          .min(1)
          .describe("One or more Kagi search requests with optional per-query filters and sort settings."),
      },
      outputSchema: {
        result: z.string(),
      },
    },
    async ({ queries }) => {
      if (!queries.length) {
        throw new Error("Search called with no queries.");
      }

      try {
        const result = await runSearch(queries);
        return textResult(result);
      } catch (error) {
        throw new Error(
          `Error calling Kagi Search API (Currently in beta, make sure you have been granted access. Can be granted by emailing support@kagi.com): ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  );

  server.registerTool(
    "kagi_summarizer",
    {
      title: "Kagi Summarizer",
      description:
        "Summarize content from a URL using the Kagi Summarizer API. The summarizer can summarize webpages, videos, audio, and other supported documents.",
      inputSchema: {
        url: z.string().url().describe("A URL to a document to summarize."),
        engine: z
          .enum(SUMMARIZER_ENGINES)
          .default("muriel")
          .describe("Summarization engine. Use cecil for fast friendly summaries, agnes for formal technical summaries, or muriel for highest quality summaries."),
        summary_type: z
          .enum(["summary", "takeaway"])
          .default("summary")
          .describe("Type of summary to produce. Use summary for prose or takeaway for bullet points."),
        target_language: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Desired output language using language codes such as EN."),
      },
      outputSchema: {
        result: z.string(),
      },
    },
    async ({ url, engine = "muriel", summary_type = "summary", target_language }) => {
      if (!url) {
        throw new Error("Summarizer called with no URL.");
      }

      const result = await runSummarizer({ url, engine, summary_type, target_language });
      return textResult(result);
    },
  );

  return server;
}

async function startStdioServer() {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function startHttpServer({ host, port }) {
  const app = createMcpExpressApp({ host });
  const transports = new Map();

  app.post("/mcp", async (req, res) => {
    try {
      const sessionIdHeader = req.headers["mcp-session-id"];
      const sessionId = typeof sessionIdHeader === "string" ? sessionIdHeader : undefined;
      let transport = sessionId ? transports.get(sessionId) : undefined;

      if (!transport) {
        if (sessionId || !isInitializeRequest(req.body)) {
          res.status(400).json({
            jsonrpc: "2.0",
            error: {
              code: -32000,
              message: "Bad Request: No valid session ID provided",
            },
            id: null,
          });
          return;
        }

        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (newSessionId) => {
            transports.set(newSessionId, transport);
          },
        });

        const server = createServer();
        await server.connect(transport);
      }

      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : "Internal server error",
          },
          id: null,
        });
      }
    }
  });

  app.get("/mcp", async (req, res) => {
    const sessionId = req.headers["mcp-session-id"];
    const transport = typeof sessionId === "string" ? transports.get(sessionId) : undefined;

    if (!transport) {
      res.status(400).send("Invalid or missing session ID");
      return;
    }

    await transport.handleRequest(req, res);
  });

  const httpServer = app.listen(port, host, (error) => {
    if (error) {
      throw error;
    }
    console.error(`Kagi MCP Node server listening on http://${host}:${port}/mcp`);
  });

  const shutdown = async () => {
    for (const transport of transports.values()) {
      await transport.close();
    }

    httpServer.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function main() {
  const { values } = parseArgs({
    options: {
      http: { type: "boolean", default: false },
      host: { type: "string", default: "0.0.0.0" },
      port: { type: "string", default: "8000" },
    },
  });

  if (values.http) {
    await startHttpServer({
      host: values.host,
      port: Number(values.port),
    });
    return;
  }

  await startStdioServer();
}

main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});
