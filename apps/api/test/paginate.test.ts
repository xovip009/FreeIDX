/** B2 浅分页上限：深页 OFFSET 空扫会按扫描行数计 D1 rows_read */
import { describe, it, expect } from 'vitest';
import { SHALLOW_PAGE_MAX, shallowOffset } from '../src/core/db/paginate';

describe('shallowOffset', () => {
  it('正常页码原样计算 OFFSET', () => {
    expect(shallowOffset(3, 15)).toEqual({ sql: 'LIMIT ? OFFSET ?', params: [15, 30] });
  });

  it('页码小于 1 钳到首页，超大页钳到上限', () => {
    expect(shallowOffset(0, 15).params[1]).toBe(0);
    expect(shallowOffset(-5, 15).params[1]).toBe(0);
    expect(shallowOffset(99999, 15).params[1]).toBe((SHALLOW_PAGE_MAX - 1) * 15);
  });
});
