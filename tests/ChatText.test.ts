import { describe, it, expect } from 'vitest';
import { toLegacyText } from '../src/core/ChatText';

describe('toLegacyText', () => {
  it('keeps §-codes that are already in the text', () => {
    expect(toLegacyText(JSON.stringify({ text: '§aMana §f300' }))).toBe('§aMana §f300');
  });

  it('turns component colours and styles into codes', () => {
    const message = JSON.stringify({
      text: '', extra: [{ text: 'Mana ', color: 'aqua' }, { text: '300', color: 'white', bold: true }],
    });
    expect(toLegacyText(message)).toBe('§bMana §f§l300');
  });

  it('carries a parent\'s codes into its children', () => {
    const message = JSON.stringify({ text: 'a', color: 'red', extra: [{ text: 'b' }] });
    expect(toLegacyText(message)).toBe('§ca§cb');
  });

  it('does not let a colour run on into the next component', () => {
    const extra = [{ text: 'A', color: 'green' }, { text: 'B' }, { text: 'C', bold: true }, { text: '§eD' }];
    expect(toLegacyText(JSON.stringify({ text: '', extra }))).toBe('§aA§rB§r§lC§eD');
  });

  it('shows who and what of a line from the language file', () => {
    const message = JSON.stringify({ translate: 'chat.type.text', with: [{ text: 'Demo', color: 'gold' }, 'hello'] });
    expect(toLegacyText(message)).toBe('§6Demo hello');
  });

  it('passes plain text through untouched', () => {
    expect(toLegacyText('§eplain')).toBe('§eplain');
  });

  it('flattens a bare array of components', () => {
    expect(toLegacyText(JSON.stringify(['a', { text: 'b', color: 'gold' }]))).toBe('a§6b');
  });
});
