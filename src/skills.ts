/**
 * FastQA's Agent Skills (1.3.0): eight Markdown skills shipped in the package's skills/ folder, served through the MCP
 * SDK's own Skills extension (SEP-2640). A host that supports the extension lists their names and descriptions and
 * loads a skill's text when its model asks for it; a host that does not keeps using the eight tools as before.
 *
 * The catalog is read once per server process, before the connection, and only on the MCP server path (never for the
 * CLI). It is all or nothing: a catalog that is not exactly the eight expected, valid skills is not attached at all,
 * and the server goes on without the extension, with one short line on stderr (never stdout, which is the protocol).
 */
import { fileURLToPath } from 'node:url';
import type { McpServer } from '@modelcontextprotocol/server';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';

/** The package's own catalog: next to dist/, never the working directory, a client root or an environment path. */
export const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));

/** The skills this release ships, by name. The catalog must hold exactly these. */
export const SKILL_NAMES = [
  'fastqa-adaptive-investigation',
  'fastqa-business-understanding',
  'fastqa-execution',
  'fastqa-interactive',
  'fastqa-parallelism',
  'fastqa-qa-intelligence',
  'fastqa-reproducibility',
  'fastqa-verification',
] as const;

/**
 * Loads the catalog and serves it on `server` (before it connects). Returns the number of skills attached, or 0 when
 * the catalog could not be used; then nothing of the extension is registered and the reason is on stderr.
 */
export async function attachSkills(server: McpServer, dir: string = SKILLS_DIR): Promise<number> {
  try {
    // strict: a problem in any skill (frontmatter, names, links, special files, limits) fails the whole catalog
    const catalog = await loadSkills(dir, { strict: true, onWarning: () => undefined });
    const names = catalog.entries.map((s) => String(s.frontmatter.name)).sort();
    const expected = [...SKILL_NAMES].sort();
    if (names.length !== expected.length || names.some((n, i) => n !== expected[i])) throw new Error(`expected the ${expected.length} FastQA skills, found ${names.length}`);
    catalog.attach(server);
    return names.length;
  } catch (e) {
    // the reason without paths or file contents: a short, fixed-shape line
    const why = String((e as Error)?.message ?? e).split('\n')[0].replace(/[A-Za-z]:[\\/][^\s:]*|\/[^\s:]+/g, '<path>').slice(0, 160);
    console.error(`fastqa: Agent Skills are not available in this server (${why}); the tools work as usual.`);
    return 0;
  }
}
