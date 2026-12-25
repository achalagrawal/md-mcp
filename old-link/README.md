# The old address

`md-mcp.achal.xyz` was this server's address until December 2026, when it ran on
Coolify. It now lives at `https://mcp.dhee.app/mcp`. This folder is the Vercel
project `md-mcp-old-link`, which forwards the old address there so connectors
that people added earlier keep working.

It forwards rather than redirects because MCP clients send POST requests, and
not all of them follow a redirect on one.

To deploy a change: `vercel deploy --prod` from this folder.
