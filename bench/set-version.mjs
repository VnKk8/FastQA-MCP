// Sets the release version in every file besides package.json that names it: the MCP Registry entry (server.json),
// the Claude plugin (plugin/.claude-plugin/plugin.json and the pinned package in plugin/.mcp.json) and the repo's
// plugin marketplace (.claude-plugin/marketplace.json). The release job runs it after npm version.
//   node bench/set-version.mjs <x.y.z> [repo root]
import fs from 'node:fs';
import path from 'node:path';

const [version, root = '.'] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('usage: node bench/set-version.mjs <x.y.z> [repo root]  (an exact version: the plugin must pin one)');
  process.exit(1);
}
const edit = (rel, change) => {
  const f = path.join(root, rel);
  const raw = fs.readFileSync(f, 'utf8');
  const json = JSON.parse(raw);
  change(json);
  fs.writeFileSync(f, (JSON.stringify(json, null, 2) + '\n').replace(/\n/g, raw.includes('\r\n') ? '\r\n' : '\n'));
};
edit('server.json', (j) => { j.version = version; for (const p of j.packages) p.version = version; });
edit('plugin/.claude-plugin/plugin.json', (j) => { j.version = version; });
edit('plugin/.mcp.json', (j) => { j.mcpServers.fastqa.args = j.mcpServers.fastqa.args.map((a) => (a.startsWith('fastqa-mcp@') ? `fastqa-mcp@${version}` : a)); });
edit('.claude-plugin/marketplace.json', (j) => { for (const p of j.plugins) if (p.name === 'fastqa') p.version = version; });
console.log(`version ${version}: server.json, the plugin and the marketplace`);
