# @tinyclaw/plugin-tools-floo

Floo tools plugin for Tiny Claw. Floo lets your agent build and run
production web apps: hosting, Postgres, auth, scheduled jobs and storage,
managed through MCP. This plugin connects Tiny Claw to Floo's remote MCP
server at `https://api.getfloo.com/mcp` (Streamable HTTP).

## Setup

1. Add `@tinyclaw/plugin-tools-floo` to `plugins.enabled` in your config
   and restart Tiny Claw.
2. Provide your Floo API key, either by setting the `FLOO_KEY`
   environment variable or by asking the agent to run `floo_pair` with
   the key (stored in Tiny Claw's secrets engine as `tool.floo.apiKey`).

## Tools

| Tool | Description |
|------|-------------|
| `floo_pair` | Store your Floo API key in Tiny Claw secrets |
| `floo_list_tools` | List Floo's MCP tools with their input schemas |
| `floo_call_tool` | Call a Floo MCP tool by name with an arguments object |

Discovery plus a generic dispatcher means new Floo tools work without a
plugin update: the agent lists tools first, then calls the one it needs,
for example to deploy an app, provision Postgres, schedule a job or run
code in a sandbox.

## Configuration

| Variable | Description |
|----------|-------------|
| `FLOO_KEY` | Floo API key, sent as a Bearer token (takes precedence over the stored secret) |
| `FLOO_MCP_URL` | Override the MCP endpoint (default `https://api.getfloo.com/mcp`) |

Floo MCP docs: <https://getfloo.com/docs/guides/mcp>

## License

GPLv3
