import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTemporary } from '../src/errors.js';

test('一時的な失敗（再送すべき）', () => {
  assert.equal(isTemporary(0, null), true);
  assert.equal(isTemporary(503, null), true);
  assert.equal(isTemporary(502, '<html>bad gateway</html>'), true);
  assert.equal(isTemporary(500, null), true);
  assert.equal(isTemporary(500, { code: 'XX000', message: 'internal' }), true);
  assert.equal(isTemporary(500, { code: '57014', message: 'statement timeout' }), true);
  assert.equal(isTemporary(500, { code: '08006', message: 'connection failure' }), true);
  assert.equal(isTemporary(429, null), true);
});

test('入力内容のエラー（再送しても同じ）', () => {
  assert.equal(isTemporary(400, { code: 'P0001', message: '素点の合計が…' }), false);
  assert.equal(isTemporary(400, { code: 'MJ409', message: '二重登録' }), false);
  assert.equal(isTemporary(400, { code: 'MJ404', message: '大会が見つかりません' }), false);
  assert.equal(isTemporary(403, { code: '28P01', message: '合言葉が違います' }), false);
  // PostgREST は P0001 以外の P0xxx を 500 で返す
  assert.equal(isTemporary(500, { code: 'P0002', message: '大会が見つかりません' }), false);
  assert.equal(isTemporary(500, { code: 'P0003', message: '…' }), false);
  assert.equal(isTemporary(404, { code: 'PGRST202', message: 'function not found' }), false);
});
