import { describe, expect, it } from 'vitest';

import i18n from '@/modules/i18n/config';

describe('the document language', () => {
  it('follows the interface language', async () => {
    await i18n.changeLanguage('zh-CN');
    expect(document.documentElement.lang).toBe('zh-CN');

    await i18n.changeLanguage('en');
    expect(document.documentElement.lang).toBe('en');
  });
});
