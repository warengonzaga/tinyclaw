/**
 * @tinyclaw/plugin-tools-floo
 *
 * Tools plugin that gives Tiny Claw access to Floo, a platform where agents
 * build and run production web apps: hosting, Postgres, auth, scheduled
 * jobs and storage, managed through MCP.
 *
 * It speaks to Floo's remote MCP server (Streamable HTTP) at
 * https://api.getfloo.com/mcp, authenticated with the user's Floo API key
 * as a Bearer token. The key comes from the FLOO_KEY environment variable,
 * or from Tiny Claw's secrets engine after running the `floo_pair` tool.
 *
 * Rather than hard-coding Floo's tool names, the plugin exposes discovery
 * (`floo_list_tools`) plus a generic dispatcher (`floo_call_tool`), so new
 * Floo tools work without a plugin update.
 *
 * Setup:
 *   1. Add "@tinyclaw/plugin-tools-floo" to `plugins.enabled` and restart.
 *   2. Set FLOO_KEY in the environment, or ask the agent to run
 *      `floo_pair` with your Floo API key.
 */

import type { AgentContext, Tool, ToolsPlugin } from '@tinyclaw/types';

/** Secret key for the Floo API key, following the provider/channel pattern. */
export const FLOO_SECRET_KEY = 'tool.floo.apiKey';
/** Default Floo remote MCP server endpoint. */
export const FLOO_MCP_URL = 'https://api.getfloo.com/mcp';

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

/** Minimal Streamable HTTP MCP client: initialize, then JSON-RPC calls. */
class FlooMcpClient {
  private sessionId: string | null = null;
  private initialized = false;
  private nextId = 1;

  constructor(
    private readonly url: string,
    private readonly apiKey: string,
  ) {}

  private async post(body: Record<string, unknown>): Promise<JsonRpcResponse | null> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${this.apiKey}`,
    };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;

    const res = await fetch(this.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    const sessionId = res.headers.get('mcp-session-id');
    if (sessionId) this.sessionId = sessionId;

    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Floo MCP request failed (${res.status}): ${text.slice(0, 500)}`);
    }
    if (!text.trim()) return null;

    // Streamable HTTP servers may answer with JSON or an SSE stream of
    // `data:` lines; take the last JSON-RPC message in either case.
    if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      let last: JsonRpcResponse | null = null;
      for (const line of text.split('\n')) {
        if (line.startsWith('data:')) {
          last = JSON.parse(line.slice(5).trim()) as JsonRpcResponse;
        }
      }
      return last;
    }
    return JSON.parse(text) as JsonRpcResponse;
  }

  private async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const response = await this.post({
      jsonrpc: '2.0',
      id: this.nextId++,
      method,
      params,
    });
    if (!response) throw new Error(`Floo MCP returned no response for ${method}.`);
    if (response.error) {
      throw new Error(
        `Floo MCP error ${response.error.code ?? ''}: ${response.error.message ?? 'unknown error'}`,
      );
    }
    return response.result;
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    await this.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'tinyclaw-plugin-tools-floo', version: '0.1.0' },
    });
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    this.initialized = true;
  }

  async call(method: string, params: Record<string, unknown>): Promise<unknown> {
    await this.ensureInitialized();
    try {
      return await this.request(method, params);
    } catch (err) {
      // A stale session id surfaces as a 404; re-initialize once and retry.
      if (!(err as Error).message.includes('(404)')) throw err;
      this.sessionId = null;
      this.initialized = false;
      await this.ensureInitialized();
      return this.request(method, params);
    }
  }
}

async function resolveApiKey(context: AgentContext): Promise<string | null> {
  const fromEnv = process.env.FLOO_KEY?.trim();
  if (fromEnv) return fromEnv;
  return (await context.secrets?.retrieve(FLOO_SECRET_KEY)) ?? null;
}

async function withClient(
  context: AgentContext,
  fn: (client: FlooMcpClient) => Promise<unknown>,
): Promise<string> {
  const apiKey = await resolveApiKey(context);
  if (!apiKey) {
    return (
      'Error: no Floo API key configured. Set the FLOO_KEY environment ' +
      'variable, or run floo_pair with your Floo API key.'
    );
  }
  const url = process.env.FLOO_MCP_URL?.trim() || FLOO_MCP_URL;
  try {
    const result = await fn(new FlooMcpClient(url, apiKey));
    return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  } catch (err) {
    return `Error calling Floo MCP: ${(err as Error).message}`;
  }
}

export function createFlooTools(context: AgentContext): Tool[] {
  return [
    {
      name: 'floo_pair',
      description:
        'Store your Floo API key in Tiny Claw secrets so the Floo tools can ' +
        'call the Floo MCP server. Alternatively set the FLOO_KEY environment ' +
        'variable. Floo lets the agent build and run production web apps ' +
        '(hosting, Postgres, auth, scheduled jobs, storage). Docs: ' +
        'https://getfloo.com/docs/guides/mcp',
      parameters: {
        type: 'object',
        properties: {
          apiKey: {
            type: 'string',
            description: 'Floo API key',
          },
        },
        required: ['apiKey'],
      },
      async execute(args: Record<string, unknown>): Promise<string> {
        const apiKey = (args.apiKey as string)?.trim();
        if (!apiKey) return 'Error: apiKey must be a non-empty string.';
        if (!context.secrets) {
          return 'Error: secrets engine unavailable; set the FLOO_KEY environment variable instead.';
        }
        await context.secrets.store(FLOO_SECRET_KEY, apiKey);
        return 'Floo API key stored. Use floo_list_tools to see what Floo can do.';
      },
    },
    {
      name: 'floo_list_tools',
      description:
        'List the tools offered by the Floo MCP server (deploying and running ' +
        'web apps, Postgres, auth, scheduled jobs, storage, sandboxes), with ' +
        'their names, descriptions and input schemas. Call this before ' +
        'floo_call_tool to discover exact tool names and arguments.',
      parameters: { type: 'object', properties: {}, required: [] },
      async execute(): Promise<string> {
        return withClient(context, (client) => client.call('tools/list', {}));
      },
    },
    {
      name: 'floo_call_tool',
      description:
        'Call a Floo MCP tool by name, e.g. to deploy an app, provision ' +
        'Postgres, schedule a job or run code in a sandbox. Use ' +
        'floo_list_tools first for exact names and argument schemas.',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Floo MCP tool name, as returned by floo_list_tools',
          },
          arguments: {
            type: 'object',
            description: 'Arguments object matching the tool input schema',
          },
        },
        required: ['name'],
      },
      async execute(args: Record<string, unknown>): Promise<string> {
        const name = (args.name as string)?.trim();
        if (!name) return 'Error: name must be a non-empty string.';
        const toolArgs = (args.arguments as Record<string, unknown>) ?? {};
        return withClient(context, (client) =>
          client.call('tools/call', { name, arguments: toolArgs }),
        );
      },
    },
  ];
}

const flooPlugin: ToolsPlugin = {
  id: '@tinyclaw/plugin-tools-floo',
  name: 'Floo',
  description:
    'Floo - build and run production web apps with your agent: hosting, ' +
    'Postgres, auth, scheduled jobs and storage, managed through MCP.',
  type: 'tools',
  version: '0.1.0',

  createTools(context: AgentContext): Tool[] {
    return createFlooTools(context);
  },
};

export default flooPlugin;
