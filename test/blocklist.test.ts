import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertPage, blockRows, blocksJson, formatBlocks, isDatabase, stopAtDatabase } from '../src/blocks.ts';
import { CliError } from '../src/errors.ts';
import { loadTree } from '../src/notion.ts';
import type { Api, ApiResponse, Block } from '../src/types.ts';

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const store = (...bs: Block[]) => ({ blocks: Object.fromEntries(bs.map((b) => [b.id, b])), collections: {}, users: {} });

test('blockRows: document order, children right after their parent, depth 0 for a block on the page', () => {
  const s = store(
    { id: id(1), type: 'page', properties: { title: [['Root']] }, content: [id(2), id(3), id(6)] },
    { id: id(2), type: 'sub_header', properties: { title: [['Intro']] } },
    { id: id(3), type: 'bulleted_list', properties: { title: [['Parent']] }, content: [id(4), id(5)] },
    { id: id(4), type: 'bulleted_list', properties: { title: [['Child A']] } },
    { id: id(5), type: 'to_do', properties: { title: [['Child B']] }, content: [id(7)] },
    { id: id(6), type: 'text', properties: { title: [['Last']] } },
    { id: id(7), type: 'text', properties: { title: [['Grandchild']] } },
  );
  assert.deepEqual(blockRows(s, id(1)), [
    { id: id(2), type: 'sub_header', text: 'Intro', depth: 0 },
    { id: id(3), type: 'bulleted_list', text: 'Parent', depth: 0 },
    { id: id(4), type: 'bulleted_list', text: 'Child A', depth: 1 },
    { id: id(5), type: 'to_do', text: 'Child B', depth: 1 },
    { id: id(7), type: 'text', text: 'Grandchild', depth: 2 },
    { id: id(6), type: 'text', text: 'Last', depth: 0 },
  ]);
});

test('blockRows: a deleted block and a block the store does not hold are left out, with whatever is under them', () => {
  const s = store(
    { id: id(1), type: 'page', content: [id(2), id(3), id(4)] },
    { id: id(2), type: 'text', alive: false, properties: { title: [['gone']] }, content: [id(5)] },
    { id: id(4), type: 'text', properties: { title: [['kept']] } },
    { id: id(5), type: 'text', properties: { title: [['under gone']] } },
  );
  assert.deepEqual(blockRows(s, id(1)).map((r) => r.text), ['kept']);
});

test('blockRows: rich text is flattened as Markdown on one line, a block without a title has empty text', () => {
  const s = store(
    { id: id(1), type: 'page', content: [id(2), id(3), id(4)] },
    {
      id: id(2),
      type: 'text',
      properties: { title: [['Run '], ['npm test', [['c']]], [' then '], ['read this', [['a', 'https://example.com/x']]], ['\nsecond\tline']] },
    },
    { id: id(3), type: 'divider' },
    { id: id(4), type: 'text', properties: { title: [['a\r\n\r\nb']] } },
  );
  assert.deepEqual(blockRows(s, id(1)).map((r) => r.text), ['Run `npm test` then [read this](https://example.com/x) second line', '', 'a b']);
});

test('blockRows: a page that holds nothing, or is not in the store, has no rows', () => {
  assert.deepEqual(blockRows(store({ id: id(1), type: 'page' }), id(1)), []);
  assert.deepEqual(blockRows(store(), id(1)), []);
});

test('blockRows: properties without a title, an empty title and an empty content list give empty text and no children, not a crash', () => {
  const s = store(
    { id: id(1), type: 'page', content: [id(2), id(3)] },
    { id: id(2), type: 'table_row', properties: { 'a1b2': [['cell']] }, content: [] },
    { id: id(3), type: 'text', properties: { title: [] } },
  );
  assert.deepEqual(blockRows(s, id(1)).map((r) => [r.type, r.text, r.depth]), [['table_row', '', 0], ['text', '', 0]]);
});

