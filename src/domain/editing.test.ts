import { describe, expect, it } from 'vitest';
import {
  AUTO_PAIR_OPEN,
  autoPairAfterChange,
  autoPairOnKeyDown,
  insertLineAtSelection
} from './editing';

describe('auto-pair editing', () => {
  it('inserts a matching closing bracket and keeps the caret inside', () => {
    expect(autoPairOnKeyDown('', 0, 0, '(')).toEqual({ value: '()', start: 1, end: 1 });
    expect(autoPairOnKeyDown('早餐', 2, 2, '（')).toEqual({ value: '早餐（）', start: 3, end: 3 });
    expect(autoPairOnKeyDown('', 0, 0, '《')).toEqual({ value: '《》', start: 1, end: 1 });
  });

  it('wraps selected text, skips a closing character, and deletes an empty pair', () => {
    expect(autoPairOnKeyDown('买牙膏', 1, 3, '[')).toEqual({ value: '买[牙膏]', start: 2, end: 4 });
    expect(autoPairOnKeyDown('()', 1, 1, ')')).toEqual({ value: '()', start: 2, end: 2 });
    expect(autoPairOnKeyDown('()', 1, 1, 'Backspace')).toEqual({ value: '', start: 0, end: 0 });
    expect(autoPairOnKeyDown('don’t', 3, 3, "'")).toBeNull();
  });

  it('pairs an opener delivered directly by an IME commit/insertText', () => {
    expect(autoPairAfterChange('', '（', 1)).toEqual({ value: '（）', start: 1, end: 1 });
    expect(autoPairAfterChange('开始', '开始(', 3)).toEqual({ value: '开始()', start: 3, end: 3 });
    expect(autoPairAfterChange('买', '买牙膏', 3)).toBeNull();
  });

  it('offers both straight and Chinese full-width pairs', () => {
    expect(AUTO_PAIR_OPEN['(']).toBe(')');
    expect(AUTO_PAIR_OPEN['（']).toBe('）');
    expect(AUTO_PAIR_OPEN['【']).toBe('】');
    expect(AUTO_PAIR_OPEN['“']).toBe('”');
  });
});

describe('inserting items at the caret', () => {
  it('fills an empty line at the caret instead of always appending', () => {
    expect(insertLineAtSelection('早餐\n\n午餐', 3, 3, '刷牙')).toEqual({
      value: '早餐\n刷牙\n午餐',
      caret: 5
    });
    expect(insertLineAtSelection('', 0, 0, '早餐')).toEqual({ value: '早餐', caret: 2 });
  });

  it('inserts before a line at its start and after a non-empty current line mid-caret', () => {
    expect(insertLineAtSelection('早餐\n午餐', 3, 3, '刷牙')).toEqual({
      value: '早餐\n刷牙\n午餐',
      caret: 5
    });
    expect(insertLineAtSelection('早餐\n午餐', 2, 2, '刷牙')).toEqual({
      value: '早餐\n刷牙\n午餐',
      caret: 5
    });
    expect(insertLineAtSelection('早餐\n午餐', 4, 4, '刷牙')).toEqual({
      value: '早餐\n午餐\n刷牙',
      caret: 8
    });
  });

  it('replaces a selected range with the new line without gluing it to neighbours', () => {
    expect(insertLineAtSelection('甲乙\n丙丁', 1, 4, '购物')).toEqual({
      value: '甲\n购物\n丁',
      caret: 4
    });
  });
});
