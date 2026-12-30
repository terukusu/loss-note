import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** 初めて読む人の入口の文書（README・文書の一覧・しくみと構成）のリンクと画像が切れていないこと */
const ROOT = join(import.meta.dirname, '../..');
const PAGES = ['README.md', 'docs/README.md', 'docs/architecture.md'];
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
/** GitHub の見出しの id（小文字・記号を除く・空白は -） */
const slugs = (text: string) =>
  new Set(
    [...text.replace(/```[\s\S]*?```/g, '').matchAll(/^#{1,6} (.+)$/gm)].map((m) =>
      (m[1] ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
        .replace(/\s/g, '-'),
    ),
  );

describe('入口の文書', () => {
  it.each(PAGES)('%s のリンク先と画像がある', (page) => {
    const text = read(page);
    const targets = [
      ...[...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1] ?? ''),
      ...[...text.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1] ?? ''),
    ].filter((t) => !/^https?:/.test(t));
    expect(targets.length).toBeGreaterThan(5);
    const broken = targets.filter((t) => {
      const [path = '', hash] = t.split('#');
      const file = path === '' ? page : join(dirname(page), path);
      if (!existsSync(join(ROOT, file))) return true;
      return hash !== undefined && !slugs(read(file)).has(decodeURIComponent(hash));
    });
    expect(broken).toEqual([]);
  });

  it('文書の一覧に ADR がすべて 1 回ずつ載っている', () => {
    const files = readdirSync(join(ROOT, 'docs')).filter((f) => /^adr-\d{4}-.*\.md$/.test(f));
    const listed = [...read('docs/README.md').matchAll(/\]\((adr-[^)]+)\)/g)].map((m) => m[1]);
    expect([...listed].sort()).toEqual([...files].sort());
    expect(read('docs/README.md')).toContain(`全部で ${files.length} 件`);
  });

  it('docs/images の画像は、どれも README で使っている（social.png は GitHub に設定する画像）', () => {
    const readme = read('README.md');
    const unused = readdirSync(join(ROOT, 'docs/images')).filter(
      (f) => f !== 'social.png' && !readme.includes(`docs/images/${f}`),
    );
    expect(unused).toEqual([]);
  });
});