test('blockRows: a decoration Notion adds later, an empty link target and a block type this tool has never seen keep the text and the type as they are', () => {
  const s = store(
    { id: id(1), type: 'page', content: [id(2), id(3)] },
    { id: id(2), type: 'text', properties: { title: [['plain', [['zzz', 1]]], [' and ', []], ['empty link', [['a', '']]]] } },
    { id: id(3), type: 'brand_new_type_2027', properties: { title: [['still listed']] } },
  );
  assert.deepEqual(blockRows(s, id(1)).map((r) => [r.type, r.text]), [['text', 'plain and empty link'], ['brand_new_type_2027', 'still listed']]);
});

test('blockRows: a nested page lists its own blocks under its block, and a nested page that was not fetched lists none', () => {
  const s = store(
    { id: id(1), type: 'page', content: [id(2), id(3)] },
    { id: id(2), type: 'page', properties: { title: [['Fetched']] }, content: [id(4)] },
    { id: id(3), type: 'page', properties: { title: [['Not fetched']] }, content: [id(5)] },
    { id: id(4), type: 'text', properties: { title: [['inside']] } },
  );
  assert.deepEqual(blockRows(s, id(1)).map((r) => [r.text, r.depth]), [['Fetched', 0], ['inside', 1], ['Not fetched', 0]]);
});

test('blockRows: a table row shows its cells in column order, an image shows its caption, and the title wins when there is one', () => {
  const s = store(
    { id: id(1), type: 'page', content: [id(2), id(3), id(4)] },
    { id: id(2), type: 'table', format: { table_block_column_order: ['b', 'a'] }, content: [id(5), id(6)] },
    { id: id(3), type: 'image', properties: { caption: [['a diagram']], source: [['https://x/y.png']] } },
    { id: id(4), type: 'bookmark', properties: { title: [['Docs']], caption: [['ignored']] } },
    { id: id(5), type: 'table_row', properties: { a: [['one']], b: [['two']] } },
    { id: id(6), type: 'table_row', properties: {} },
  );
  assert.deepEqual(blockRows(s, id(1)).map((r) => r.text), ['', 'two | one', '', 'a diagram', 'Docs']);
});

test('blockRows: a synced copy lists the blocks of the original, and a copy that points back at itself does not loop', () => {
  const s = store(
    { id: id(1), type: 'page', content: [id(2), id(3)] },
    { id: id(2), type: 'transclusion_reference', format: { transclusion_reference_pointer: { id: id(4) } } },
    { id: id(3), type: 'text', content: [id(3)], properties: { title: [['loops on itself']] } },
    { id: id(4), type: 'transclusion_container', content: [id(5), id(2)] },
    { id: id(5), type: 'text', properties: { title: [['from the original']] } },
  );
  assert.deepEqual(blockRows(s, id(1)).map((r) => [r.text, r.depth]), [['', 0], ['from the original', 1], ['loops on itself', 0]]);
});

test('blocksJson: the documented keys in order, truncated is null for a complete run, "timeout" for an abort and "max-pages" for the page limit', () => {
  const rows = [{ id: id(2), type: 'text', text: 'x', depth: 0 }];
  const page = { id: id(1), title: '', url: '', profile: '' };
  assert.equal(blocksJson(page, [], 'aborted').truncated, 'timeout');
  const out = blocksJson({ id: id(1), title: 'T', url: 'https://www.notion.so/u', profile: 'Profile 70' }, rows, undefined);
  assert.deepEqual(Object.keys(out), ['ok', 'id', 'title', 'url', 'profile', 'truncated', 'blocks']);
  assert.deepEqual(out, { ok: true, id: id(1), title: 'T', url: 'https://www.notion.so/u', profile: 'Profile 70', truncated: null, blocks: rows });
  assert.equal(blocksJson(page, [], 'max-pages').truncated, 'max-pages');
  assert.equal(blocksJson(page, [], 'error').truncated, 'error');
  assert.equal(blocksJson(page, [], 'aborted', true).truncated, 'interrupted', 'a Ctrl-C is not a timeout');
});

