# Kagi MCP server for Node.js

Node.js 22+ MCP server for Kagi search and summarization.

## Features

- `kagi_search_fetch`: structured Kagi search requests with per-query filters
- `kagi_summarizer`: URL summarization using the Kagi Summarizer API
- stdio transport by default
- optional streamable HTTP transport with `--http`

## Requirements

- Node.js 22+
- `KAGI_API_KEY` set in the environment
- Search API access enabled on your Kagi account

## Install

```bash
npm install
```

## Run

### stdio

```bash
KAGI_API_KEY=your_key_here node ./src/index.js
```

### streamable HTTP

```bash
KAGI_API_KEY=your_key_here node ./src/index.js --http --host 0.0.0.0 --port 8000
```

## Search tool schema

`kagi_search_fetch` accepts:

```json
{
  "queries": [
    {
      "q": "site:wikipedia.org test",
      "lens": "academic",
      "region": "jp",
      "order_by": "recency",
      "order": "desc",
      "date_range": "24h",
      "page": 2,
      "from_date": "2025-10-28",
      "to_date": "2025-10-30",
      "verbatim": true
    }
  ]
}
```

### Search field notes

- `q`: query string, including Kagi query operators like `OR`, quotes, `site:`, `intitle:`, and `-term`
- `lens`: one of `academic`, `forums`, `pdfs`, `programming`, `news_360`, `small_web`, `cyber_security`, `fediverse_forums`, `jobs`, `usenet_archive`, `kagi_documentation`, `recipes`
- `region`: country code string such as `jp`, or `false` to explicitly disable region filtering
- `order_by`: one of `relevance`, `recency`, `website`, `ad_trackers`
- `order`: `asc` or `desc`
- `date_range`: one of `24h`, `week`, `month`, `year`
- `page`: non-negative page selector passed through to Kagi. Omitted, `0`, and `1` might be the same or might differ. Only pass `page` if you plan to explore multiple pages, and be prepared to experiment with adjacent values.
- `from_date` and `to_date`: `YYYY-MM-DD`
- `verbatim`: boolean

## Summarizer engines

Supported values:

- `cecil`
- `agnes`
- `muriel`

Tool calls can pass `engine` directly. If omitted, the default is `muriel`.

- `cecil`: friendly, descriptive, fast summary
- `agnes`: formal, technical, analytical summary
- `muriel`: best-in-class summary using Kagi's enterprise-grade model

## Example MCP config

```json
{
  "mcpServers": {
    "kagi-node": {
      "command": "node",
      "args": ["/absolute/path/to/kagimcp-node/src/index.js"],
      "env": {
        "KAGI_API_KEY": "YOUR_API_KEY_HERE"
      }
    }
  }
}
```
