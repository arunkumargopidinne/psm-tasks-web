// Notion page for a reference document: one heading per technology with one toggle per topic, ported from the
// reference tool (ReferencesDoc/src/lib/notionToggle.ts, "techstack" mode) with its block-size limits and retries.
import { Client, isNotionClientError, ClientErrorCode } from '@notionhq/client';
import martian from '@tryfabric/martian';

const { markdownToBlocks } = martian;

// ---------- retries (ReferencesDoc/src/lib/notionClientRetry.ts) ----------
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function withRetry(name, op, maxRetries = 3) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await op();
    } catch (e) {
      const retryable = isNotionClientError(e) && (e.code === ClientErrorCode.RequestTimeout || RETRYABLE.has(e.status));
      if (!retryable || attempt >= maxRetries) throw e;
      const after = Number(e.headers?.get?.('retry-after')) * 1000;
      const delay = Math.min(after > 0 ? after : 400 * 2 ** attempt + Math.random() * 200, 5000);
      console.warn(`[notion] ${name} failed (${e.status ?? e.code}), retry in ${Math.round(delay)}ms`);
      await sleep(delay);
    }
  }
}

// ---------- blocks ----------
const text = (content, annotations) => ({ type: 'text', text: { content: String(content).slice(0, 2000) }, ...(annotations && { annotations }) });
export const heading2 = (t) => ({ object: 'block', type: 'heading_2', heading_2: { rich_text: [text(t)], color: 'default', is_toggleable: false } });
export const paragraph = (t, annotations) => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: [text(t, annotations)] } });
export const bullet = (t) => ({ object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: [text(t)] } });
export const divider = () => ({ object: 'block', type: 'divider', divider: {} });
export const toggle = (title, children) => ({
  object: 'block', type: 'toggle',
  toggle: { rich_text: [text(title, { bold: true })], color: 'default', children: children.slice(0, 99) },
});

function stripChildrenRecursively(blocks) {
  const out = [];
  for (const b of blocks) {
    const c = b[b.type] ?? {};
    if (!c.children?.length) { out.push(b); continue; }
    const { children, ...rest } = c;
    out.push({ ...b, [b.type]: rest }, ...stripChildrenRecursively(children));
  }
  return out;
}
/** Notion allows only two levels of nesting inside a toggle: deeper children are hoisted as siblings. */
function flattenBodyBlocks(blocks) {
  const out = [];
  for (const b of blocks) {
    const c = b[b.type] ?? {};
    if (!c.children?.length) { out.push(b); continue; }
    const fixed = [], hoisted = [];
    for (const child of c.children) {
      const cc = child[child.type] ?? {};
      if (!cc.children?.length) { fixed.push(child); continue; }
      const { children, ...rest } = cc;
      fixed.push({ ...child, [child.type]: rest });
      hoisted.push(...stripChildrenRecursively(children));
    }
    out.push({ ...b, [b.type]: { ...c, children: fixed } }, ...hoisted);
  }
  return out;
}
/** Markdown → Notion blocks (falls back to one paragraph if the converter fails). */
export function markdownBlocks(md) {
  if (!String(md || '').trim()) return [];
  try {
    return flattenBodyBlocks(markdownToBlocks(md));
  } catch {
    return [paragraph(md)];
  }
}

// Notion rejects a request over 1000 blocks or about 500 KB, and more than 100 top-level children.
const countTree = (b) => 1 + (b[b.type]?.children || []).reduce((n, c) => n + countTree(c), 0);
function chunkForRequests(blocks, maxBlocks = 900, maxTop = 100, maxBytes = 400_000) {
  const chunks = [];
  let cur = [], count = 0, bytes = 0;
  for (const b of blocks) {
    const n = countTree(b), sz = Buffer.byteLength(JSON.stringify(b)) + 1;
    if (cur.length && (count + n > maxBlocks || cur.length >= maxTop || bytes + sz > maxBytes)) {
      chunks.push(cur);
      cur = []; count = 0; bytes = 0;
    }
    cur.push(b); count += n; bytes += sz;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

// ---------- page ----------
let dataSource = null;
async function parentOf(notion) {
  const databaseId = process.env.NOTION_DATABASE_ID;
  if (dataSource?.db === databaseId) return dataSource.parent;
  const db = await withRetry('databases.retrieve', () => notion.databases.retrieve({ database_id: databaseId }));
  const ds = db.data_sources?.[0]?.id;
  const parent = ds ? { type: 'data_source_id', data_source_id: ds } : { type: 'database_id', database_id: databaseId };
  dataSource = { db: databaseId, parent };
  return parent;
}

/** Create a page in the Notion database (title property "Name") with these blocks. Returns { id, url }. */
export async function createNotionPage(title, blocks) {
  const token = process.env.NOTION_TOKEN;
  if (!token || !process.env.NOTION_DATABASE_ID) throw new Error('Notion is not set up (NOTION_TOKEN and NOTION_DATABASE_ID in .env)');
  const notion = new Client({ auth: token });
  const parent = await parentOf(notion);
  const chunks = chunkForRequests(blocks.length ? blocks : [paragraph(' ')]);
  const page = await withRetry('pages.create', () => notion.pages.create({
    parent,
    properties: { Name: { title: [{ text: { content: String(title).slice(0, 200) } }] } },
    children: chunks[0],
  }));
  for (let i = 1; i < chunks.length; i++) {
    await withRetry(`blocks.children.append ${i}`, () => notion.blocks.children.append({ block_id: page.id, children: chunks[i] }));
  }
  return { id: page.id, url: page.public_url || page.url || `https://www.notion.so/${page.id.replace(/-/g, '')}` };
}