test('loadTree with stopAtDatabase: a database root is fetched alone and no row page is requested', async () => {
  const rec = (b: Record<string, unknown>) => ({ spaceId: 'sp', value: { value: { alive: true, space_id: 'sp', ...b } } });
  const chunks: string[] = [];
  const api: Api = async (endpoint, body: any) => {
    if (endpoint === 'loadCachedPageChunkV2') {
      chunks.push(body.page.id);
      return { recordMap: { block: { [body.page.id]: rec({ id: body.page.id, type: 'collection_view', collection_id: 'col1', view_ids: ['v1'] }) } } } as ApiResponse;
    }
    if (endpoint === 'queryCollection') {
      return {
        result: { reducerResults: { collection_group_results: { blockIds: ['r1'] } } },
        recordMap: { block: { r1: rec({ id: 'r1', type: 'page', parent_table: 'collection', parent_id: 'col1', properties: { title: [['Row A']] } }) }, collection: { col1: { value: { value: { name: [['Tasks']], schema: {} } } } } },
      } as ApiResponse;
    }
    return {};
  };
  const stop = new AbortController();
  const s = await loadTree(api, 'db', { depth: 1, signal: stop.signal, onPage: stopAtDatabase('db', stop) });
  assert.deepEqual([...s.expanded], ['db'], 'the rows are not crawled');
  assert.equal(s.truncated, 'aborted');
  assert.deepEqual(chunks, ['db'], 'no row page was fetched');
});

test('assertPage: a database is refused as bad input with the exit code 2, and a page or a missing block is not', () => {
  assert.throws(
    () => assertPage({ id: id(1), type: 'collection_view_page' }),
    (e: any) => e instanceof CliError && e.code === 'BAD_INPUT' && e.exit === 2 && /Pass a page, or a row of the database/.test(e.hint ?? ''),
  );
  assert.throws(() => assertPage({ id: id(1), type: 'collection_view' }), (e: any) => e.code === 'BAD_INPUT');
  assert.doesNotThrow(() => assertPage({ id: id(1), type: 'page' }));
  assert.doesNotThrow(() => assertPage({ id: id(1), type: 'page', parent_table: 'collection', parent_id: 'c' }), 'a row of a database is a page');
  assert.doesNotThrow(() => assertPage(undefined));
});

test('stopAtDatabase: aborts the crawl when the root turns out to be a database, and for nothing else', () => {
  const s = store(
    { id: id(1), type: 'collection_view_page' },
    { id: id(2), type: 'page' },
    { id: id(3), type: 'collection_view' },
  );
  const run = (rootId: string, fetched: string) => {
    const stop = new AbortController();
    stopAtDatabase(rootId, stop)(fetched, s);
    return stop.signal.aborted;
  };
  assert.equal(run(id(1), id(1)), true);
  assert.equal(run(id(3), id(3)), true);
  assert.equal(run(id(2), id(2)), false, 'a page is read as usual');
  assert.equal(run(id(2), id(1)), false, 'a database reached from the page is not the root');
  assert.equal(isDatabase(undefined), false);
});

test('formatBlocks: a cut never ends on half an emoji', () => {
  const text = `${'x'.repeat(196)}😀${'y'.repeat(20)}`;
  const [, , shown] = formatBlocks([{ id: id(2), type: 'text', text, depth: 0 }]).split('\t');
  assert.equal(shown, `${'x'.repeat(196)}...`);
});

test('blockRows: the rows are the JSON blocks, with exactly the documented keys', () => {
  const s = store({ id: id(1), type: 'page', content: [id(2)] }, { id: id(2), type: 'code', properties: { title: [['x = 1']] } });
  const [row] = blockRows(s, id(1));
  assert.deepEqual(Object.keys(row!), ['id', 'type', 'text', 'depth']);
  assert.match(row!.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
});

test('formatBlocks: one tab separated line per row, a text over 200 characters is cut and marked', () => {
  const long = 'x'.repeat(250);
  const lines = formatBlocks([
    { id: id(2), type: 'text', text: 'short', depth: 0 },
    { id: id(3), type: 'text', text: long, depth: 1 },
    { id: id(4), type: 'text', text: 'x'.repeat(200), depth: 0 },
  ]).split('\n');
  assert.equal(lines[0], `${id(2)}\ttext\tshort`);
  assert.equal(lines[1], `${id(3)}\ttext\t${'x'.repeat(197)}...`);
  assert.equal(lines[2], `${id(4)}\ttext\t${'x'.repeat(200)}`);
});
