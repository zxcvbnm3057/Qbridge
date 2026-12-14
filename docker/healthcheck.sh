#!/bin/sh
node -e "const p = process.env.MCP_PORT || '8080'; fetch('http://127.0.0.1:' + p + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
