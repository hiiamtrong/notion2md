import { CliError } from './errors.ts';
import { inlineText } from './markdown.ts';
import type { Block, Store } from './types.ts';

export interface BlockRow {
  id: string;
  type: string;
  text: string;
  depth: number;
}

type Doc = Pick<Store, 'blocks' | 'collections' | 'users'>;

const MAX_TEXT = 200;

function textOf(b: Block, parent: Block, store: Doc): string {
  const field = (key: string) => inlineText(b.properties?.[key], store);
  // A table row keeps its cells under the column ids of its table, an image or file keeps its words in the caption.
  const cells = b.type === 'table_row' ? (parent.format?.table_block_column_order ?? []).map((c: string) => field(c)) : [];
  return (field('title') || (cells.some(Boolean) ? cells.join(' | ') : field('caption'))).replace(/[\t\r\n]+/g, ' ');
}

export function blockRows(store: Doc, rootId: string): BlockRow[] {
  const rows: BlockRow[] = [];
  const path = new Set<string>();
  const walk = (parent: Block, depth: number) => {
    // A synced copy has no children of its own: they live in the block it points at, which can contain the copy again.
    const source = parent.type === 'transclusion_reference' ? store.blocks[parent.format?.transclusion_reference_pointer?.id] : parent;
    for (const id of source?.content ?? []) {
      const b = store.blocks[id];
      if (!b || b.alive === false || path.has(id)) continue;
      rows.push({ id: b.id, type: b.type, text: textOf(b, parent, store), depth });
      path.add(id);
      walk(b, depth + 1);
      path.delete(id);
    }
  };
  const root = store.blocks[rootId];
  if (root) {
    path.add(rootId);
    walk(root, 0);
  }
  return rows;
}

const cut = (text: string) => {
  const head = text.slice(0, MAX_TEXT - 3);
  return `${/[\ud800-\udbff]$/.test(head) ? head.slice(0, -1) : head}...`;
};

export const formatBlocks = (rows: BlockRow[]): string =>
  rows.map((r) => `${r.id}\t${r.type}\t${r.text.length > MAX_TEXT ? cut(r.text) : r.text}`).join('\n');

export const isDatabase = (b: Block | undefined) => b?.type.startsWith('collection_view') ?? false;

// Its rows live in store.rows, not in its content, so listing them is the job of find, not of this command.
export function assertPage(block: Block | undefined): void {
  if (isDatabase(block)) throw new CliError('BAD_INPUT', 'blocks lists the blocks of a page, and this is a database', 'Pass a page, or a row of the database (notion2md find lists the rows)', 2);
}

// The type of the root is only known once its page is fetched: stop there, before a database queues all of its rows.
export const stopAtDatabase = (rootId: string, stop: AbortController) => (id: string, store: Pick<Store, 'blocks'>) => {
  if (id === rootId && isDatabase(store.blocks[id])) stop.abort();
};

export const blocksJson = (
  page: { id: string; title: string; url: string; profile: string },
  rows: BlockRow[],
  truncated: 'aborted' | 'max-pages' | 'error' | undefined,
  interrupted = false,
) => {
  let reason: string | null = null;
  if (truncated === 'aborted') reason = interrupted ? 'interrupted' : 'timeout';
  else if (truncated) reason = truncated;
  return { ok: true, ...page, truncated: reason, blocks: rows };
};
